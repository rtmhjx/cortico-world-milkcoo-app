import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const digest = text => createHash('sha256').update(text).digest('hex');
export const uuid = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
export const validText = text => typeof text === 'string' && text.trim().length > 0 && text.length <= 4000;

export class RequestError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}

// The public build never opens a v5 database. A new pairing cannot read an older feed.
export class ChatStore {
  constructor(dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const db = this.db = new DatabaseSync(join(dir, 'milkcoo-public-v6.sqlite'));
    db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, grant_hash TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS feed(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        device_id TEXT NOT NULL REFERENCES sessions(id), kind TEXT NOT NULL,
        text TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL,
        in_reply_to TEXT, call_key TEXT UNIQUE
      );
      CREATE INDEX IF NOT EXISTS by_session ON feed(device_id,seq);
      CREATE INDEX IF NOT EXISTS outbox ON feed(seq) WHERE state='accepted';
    `);
    db.prepare('INSERT OR IGNORE INTO identity VALUES (1,?)').run(randomUUID());
    this.serverId = db.prepare('SELECT id FROM identity').get().id;
  }

  link(device) {
    if (!uuid(device)) throw new RequestError(400, 'BAD_SESSION');
    const token = randomBytes(32).toString('base64url');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('SELECT 1 FROM sessions WHERE id=?').get(device))
        throw new RequestError(409, 'USE_FRESH_SESSION');
      this.revoke();
      this.db.prepare('INSERT INTO sessions VALUES (?,?)').run(device, digest(token));
      this.db.exec('COMMIT');
      return token;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  revoke() {
    this.db.exec("UPDATE sessions SET grant_hash=NULL WHERE grant_hash IS NOT NULL; UPDATE feed SET state='cancelled' WHERE state='accepted'");
  }

  identify(header) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header ?? '')?.[1];
    const device = token && this.db.prepare('SELECT id FROM sessions WHERE grant_hash=?').get(digest(token));
    if (!device) throw new RequestError(401, 'PAIR_REQUIRED');
    return device.id;
  }

  accept(device, message) {
    if (device !== message.device_id) throw new RequestError(403, 'WRONG_SESSION');
    if (!uuid(message.id) || !validText(message.text)) throw new RequestError(400, 'BAD_MESSAGE');
    // Use the Core clock; a retry must keep its original sequence and delivery state.
    this.db.prepare(`INSERT INTO feed(id,device_id,kind,text,created_at,state)
      VALUES(?,?,'user_message',?,?,'accepted') ON CONFLICT(id) DO NOTHING`)
      .run(message.id, device, message.text, new Date().toISOString());
    const entry = this.db.prepare(`SELECT id,seq AS server_seq,state FROM feed
      WHERE id=? AND device_id=? AND kind='user_message' AND text=?`).get(message.id, device, message.text);
    if (!entry) throw new RequestError(409, 'MESSAGE_CONFLICT');
    return entry;
  }

  next() {
    return this.db.prepare("SELECT * FROM feed WHERE state='accepted' ORDER BY seq LIMIT 1").get();
  }

  settle(id, state) {
    this.db.prepare("UPDATE feed SET state=? WHERE id=? AND state='accepted'").run(state, id);
  }

  reply({ in_reply_to: parent, text } = {}, callId) {
    if (!uuid(parent) || !validText(text) || !callId) throw new RequestError(400, 'BAD_REPLY');
    const key = digest(JSON.stringify([parent, callId]));
    const row = this.db.prepare(`SELECT f.device_id FROM feed f JOIN sessions s ON s.id=f.device_id
      WHERE f.id=? AND f.kind='user_message' AND s.grant_hash IS NOT NULL`).get(parent);
    if (!row) throw new RequestError(404, 'NO_ACTIVE_RECIPIENT');
    this.db.prepare(`INSERT INTO feed(id,device_id,kind,text,created_at,state,in_reply_to,call_key)
      VALUES(?,?,'assistant_message',?,?,'delivered',?,?) ON CONFLICT(call_key) DO NOTHING`)
      .run(randomUUID(), row.device_id, text, new Date().toISOString(), parent, key);
    const result = this.db.prepare('SELECT id FROM feed WHERE call_key=? AND text=?').get(key, text);
    if (!result) throw new RequestError(409, 'REPLY_CONFLICT');
    return result.id;
  }

  page(device, after, limit) {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new RequestError(400, 'INVALID_PAGE');
    const rows = this.db.prepare(`SELECT seq,id,kind,text,device_id,created_at,state,in_reply_to
      FROM feed WHERE device_id=? AND seq>? ORDER BY seq LIMIT ?`).all(device, after, limit + 1);
    const items = rows.slice(0, limit);
    return { server_id: this.serverId, items, next_cursor: items.at(-1)?.seq ?? after, has_more: rows.length > limit };
  }
  close() { this.db.close(); }
}
