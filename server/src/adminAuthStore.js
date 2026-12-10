const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

function equalHash(a, b) {
  return typeof a === "string" && typeof b === "string" && a.length === 64 && b.length === 64 &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function createAdminAuthStore(filename = path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), "admin-auth.db")) {
  if (filename !== ":memory:") fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const db = new Database(filename);
  if (filename !== ":memory:") fs.chmodSync(filename, 0o600);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_state (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      user_id TEXT NOT NULL, setup_hash TEXT, setup_expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS admin_passkeys (
      id TEXT PRIMARY KEY, public_key BLOB NOT NULL, counter INTEGER NOT NULL,
      transports TEXT NOT NULL, device_type TEXT NOT NULL, backed_up INTEGER NOT NULL,
      label TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  db.prepare("INSERT OR IGNORE INTO admin_state(singleton,user_id) VALUES(1,?)")
    .run(crypto.randomBytes(32).toString("base64url"));
  const count = () => db.prepare("SELECT count(*) n FROM admin_passkeys").get().n;
  const state = () => db.prepare("SELECT * FROM admin_state WHERE singleton=1").get();
  const setupMatches = (code) => state().setup_expires_at > Date.now() && typeof code === "string" && code.length <= 256 &&
    equalHash(crypto.createHash("sha256").update(code.trim()).digest("hex"), state().setup_hash);
  const list = () => db.prepare("SELECT id,transports,device_type,backed_up,label,created_at FROM admin_passkeys ORDER BY created_at,id")
    .all().map((row) => ({ ...row, transports: JSON.parse(row.transports), backed_up: Boolean(row.backed_up) }));
  const get = (id) => {
    const row = db.prepare("SELECT * FROM admin_passkeys WHERE id=?").get(id);
    return row && { id: row.id, publicKey: new Uint8Array(row.public_key), counter: row.counter, transports: JSON.parse(row.transports) };
  };
  const enroll = db.transaction((credential, metadata, setupHash) => {
    if (setupHash !== undefined) {
      if (count() || state().setup_expires_at <= Date.now() || !equalHash(setupHash, state().setup_hash)) throw new Error("Setup authorization no longer valid");
    } else if (!count()) throw new Error("Initial registration requires setup authorization");
    db.prepare("INSERT INTO admin_passkeys(id,public_key,counter,transports,device_type,backed_up,label) VALUES(?,?,?,?,?,?,?)")
      .run(credential.id, Buffer.from(credential.publicKey), credential.counter,
        JSON.stringify(credential.transports || []), metadata.deviceType,
        metadata.backedUp ? 1 : 0, metadata.label);
    if (setupHash !== undefined) db.prepare("UPDATE admin_state SET setup_hash=NULL,setup_expires_at=NULL WHERE singleton=1").run();
  });
  const beginSetup = db.transaction((hash, reset = false) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid setup hash");
    if (count() && !reset) throw new Error("Passkeys already enrolled; explicit recovery is required");
    if (reset) {
      db.prepare("DELETE FROM admin_passkeys").run();
      db.prepare("UPDATE admin_state SET user_id=? WHERE singleton=1").run(crypto.randomBytes(32).toString("base64url"));
    }
    db.prepare("UPDATE admin_state SET setup_hash=?,setup_expires_at=? WHERE singleton=1").run(hash, Date.now()+30*60_000);
  });
  const advanceCounter = (id, previous, next) => {
    if (!db.prepare("UPDATE admin_passkeys SET counter=? WHERE id=? AND counter=?").run(next,id,previous).changes) {
      throw new Error("Credential changed during authentication");
    }
  };
  return { count, state, setupMatches, list, get, enroll, beginSetup, advanceCounter, backup: (target) => db.backup(target), close: () => db.close() };
}
module.exports = { createAdminAuthStore };
