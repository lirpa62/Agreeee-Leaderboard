const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function createStore(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const db = new Database(path.join(directory, 'nowloading.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL DEFAULT 'queued',
    payload TEXT NOT NULL, channel_id TEXT NOT NULL, kind TEXT NOT NULL,
    token_hash TEXT NOT NULL, report TEXT, note TEXT,
    created_at TEXT NOT NULL, reviewed_at TEXT, published_at TEXT, revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL,
    action TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS publication (id INTEGER PRIMARY KEY CHECK(id=1),
    revision INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 0, error TEXT);
  INSERT OR IGNORE INTO publication(id,revision) VALUES(1,1);`);
  // Interrupted OCR jobs may be retried; an approved/rejected entry is never requeued.
  db.prepare("UPDATE entries SET status='queued' WHERE status='processing'").run();
  function decode(row) {
    if (!row) return null;
    return { ...row, payload: JSON.parse(row.payload), report: row.report ? JSON.parse(row.report) : null };
  }
  function get(id) { return decode(db.prepare('SELECT * FROM entries WHERE id=?').get(id)); }
  function list(status = 'all') {
    return (status === 'all'
      ? db.prepare('SELECT * FROM entries ORDER BY id DESC LIMIT 200').all()
      : db.prepare('SELECT * FROM entries WHERE status=? ORDER BY id DESC LIMIT 200').all(status)).map(decode);
  }
  const change = db.transaction((id, status, report, note, action) => {
    const before = get(id);
    if (!before) throw new Error('기록을 찾을 수 없습니다.');
    const now = new Date().toISOString();
    if (status === 'approved' || before.status === 'approved') db.prepare('UPDATE publication SET revision=revision+1 WHERE id=1').run();
    const revision = db.prepare('SELECT revision FROM publication WHERE id=1').get().revision;
    db.prepare('UPDATE entries SET status=?,report=?,note=?,reviewed_at=?,published_at=NULL,revision=? WHERE id=?')
      .run(status, report ? JSON.stringify(report) : JSON.stringify(before.report), note || null, now, revision, id);
    db.prepare('INSERT INTO audit(entry_id,action,note,created_at) VALUES(?,?,?,?)').run(id, action, note || null, now);
    return get(id);
  });
  return {
    get, list, change,
    create(payload) {
      const duplicate = db.prepare("SELECT id FROM entries WHERE channel_id=? AND kind=? AND status IN ('queued','processing','review')").get(payload.channelId, payload.kind);
      if (duplicate) return { duplicate: duplicate.id };
      const token = crypto.randomBytes(24).toString('base64url');
      const result = db.prepare('INSERT INTO entries(payload,channel_id,kind,token_hash,created_at) VALUES(?,?,?,?,?)')
        .run(JSON.stringify(payload), payload.channelId, payload.kind, crypto.createHash('sha256').update(token).digest('hex'), new Date().toISOString());
      return { id: Number(result.lastInsertRowid), token };
    },
    claim() {
      const row = db.prepare("SELECT id FROM entries WHERE status='queued' ORDER BY id LIMIT 1").get();
      if (!row) return null;
      db.prepare("UPDATE entries SET status='processing' WHERE id=? AND status='queued'").run(row.id);
      return get(row.id);
    },
    approved() { return db.prepare("SELECT * FROM entries WHERE status='approved' ORDER BY id").all().map(decode); },
    publication() { return db.prepare('SELECT * FROM publication WHERE id=1').get(); },
    published(revision) {
      db.prepare('UPDATE publication SET published=?,error=NULL WHERE id=1').run(revision);
      db.prepare("UPDATE entries SET published_at=? WHERE status IN ('approved','rejected') AND published_at IS NULL AND revision<=?").run(new Date().toISOString(), revision);
    },
    publishError(error) { db.prepare('UPDATE publication SET error=? WHERE id=1').run(String(error).slice(0, 300)); },
    close() { db.close(); },
  };
}
module.exports = { createStore };
