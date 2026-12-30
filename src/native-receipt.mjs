// A transport acknowledgement and a playback callback are different facts.
// Preserve the phone's first state verbatim, even when a later effect arrives.
export const resultStates = new Set([
  'succeeded', 'needs_permission', 'unavailable', 'unknown', 'queued', 'posted', 'requested',
  'rejected', 'speaking', 'ready', 'initializing', 'playback_error', 'not_started',
]);

export function playbackKey({ path, args }) {
  if (path === '/native/tts' || (path === '/native/audio' && args.action === 'tts')) return 'utterance_id';
  if (path === '/native/audio' && args.action === 'play_media') return 'playback_id';
  return null;
}

export function isFrame({ path, args }) {
  return path === '/native/capture' && ['screen', 'camera'].includes(args.source ?? 'screen');
}

export function receiptStatus(row) {
  const { state, result, effect } = row;
  if (effect) {
    return effect.state === 'succeeded'
      ? { phase: 'completed', outcome: 'succeeded' }
      : { phase: 'failed', outcome: 'failed' };
  }
  if (['needs_permission', 'rejected', 'unavailable'].includes(state)) return { phase: 'blocked', outcome: state };
  if (state === 'unknown') return { phase: 'unknown', outcome: 'unknown' };
  if (result?.ok === false || state === 'playback_error' || state === 'not_started') {
    return { phase: 'failed', outcome: 'failed' };
  }
  if (!result && ['queued', 'claimed'].includes(state)) return { phase: state, outcome: 'pending' };
  if (['queued', 'posted', 'requested', 'ready'].includes(state)) return { phase: 'accepted', outcome: 'pending' };
  if (state === 'speaking' || state === 'initializing') return { phase: 'running', outcome: 'pending' };
  // Older audio clients may return succeeded for deduplication alone. No
  // callback means no evidence that playback finished or a person heard it.
  if (state === 'succeeded' && row.path === '/native/audio' && ['stop', 'vibrate'].includes(row.args.action)) {
    return { phase: 'accepted', outcome: 'pending' };
  }
  if (state === 'succeeded' && result?.ok === true && !result.deduplicated && !playbackKey(row)
      && (!isFrame(row) || (result.media_id && result.captured_at))) {
    return { phase: 'completed', outcome: 'succeeded' };
  }
  return { phase: 'unknown', outcome: 'unknown' };
}

export function queuedReply(record) {
  return { id: record.id, server_seq: record.server_seq, state: 'queued_for_phone',
    phase: 'queued', outcome: 'pending', phone_read: 'unknown' };
}

export function blocked(state, reason, fields = {}) {
  return { text: JSON.stringify({ ok: false, state, phase: 'blocked', outcome: state, reason, ...fields }), failed: true };
}
