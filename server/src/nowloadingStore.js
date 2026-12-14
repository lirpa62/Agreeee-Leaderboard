const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Publication timestamps do not invalidate an open editor; record edits and review actions do.
function editVersion(row) {
  return crypto.createHash('sha256').update(JSON.stringify([
    row.payload,row.status,row.report,row.note,row.reviewed_at,
  ])).digest('hex');
}

function createStore(directory, {recoverProcessing=true}={}) {
  fs.mkdirSync(directory, { recursive: true });
  const db = new Database(path.join(directory, 'nowloading.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL DEFAULT 'queued',
    payload TEXT NOT NULL, channel_id TEXT NOT NULL, kind TEXT NOT NULL,
    token_hash TEXT NOT NULL, report TEXT, note TEXT,
    created_at TEXT NOT NULL, reviewed_at TEXT, published_at TEXT, revision INTEGER NOT NULL DEFAULT 0,
    first_published_at TEXT
  );
  CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL,
    action TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS first_achievements (kind TEXT PRIMARY KEY CHECK(kind IN ('main','ending','speedrun')),channel_id TEXT NOT NULL,entry_id INTEGER NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS publication (id INTEGER PRIMARY KEY CHECK(id=1),
    revision INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 0, error TEXT);
  INSERT OR IGNORE INTO publication(id,revision) VALUES(1,1);`);
  if (!db.prepare('PRAGMA table_info(entries)').all().some(column=>column.name==='first_published_at')) {
    db.transaction(()=>{
      db.exec('ALTER TABLE entries ADD COLUMN first_published_at TEXT');
      // Older versions reset published_at on edits. Use the earliest approval history
      // as a conservative backfill so a recent link edit cannot make an old record NEW.
      db.exec(`UPDATE entries SET first_published_at=COALESCE(
        (SELECT MIN(created_at) FROM audit WHERE entry_id=entries.id AND action IN ('approve','auto_approve')),
        published_at) WHERE published_at IS NOT NULL OR status='approved'`);
    })();
  }
  // Interrupted OCR jobs may be retried; an approved/rejected entry is never requeued.
  if(recoverProcessing)db.prepare("UPDATE entries SET status='queued' WHERE status='processing'").run();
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
    if(status==='approved'&&before.kind==='speedrun'&&!db.prepare("SELECT 1 FROM first_achievements WHERE kind='speedrun'").get()&&db.prepare("SELECT count(*) AS n FROM entries WHERE kind='speedrun' AND status='approved'").get().n===1) {
      db.prepare("INSERT INTO first_achievements(kind,channel_id,entry_id,created_at) VALUES('speedrun',?,?,?)").run(before.channel_id,id,now);
      db.prepare('INSERT INTO audit(entry_id,action,note,created_at) VALUES(?,?,?,?)').run(id,'first_speedrun','첫 유효 스피드런 승인으로 최초 달성 배지를 지정했습니다.',now);
    }
    return get(id);
  });
  return {
    get, list, change,
    bestHall(channelId) {
      return decode(db.prepare("SELECT * FROM entries WHERE channel_id=? AND kind='record' AND status='approved' ORDER BY json_extract(payload,'$.seconds'),id LIMIT 1").get(channelId));
    },
    hasTrueEnding(channelId) {
      return Boolean(db.prepare("SELECT 1 FROM entries WHERE channel_id=? AND status='approved' AND (kind='ending' OR (kind='record' AND json_extract(payload,'$.hasTrueEndingBadge')=1)) LIMIT 1").get(channelId));
    },
    bestShortcut(channelId,excludeId=0) {
      return decode(db.prepare("SELECT * FROM entries WHERE channel_id=? AND kind='shortcut' AND status='approved' AND id<>? ORDER BY json_extract(payload,'$.seconds'),id LIMIT 1").get(channelId,excludeId));
    },
    bestSpeedrun(channelId,excludeId=0) {
      return decode(db.prepare("SELECT * FROM entries WHERE channel_id=? AND kind='speedrun' AND status='approved' AND id<>? ORDER BY COALESCE(json_extract(payload,'$.centiseconds'),json_extract(payload,'$.seconds')*100),id LIMIT 1").get(channelId,excludeId));
    },
    firsts() {return Object.fromEntries(db.prepare('SELECT * FROM first_achievements').all().map(row=>[row.kind,{channelId:row.channel_id,entryId:row.entry_id}]));},
    setFirst: db.transaction((kind,id,{remove=false,expected=null,note=''}={})=>{
      if(!['main','ending','speedrun'].includes(kind))return {error:'invalid'};
      const before=db.prepare('SELECT * FROM first_achievements WHERE kind=?').get(kind);
      if((before?.entry_id ?? null)!==expected)return {error:'conflict'};
      const row=get(id),p=row?.payload;
      if(!row||row.status!=='approved'||(remove?before?.channel_id!==p.channelId:
        kind==='main'?!p.hasClearBadge||['shortcut','ending'].includes(p.kind):kind==='ending'?!p.hasTrueEndingBadge||p.kind==='shortcut':p.kind!=='speedrun'))return {error:'ineligible'};
      const now=new Date().toISOString();
      if(remove)db.prepare('DELETE FROM first_achievements WHERE kind=?').run(kind);
      else db.prepare('INSERT INTO first_achievements(kind,channel_id,entry_id,created_at) VALUES(?,?,?,?) ON CONFLICT(kind) DO UPDATE SET channel_id=excluded.channel_id,entry_id=excluded.entry_id,created_at=excluded.created_at').run(kind,p.channelId,id,now);
      db.prepare('UPDATE publication SET revision=revision+1 WHERE id=1').run();
      db.prepare('INSERT INTO audit(entry_id,action,note,created_at) VALUES(?,?,?,?)').run(id,'first_'+kind,JSON.stringify({remove,before:before?.channel_id||null,after:remove?null:p.channelId,note}),now);
      return {ok:true};
    }),
    edit: db.transaction((id, payload, expectedVersion, note) => {
      const before=get(id);
      if (!before) return {error:'missing'};
      if (before.status==='processing') return {error:'processing'};
      if (editVersion(before)!==expectedVersion) return {error:'conflict'};
      if (JSON.stringify(before.payload)===JSON.stringify(payload)) return {row:before,unchanged:true};
      const now=new Date().toISOString();
      // Queued work becomes manual review so an old OCR result can never approve edited evidence.
      const status=before.status==='queued'?'review':before.status;
      if (before.status==='approved') db.prepare('UPDATE publication SET revision=revision+1 WHERE id=1').run();
      const revision=db.prepare('SELECT revision FROM publication WHERE id=1').get().revision;
      const report={...before.report,automatic:false,adminEdited:true,needsBadgeClip:false};
      const message=note || '관리자가 기록과 증빙을 수정했습니다.';
      db.prepare('UPDATE entries SET payload=?,kind=?,status=?,report=?,note=?,reviewed_at=?,published_at=NULL,revision=? WHERE id=?')
        .run(JSON.stringify(payload),payload.kind,status,JSON.stringify(report),message,now,revision,id);
      db.prepare('INSERT INTO audit(entry_id,action,note,created_at) VALUES(?,?,?,?)')
        .run(id,'edit',JSON.stringify({note:message,before:before.payload,after:payload}),now);
      return {row:get(id),unchanged:false};
    }),
    owns(id, token) {
      const row=get(id);
      if (!row || typeof token!=='string' || token.length>128) return false;
      const hashed=crypto.createHash('sha256').update(token).digest();
      return crypto.timingSafeEqual(hashed,Buffer.from(row.token_hash,'hex'));
    },
    addEvidence: db.transaction((id, badgeClipUrl) => {
      const row=get(id);
      if (!row || row.status!=='review' || row.report?.needsBadgeClip!==true) return null;
      db.prepare("UPDATE entries SET payload=?,status='queued',report=NULL,note=?,reviewed_at=NULL WHERE id=?")
        .run(JSON.stringify({...row.payload,badgeClipUrl}),'추가 배지 클립을 접수했습니다. 자동 판독을 다시 진행합니다.',id);
      db.prepare('INSERT INTO audit(entry_id,action,note,created_at) VALUES(?,?,?,?)')
        .run(id,'add_evidence','제출자가 배지 증빙 클립을 추가했습니다.',new Date().toISOString());
      return get(id);
    }),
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
    published: db.transaction((revision, firstListings = []) => {
      const now=new Date().toISOString();
      db.prepare('UPDATE publication SET published=?,error=NULL WHERE id=1').run(revision);
      db.prepare("UPDATE entries SET published_at=? WHERE status IN ('approved','rejected') AND published_at IS NULL AND revision<=?").run(now, revision);
      const first=db.prepare('UPDATE entries SET first_published_at=? WHERE id=? AND first_published_at IS NULL');
      for (const {id,listedAt} of firstListings) first.run(listedAt,id);
    }),
    publishError(error) { db.prepare('UPDATE publication SET error=? WHERE id=1').run(String(error).slice(0, 300)); },
    close() { db.close(); },
  };
}
module.exports = { createStore, editVersion };
