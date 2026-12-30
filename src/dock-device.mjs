import { createHash } from 'node:crypto';
import { MobileError } from './store.mjs';
import { blocked, isFrame } from './native-receipt.mjs';

function frameReply(info, source, bytes) {
  const label = source === 'screen' ? '手机屏幕截图' : '手机摄像头画面';
  return { text: JSON.stringify({ ...info, media_source: source, label: `${label}，采集时间 ${info.captured_at}` }),
    blobs: [{ bytes, mime: 'image/jpeg', name: `phone-${source}.jpg`, fallbackText: label }] };
}

export async function sharedFrame(world, source, device_id, frame) {
  const fields = { device_id, frame_origin: 'shared', media_source: source };
  if (!frame) return blocked('unavailable', 'no_shared_frame', fields);
  if (!await world.canAcceptImage()) return blocked('unavailable', 'image_input_disabled', fields);
  return frameReply({ ...fields, state: 'succeeded', phase: 'completed', outcome: 'succeeded',
    captured_at: frame.captured_at }, source, frame.bytes);
}

async function toolReceipt(world, row) {
  // Do not reflect audio, text or binary request parameters back into the
  // context on every status check. The complete request remains in SQLite.
  const { args, ...receipt } = row;
  if (['blocked', 'unknown', 'failed'].includes(row.phase)) return { text: JSON.stringify(receipt), failed: true };
  if (!isFrame(row) || row.outcome !== 'succeeded') return JSON.stringify(receipt);
  const media = world.nativeDevices.media(row.device_id, row.result.media_id);
  if (!media) return { text: JSON.stringify({ ...receipt, frame_available: false }), failed: true };
  if (!await world.canAcceptImage()) return { text: JSON.stringify({ ...receipt, model_accepts_image: false }), failed: true };
  return frameReply({ ...receipt, frame_origin: 'capture', captured_at: row.result.captured_at },
    args.source ?? 'screen', Buffer.from(media.data));
}

export async function nativeTool(world, action, input, call) {
  const channel = world.nativeDevices;
  if (action === 'devices') return JSON.stringify({ devices: channel.devices() });
  if (action === 'device_result') {
    const row = channel.row(input.operation_id);
    return row ? toolReceipt(world, row) : blocked('unavailable', 'operation_not_found', { operation_id: input.operation_id });
  }
  if (call.signal?.aborted) throw new MobileError('CALL_CANCELLED');
  if (!input.operation_id && !call.callId) throw new MobileError('STABLE_CALL_ID_REQUIRED');
  const operation_id = input.operation_id ?? 'native-' + createHash('sha256')
    .update(JSON.stringify([call.role, call.callId])).digest('hex');
  const capture = action === 'capture';
  const request = capture ? { device_id: input.device_id, path: '/native/capture', args: { source: input.source } } : input;
  let row = channel.enqueue({ ...request, world_id: world.id, operation_id });
  // A caller's elapsed wait is independent of the durable claim deadline.
  // No wait, timed-out wait and an expired operation are three different facts.
  const wait = capture ? input.wait_ms ?? 15000 : 0;
  if (wait > 0 && row.outcome === 'pending' && !row.result) {
    await channel.waitForReceipt(operation_id, wait, call.signal);
    if (call.signal?.aborted || !world.host || !world.server || world.nativeDevices !== channel) {
      // Correlate a later receipt even if the old channel is already closed.
      // Read from the immutable request snapshot, never the replacement World.
      const { device_id, world_id, path } = row;
      return { text: JSON.stringify({ operation_id, device_id, world_id, path,
        state: 'unknown', phase: 'unknown', outcome: 'unknown', reason: 'wait_cancelled' }), failed: true };
    }
    row = channel.row(operation_id);
    if (row.outcome === 'pending' && !row.result) row.reason = 'wait_timeout';
  }
  return toolReceipt(world, row);
}
