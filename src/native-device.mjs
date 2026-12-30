import { createHash } from 'node:crypto';
import { NativeEvents } from './native-events.mjs';
import { MobileError } from './store.mjs';
import { isFrame, playbackKey, receiptStatus, resultStates } from './native-receipt.mjs';

export const nativePaths = ['/native/capabilities', '/native/capture', '/native/tts', '/native/notification', '/native/audio'];
const paths = new Set([...nativePaths, '/native/media']);
const captureWindowMs = 30_000;
const pendingFrame = `path='/native/capture' AND state='queued' AND result IS NULL
  AND COALESCE(json_extract(args,'$.source'),'screen') IN ('screen','camera')`;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const canonical = value => JSON.stringify(value, (_k, v) => object(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
const validId = value => typeof value === 'string' && value.trim() && value.length <= 200;
const recent = time => {
  const age = Date.now() - Date.parse(time);
  return age >= 0 && age < captureWindowMs;
};

function deviceView(row) {
  return row && { ...row, capabilities: JSON.parse(row.capabilities), online: recent(row.seen_at) };
}

// A new frame requires a currently advertised capture session. A successful
// preflight cannot authorize capture. Android checks the live permission again.
function captureAdmission(device, source) {
  const capture = device?.capabilities?.capture;
  if (!device?.online || (capture?.device_id && capture.device_id !== device.device_id)) return 'unavailable';
  const session = capture?.[source];
  if (session?.state === 'needs_permission') return 'needs_permission';
  if (session?.active !== true || (session.state && session.state !== 'available')) return 'unavailable';
  return 'queued';
}

// Decode fresh statements and readbacks identically. Derive status only
// from committed data, never from a caller-owned object that can change.
function receipt(record) {
  return { ...record, ...receiptStatus(record) };
}

function updatedReceipt(prior, change) {
  const { phase: _phase, outcome: _outcome, ...record } = prior;
  return receipt({ ...record, ...change });
}

function operationView(found) {
  if (!found) return null;
  const { effect, observed_at, ...row } = found;
  row.args = JSON.parse(row.args);
  row.result = row.result ? JSON.parse(row.result) : null;
  if (effect) {
    row.effect = JSON.parse(effect);
    row.effect_observed_at = observed_at;
  }
  // Reads can race the expiry timer. Return the same evidence
  // before the write, after it, and after reopening the database.
  const expired = row.state === 'capture_expired'
    || (row.state === 'queued' && !row.result && isFrame(row) && Date.parse(row.created_at) + captureWindowMs <= Date.now());
  if (expired) row.state = 'unavailable';
  if (!row.result && ['unavailable', 'needs_permission'].includes(row.state)) {
    row.reason = expired ? 'capture_expired' : 'capture_requires_live_session';
    row.declined_by = 'world';
  }
  return receipt(row);
}

/** Durable, targeted operations. Re-polling a claim asks Android to resend its stored receipt. */
export class NativeDeviceChannel {
  constructor(store, wake, deadlineChanged) {
    this.deadlineChanged = deadlineChanged;
    this.store = store;
    this.db = store.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS native_devices(device_id TEXT PRIMARY KEY, capabilities TEXT, seen_at TEXT);
      CREATE TABLE IF NOT EXISTS native_operations(operation_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, world_id TEXT NOT NULL,
        path TEXT NOT NULL, args TEXT NOT NULL, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS native_pending ON native_operations(device_id, created_at)
        WHERE result IS NULL AND state IN ('queued','claimed');
      CREATE INDEX IF NOT EXISTS native_frame_queue ON native_operations(created_at) WHERE ${pendingFrame};
      CREATE TABLE IF NOT EXISTS native_effects(operation_id TEXT PRIMARY KEY, effect TEXT NOT NULL, observed_at TEXT NOT NULL);`);
    this.events = new NativeEvents(this.db, wake);
    // Polling is the hot path and normally carries no work. Compile SQL
    // once and expire only the pending rows selected for this phone.
    this.insertOperation = this.db.prepare(`INSERT INTO native_operations VALUES(
      :operation_id, :device_id, :world_id, :path, :args, :state, :result, :created_at)`);
    this.saveResult = this.db.prepare(`UPDATE native_operations SET state=?,result=?
      WHERE operation_id=? AND state='claimed' AND result IS NULL`);
    this.saveEffect = this.db.prepare('INSERT INTO native_effects VALUES(?,?,?)');
    this.register = this.db.prepare(`INSERT INTO native_devices VALUES(?,?,?)
      ON CONFLICT(device_id) DO UPDATE SET capabilities=excluded.capabilities, seen_at=excluded.seen_at
      WHERE capabilities IS NOT excluded.capabilities OR seen_at IS NOT excluded.seen_at`);
    this.claimable = this.db.prepare(`SELECT * FROM native_operations WHERE device_id=?
      AND result IS NULL AND state IN ('queued','claimed') ORDER BY created_at, rowid LIMIT 4`);
    this.claim = this.db.prepare("UPDATE native_operations SET state='claimed' WHERE operation_id=? AND state='queued' AND result IS NULL");
    this.firstFrame = this.db.prepare(`SELECT created_at FROM native_operations WHERE ${pendingFrame} ORDER BY created_at LIMIT 1`);
    // Persist a distinct host-only reason without changing the schema used by
    // old clients. The public state remains unavailable, with no phone result.
    this.expiredFrames = this.db.prepare(`UPDATE native_operations SET state='capture_expired'
      WHERE ${pendingFrame} AND created_at<=? RETURNING operation_id`);
    this.nextExpiry = this.frameDeadline();
    this.listDevices = this.db.prepare('SELECT * FROM native_devices');
    this.findDevice = this.db.prepare('SELECT * FROM native_devices WHERE device_id=?');
    this.findOperation = this.db.prepare(`SELECT o.*,e.effect,e.observed_at FROM native_operations o
      LEFT JOIN native_effects e USING(operation_id) WHERE operation_id=?`);
  }

  mediaKey(device, id) { return 'native-' + createHash('sha256').update(JSON.stringify([device, id])).digest('hex'); }
  media(device, id) { return this.store.getMedia(this.mediaKey(device, id)); }
  devices() { return this.listDevices.all().map(deviceView); }

  hasRecentPoll(deviceId) {
    const device = deviceView(this.findDevice.get(deviceId));
    return !!device?.online && device.capabilities?.protocol === 'tina-native/1'
      && device.capabilities.capture?.device_id === deviceId;
  }

  // A retried call may have multiple observers. Only their waits are
  // cancellable. The durable operation outlives every one of them.
  waiting = new Map();
  waitForReceipt(id, ms, signal) {
    return new Promise(resolve => {
      const listeners = this.waiting.get(id) ?? new Set();
      this.waiting.set(id, listeners);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        listeners.delete(done);
        if (!listeners.size) this.waiting.delete(id);
        resolve();
      };
      const timer = setTimeout(done, ms);
      listeners.add(done);
      if (signal?.aborted) done();
      else signal?.addEventListener('abort', done, { once: true });
    });
  }

  notify(id) {
    for (const done of this.waiting.get(id) ?? []) done();
  }

  close() {
    for (const id of this.waiting.keys()) this.notify(id);
  }

  frameDeadline() {
    const first = this.firstFrame.get();
    return first ? Date.parse(first.created_at) + captureWindowMs : Infinity;
  }

  setDeadline(at) {
    if (at === this.nextExpiry) return;
    this.nextExpiry = at;
    this.deadlineChanged?.();
  }

  expireFrames(now = Date.now()) {
    if (now < this.nextExpiry) return;
    const expired = this.store.transaction(() => {
      const rows = this.expiredFrames.all(new Date(now - captureWindowMs).toISOString());
      for (const row of rows) this.events.add(row.operation_id, 'admission');
      return rows;
    });
    for (const row of expired) this.notify(row.operation_id);
    this.setDeadline(this.frameDeadline());
  }

  enqueue({ operation_id, device_id, world_id, path, args = {} }) {
    if (![operation_id, device_id, world_id].every(validId) || !paths.has(path) || !object(args)) {
      throw new MobileError('INVALID_NATIVE_OPERATION');
    }
    const encoded = canonical(args), prior = this.row(operation_id);
    if (prior) {
      if (prior.device_id !== device_id || prior.world_id !== world_id || prior.path !== path || canonical(prior.args) !== encoded) {
        throw new MobileError('NATIVE_OPERATION_CONFLICT', 409);
      }
      return prior;
    }
    // Save rejected admissions too. A retry of an old call must not start a new
    // capture after the user opens a session. No phone result is invented here.
    const created = new Date();
    const frame = isFrame({ path, args });
    const state = frame
      ? captureAdmission(deviceView(this.findDevice.get(device_id)), args.source ?? 'screen') : 'queued';
    const saved = { operation_id, device_id, world_id, path, args: encoded,
      state, result: null, created_at: created.toISOString() };
    this.store.transaction(() => {
      if (!this.insertOperation.run(saved).changes) throw new MobileError('NATIVE_OPERATION_CONFLICT', 409);
      if (state !== 'queued') this.events.add(operation_id, 'admission');
    });
    if (frame && state === 'queued') this.setDeadline(Math.min(this.nextExpiry, created.getTime() + captureWindowMs));
    return operationView(saved);
  }

  row(id) {
    return validId(id) ? operationView(this.findOperation.get(id)) : null;
  }

  poll({ device_id, capabilities }) {
    if (!validId(device_id) || (capabilities != null && !object(capabilities))) throw new MobileError('INVALID_DEVICE');
    this.expireFrames();
    let claimedFrame = false;
    const operations = this.store.transaction(() => {
      this.register.run(device_id, JSON.stringify(capabilities ?? {}), new Date().toISOString());
      return this.claimable.all(device_id).map(row => {
        // BEGIN IMMEDIATE keeps the selected rows stable. A retry reuses
        // the claim, without another write or a separate read per operation.
        const queued = row.state === 'queued';
        if (queued) {
          if (!this.claim.run(row.operation_id).changes) throw new MobileError('NATIVE_NOT_CLAIMED', 409);
          row.state = 'claimed';
        }
        const operation = operationView(row);
        if (queued && isFrame(operation)) claimedFrame = true;
        return operation;
      });
    });
    if (claimedFrame) this.setDeadline(this.frameDeadline());
    return { operations, native_effects: true, server_id: this.store.serverId };
  }

  target(operationId, deviceId) {
    const row = this.row(operationId);
    if (!row || row.device_id !== deviceId) throw new MobileError('NATIVE_OPERATION_NOT_FOUND', 404);
    return row;
  }

  complete({ device_id, operation_id, result, media }) {
    const prior = this.target(operation_id, device_id);
    if (!object(result) || !resultStates.has(result.state)
        || (result.device_id !== undefined && result.device_id !== device_id)) throw new MobileError('INVALID_NATIVE_RESULT');
    if (prior.result) {
      if (canonical(prior.result) !== canonical(result)) throw new MobileError('NATIVE_RESULT_CONFLICT', 409);
      return prior;
    }
    if (prior.state !== 'claimed') throw new MobileError('NATIVE_NOT_CLAIMED', 409);
    if (isFrame(prior) && result.state === 'succeeded') {
      if (typeof result.media_id !== 'string' || !/^[a-f0-9]{64}$/.test(result.media_id)
          || typeof result.captured_at !== 'string' || !Number.isFinite(Date.parse(result.captured_at))
          || (result.source && result.source !== (prior.args.source ?? 'screen'))
          || (media?.data && media.mime !== 'image/jpeg')) {
        throw new MobileError('INVALID_CAPTURE_RECEIPT');
      }
    }
    let bytes;
    if (media?.data && result.media_id) {
      if (typeof media.data !== 'string' || typeof media.mime !== 'string') throw new MobileError('INVALID_NATIVE_MEDIA');
      bytes = Buffer.from(media.data, 'base64');
      if (!bytes.length || bytes.length > 8 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== result.media_id) {
        throw new MobileError('INVALID_NATIVE_MEDIA');
      }
    }
    const encoded = JSON.stringify(result);
    this.store.transaction(() => {
      if (bytes) this.store.putMedia(this.mediaKey(device_id, result.media_id), device_id, media.mime, result.media_id, bytes);
      else if (result.state === 'succeeded' && result.media_id && !this.store.getMediaInfo(this.mediaKey(device_id, result.media_id))) {
        throw new MobileError('NATIVE_MEDIA_MISSING', 409);
      }
      if (!this.saveResult.run(result.state, encoded, operation_id).changes) throw new MobileError('NATIVE_RESULT_CONFLICT', 409);
      this.events.add(operation_id, 'result');
    });
    this.notify(operation_id);
    return updatedReceipt(prior, { state: result.state, result: JSON.parse(encoded) });
  }

  // Acknowledgement and terminal effect are independently replayable. A new
  // callback cannot change the accepted receipt or complete another playback.
  recordEffect({ device_id, operation_id, effect }) {
    const prior = this.target(operation_id, device_id);
    const key = playbackKey(prior);
    if (!key || !prior.result || prior.result.ok === false || !['speaking', 'queued'].includes(prior.state)) {
      throw new MobileError('NATIVE_EFFECT_NOT_EXPECTED', 409);
    }
    if (!object(effect) || !['succeeded', 'playback_error', 'stopped'].includes(effect.state)
        || !validId(effect[key]) || effect[key] !== prior.result[key]
        || Object.keys(effect).some(name => name !== key && name !== 'state')) {
      throw new MobileError('INVALID_NATIVE_EFFECT');
    }
    if (prior.effect) {
      if (canonical(prior.effect) !== canonical(effect)) throw new MobileError('NATIVE_EFFECT_CONFLICT', 409);
      return prior;
    }
    const encoded = canonical(effect), observed = new Date().toISOString();
    this.store.transaction(() => {
      if (!this.saveEffect.run(operation_id, encoded, observed).changes) throw new MobileError('NATIVE_EFFECT_CONFLICT', 409);
      this.events.add(operation_id, 'effect');
    });
    return updatedReceipt(prior, { effect: JSON.parse(encoded), effect_observed_at: observed });
  }
}
