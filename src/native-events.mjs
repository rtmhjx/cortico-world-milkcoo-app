import { createHash } from 'node:crypto';
import { isFrame, receiptStatus } from './native-receipt.mjs';

function capability(row) {
  if (isFrame(row)) return row.args.source ?? 'screen';
  if (row.path !== '/native/audio') return row.path.slice('/native/'.length);
  const action = row.args.action;
  return ['tts', 'play_media', 'stop', 'vibrate'].includes(action) ? action : 'audio';
}

function metadata(row, kind) {
  // Both the receipt and its effect may already exist when a backlog drains.
  // Reconstruct each phase using only the evidence available at that stage.
  const effect = kind === 'effect' ? { state: row.effect.state } : undefined;
  return {
    source_kind: 'native_receipt', reply_channel: 'none', receipt_kind: kind,
    operation_id: row.operation_id, device_id: row.device_id, world_id: row.world_id,
    action: isFrame(row) ? 'capture' : 'device_request', capability: capability(row), path: row.path,
    state: row.state, ...receiptStatus({ ...row, effect }), ...(effect && { effect }),
    // These are fixed host codes, never device-supplied error text.
    ...(kind === 'admission' && { reason: row.reason }),
  };
}

// Only a reference is queued in the same SQLite commit as the receipt. Keep
// speech, pictures, playback IDs and device-supplied text out of the event log.
export class NativeEvents {
  constructor(db, wake) {
    db.exec(`CREATE TABLE IF NOT EXISTS native_observations(
      operation_id TEXT NOT NULL, kind TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY(operation_id,kind))`);
    this.queue = db.prepare('INSERT INTO native_observations VALUES(?,?,?)');
    this.next = db.prepare('SELECT * FROM native_observations ORDER BY rowid LIMIT 32');
    this.remove = db.prepare('DELETE FROM native_observations WHERE operation_id=? AND kind=?');
    this.wake = wake;
    this.pending = !!this.next.get();
  }

  add(operationId, kind) {
    this.queue.run(operationId, kind, new Date().toISOString());
    // Let SQLite commit before the World reads this queue.
    if (!this.pending && this.wake) queueMicrotask(this.wake);
    this.pending = true;
  }

  async dispatch(world) {
    for (const { operation_id, kind, ts } of this.next.all()) {
      if (!world.server || !world.host) return;
      const row = world.nativeDevices.row(operation_id);
      const meta = metadata(row, kind);
      const senderKey = 'native-' + createHash('sha256').update(JSON.stringify([world.store.serverId, operation_id, kind])).digest('hex');
      const type = 'coo_mobile.native_receipt', source = world.id;
      // Restart between host persistence and local deletion must not emit twice.
      const prior = world.host.store.range({ source, senderKey, limit: 2 }).some(event => event.type === type
        && event.meta?.operation_id === operation_id && event.meta?.receipt_kind === kind);
      if (!prior) await world.host.pushEvent({
        source, type, senderKey, ts, origin: 'external', meta,
        text: `[CooDock ${meta.capability} ${meta.phase} ${meta.outcome}]`,
      }, { deliver: false });
      this.remove.run(operation_id, kind);
    }
    this.pending = !!this.next.get();
    if (this.pending && this.wake) queueMicrotask(this.wake);
  }
}
