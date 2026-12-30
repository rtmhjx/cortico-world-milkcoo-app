import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export class MobileError extends Error {
  constructor(code, status = 400) { super(code); this.status = status; }
}

const pendingFilter = "kind IN ('user_message','pet_touch') AND delivery_state='accepted' AND host_cursor IS NULL";
const equalPayload = (a, b) => ['device_id', 'text', 'created_at', 'source_ref', 'in_reply_to']
  .every(key => (a[key] ?? null) === (b[key] ?? null));

/** Immutable originals + append-only feed. Delivery state never means a human read it. */
export class MobileStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY, device_id TEXT NOT NULL, kind TEXT NOT NULL,
        text TEXT NOT NULL, created_at TEXT NOT NULL, source_ref TEXT,
        in_reply_to TEXT, delivery_state TEXT, host_cursor INTEGER,
        server_seq INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS feed (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        device_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
        created_at TEXT NOT NULL, source_ref TEXT, in_reply_to TEXT, state TEXT
      );
      CREATE INDEX IF NOT EXISTS feed_device_seq ON feed(device_id, seq);
      CREATE INDEX IF NOT EXISTS records_dispatch ON records(kind, delivery_state, host_cursor);
      CREATE TABLE IF NOT EXISTS media (
        id TEXT PRIMARY KEY, device_id TEXT NOT NULL, mime TEXT NOT NULL,
        sha256 TEXT NOT NULL, data BLOB NOT NULL, file_name TEXT
      );`);
    // Preserve existing media and add only the optional user-facing name.
    if (!this.db.prepare('PRAGMA table_info(media)').all().some(column => column.name === 'file_name'))
      this.db.exec('ALTER TABLE media ADD COLUMN file_name TEXT');
    this.db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES (?,?)').run('server_id', randomUUID());
    // Status counts never load waiting message bodies or attachments.
    this.lookup = this.db.prepare('SELECT * FROM records WHERE id=?');
    this.addFeed = this.db.prepare(`INSERT INTO feed(id,device_id,kind,text,created_at,source_ref,in_reply_to,state)
      VALUES (?,?,?,?,?,?,?,?)`);
    this.addRecord = this.db.prepare(`INSERT INTO records(id,device_id,kind,text,created_at,source_ref,in_reply_to,delivery_state,server_seq)
      VALUES (?,?,?,?,?,?,?,?,?) RETURNING *`);
    this.attachCursor = this.db.prepare('UPDATE records SET host_cursor=? WHERE id=? AND host_cursor IS NULL');
    this.finish = this.db.prepare(`UPDATE records SET delivery_state=?
      WHERE id=? AND kind IN ('user_message','pet_touch') AND delivery_state='accepted' RETURNING device_id`);
    this.readPending = this.db.prepare(`SELECT * FROM records WHERE ${pendingFilter} ORDER BY server_seq`);
    this.countPending = this.db.prepare(`SELECT COUNT(*) AS total FROM records WHERE ${pendingFilter}`);
    const meta = this.db.prepare("SELECT key,value FROM meta WHERE key IN ('server_id','unwritten_receipts')").all();
    this.serverId = meta.find(row => row.key === 'server_id').value;
    const saved = meta.find(row => row.key === 'unwritten_receipts');
    this.#receipts = new Map(saved ? JSON.parse(saved.value) : []);
    this.#savedCount = this.#receipts.size;
  }
  close() {
    try { this.#saveReceipts(); }
    finally { this.db.close(); }
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  sourceRef(id) { return `mobile://${this.serverId}/${encodeURIComponent(id)}`; }
  getMedia(id) { return this.db.prepare('SELECT * FROM media WHERE id=?').get(id) ?? null; }
  getMediaInfo(id) { return this.db.prepare('SELECT id,device_id,mime,sha256,length(data) AS size,file_name FROM media WHERE id=?').get(id) ?? null; }
  putMedia(id, device, mime, sha256, data, fileName = null) {
    const saved = this.db.prepare(`INSERT INTO media(id,device_id,mime,sha256,data,file_name)
      VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(id, device, mime, sha256, data, fileName);
    if (saved.changes) return true;
    const existing = this.getMedia(id);
    if (existing.device_id !== device || existing.mime !== mime || existing.sha256 !== sha256 ||
        (existing.file_name ?? null) !== fileName || !Buffer.from(existing.data).equals(data))
      throw new MobileError('MEDIA_ID_PAYLOAD_CONFLICT', 409);
    return false;
  }
  get(id) { return this.lookup.get(id) ?? null; }
  insert(input, kind, attachment) {
    return this.#insert(input, kind, attachment);
  }
  insertBufferedTouch(input, explanation) {
    return this.#insert(input, 'pet_touch', undefined, explanation);
  }
  #insert(input, kind, attachment, bufferedTouch) {
    // Media, record and feed are one message. A failed replay cannot leave
    // unrelated bytes addressable under an existing text-only message ID.
    if (attachment) input = { ...input, source_ref: 'coo-media:' + input.id };
    return this.transaction(() => {
      if (attachment) this.putMedia(input.id, input.device_id, attachment.mime, attachment.hash, attachment.bytes, attachment.fileName);
      const existing = this.get(input.id);
      // The host creates timestamps for its own replies. A retry reuses the
      // original one, but device-supplied timestamps still participate in equality.
      if (kind === 'assistant_message' && input.created_at === undefined)
        input = { ...input, created_at: existing?.created_at ?? new Date().toISOString() };
      if (existing) {
        if (existing.kind !== kind || !equalPayload(existing, input)) throw new MobileError('ID_PAYLOAD_CONFLICT', 409);
        return { record: existing, inserted: false };
      }
      const state = kind === 'user_message' || kind === 'pet_touch' ? 'accepted' : null;
      // Allocate the public sequence once, then persist the immutable original
      // with that sequence. Both feed rows or neither survive an admission error.
      const { id, device_id, text, created_at, source_ref, in_reply_to } = input;
      const { lastInsertRowid } = this.addFeed.run(id, device_id, kind, text, created_at,
        source_ref ?? this.sourceRef(id), in_reply_to ?? null, state);
      const record = this.addRecord.get(id, device_id, kind, text, created_at, source_ref ?? null, in_reply_to ?? null,
        bufferedTouch ? 'delivered' : state, Number(lastInsertRowid));
      if (bufferedTouch) this.#appendState(id, device_id, 'delivered', bufferedTouch);
      return { record, inserted: true };
    });
  }
  #appendState(id, device, state, explanation) {
    const row = this.addFeed.run(`state-${randomUUID()}`, device, 'message_state', explanation,
      new Date().toISOString(), this.sourceRef(id), id, state);
    if (row.changes !== 1) throw new MobileError('RECEIPT_NOT_SAVED', 503);
  }
  ack(record) {
    return { id: record.id, state: record.delivery_state === 'delivered' ? 'delivered' : 'accepted', server_seq: record.server_seq };
  }
  pending() {
    const rows = this.readPending.all();
    return this.#receipts.size ? rows.filter(row => !this.#receipts.has(row.id)) : rows;
  }
  setHostCursor(id, cursor) {
    this.attachCursor.run(cursor, id);
  }
  settle(id, state, explanation = '', cursor) {
    return this.transaction(() => {
      // The pending scan excludes a row with a cursor. An archive-only push
      // must stay discoverable for retry if its local receipt cannot commit.
      if (cursor != null) this.setHostCursor(id, cursor);
      return this.#finishRecord(id, state, explanation);
    });
  }
  #finishRecord(id, state, explanation) {
    const row = this.finish.get(state, id);
    if (!row) return false;
    this.#appendState(id, row.device_id, state, explanation);
    return true;
  }

  // Core already handled these messages. Never resubmit their bodies to
  // recover a phone receipt. Keep the first outcome until the batch commits.
  #receipts;
  #savedCount;
  settleBatch(batch = this.#receipts) {
    if (!batch.size) return;
    // A new batch can still commit when an earlier receipt needs a retry.
    const retry = batch === this.#receipts;
    try {
      this.transaction(() => {
        for (const [id, state] of batch) this.#finishRecord(id, this.#receipts.get(id) ?? state, '');
        if (retry && this.#savedCount) this.db.exec("DELETE FROM meta WHERE key='unwritten_receipts'");
      });
    } catch (error) {
      if (!retry) for (const [id, state] of batch) if (!this.#receipts.has(id)) this.#receipts.set(id, state);
      // Only a failed batch needs a recovery record. Keep the in-memory copy
      // if SQLite itself is unavailable, then use the normal dispatch retry.
      this.#saveReceipts();
      throw error;
    }
    if (retry) {
      this.#receipts.clear();
      this.#savedCount = 0;
    }
  }
  #saveReceipts() {
    if (this.#receipts.size === this.#savedCount) return;
    const saved = this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('unwritten_receipts',?)")
      .run(JSON.stringify([...this.#receipts]));
    if (saved.changes !== 1) throw new MobileError('RECEIPT_NOT_SAVED', 503);
    this.#savedCount = this.#receipts.size;
  }
  feed(device, after, limit) {
    const rows = this.db.prepare('SELECT * FROM feed WHERE device_id=? AND seq>? ORDER BY seq LIMIT ?').all(device, after, limit + 1);
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(row => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)));
    return { server_id: this.serverId, items, next_cursor: items.at(-1)?.seq ?? after, has_more: hasMore };
  }
  status(device) {
    const rows = device
      ? this.db.prepare('SELECT kind,delivery_state,COUNT(*) AS count FROM records WHERE device_id=? GROUP BY kind,delivery_state').all(device)
      : this.db.prepare('SELECT kind,delivery_state,COUNT(*) AS count FROM records GROUP BY kind,delivery_state').all();
    return { server_id: this.serverId, device_id: device ?? null, counts: rows, dispatch_pending: this.countPending.get().total };
  }
}
