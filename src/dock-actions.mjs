import { nativePaths } from './native-device.mjs';
import { MESSAGE_ID, STICKER_ID } from './world-chat.mjs';

const object = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const string = { type: 'string' };
const device_id = { ...string, minLength: 1, maxLength: 128 };
const operation_id = { ...string, minLength: 1, maxLength: 200 };
const text = { ...string, minLength: 1, maxLength: 32000 };
const in_reply_to = { ...string, minLength: 1, maxLength: 160 };
const limit = { type: 'integer', minimum: 1, maximum: 50 };
const sticker_id = { ...string, pattern: STICKER_ID.source };
const file = { ...string, minLength: 1, maxLength: 255 };
const replyTarget = ['device_id', 'in_reply_to'];

function variant(description, fields, required) {
  return { description, parameters: object(fields, required) };
}

// Only the outer tool goes into every model turn. The same declarations
// generate its enum, on-demand help, permitted argument keys and validation.
const actions = {
  reply: [
    variant('Private reply for reply_channel=mobile. Copy message_id into in_reply_to. queued_for_phone confirms enqueue only. Text supports [表情包:文件名].',
      { device_id, in_reply_to, text }, [...replyTarget, 'text']),
    variant('Reply to reply_channel=mobile with an existing log: or mem: blob on the same device. queued_for_phone confirms enqueue only.',
      { device_id, in_reply_to, handle: string, text: { ...string, maxLength: 32000 }, file_name: file }, [...replyTarget, 'handle']),
  ],
  screen: [variant('Read the last shared screen frame and its timestamp. No new capture.', { device_id })],
  camera: [variant('Read the last shared frame of an active camera session. No new capture.', { device_id })],
  capture: [variant('Request one new frame from an active phone session. wait_ms defaults to 15000. Zero skips waiting. wait_timeout leaves the operation pending. capture_expired means no claim in 30s. Reuse operation_id when retrying.',
    { device_id, source: { ...string, enum: ['screen', 'camera'] }, operation_id,
      wait_ms: { type: 'integer', minimum: 0, maximum: 15000 } }, ['device_id', 'source'])],
  camera_say: [variant('Send text to an active camera session.', { device_id, text }, ['device_id', 'text'])],
  camera_control: [variant('Read or update settings of an active camera session.',
    { device_id, quality: { ...string, enum: ['low', 'balanced', 'high'] },
      interval_sec: { type: 'integer', minimum: 2, maximum: 120 }, adaptive: { type: 'boolean' } })],
  room_read: [variant('Read the public room when listening is enabled. Use next_cursor as after.',
    { after: { type: 'integer', minimum: 0 }, limit })],
  room_post: [variant('Public room post under the enrolled identity. Supply text or a sticker. On uncertain delivery retry with the same client_id and content.',
    { text: { ...string, maxLength: 2000 }, sticker_id, sticker_file: file,
      reply_to: { ...string, pattern: MESSAGE_ID.source }, client_id: { ...string, pattern: '^[A-Za-z0-9_-]{1,128}$' } })],
  room_sticker_read: [variant('View a public sticker while listening is enabled.', { sticker_id }, ['sticker_id'])],
  room_sticker_save: [variant('Copy a public sticker to the local shared library.',
    { sticker_id, label: { ...string, minLength: 1, maxLength: 80 } }, ['sticker_id'])],
  stickers: [variant('List shared stickers for [表情包:文件名] in a reply.', { limit })],
  devices: [variant('Device declarations, capabilities, last poll and freshness.', {})],
  status: [variant('Mobile channel and delivery status.', { device_id })],
  device_request: [variant('Queue a phone operation. Examples of args by path: /native/tts {"text":"..."}, /native/audio {"action":"play_media","media_id":"..."}, /native/notification {"title":"...","text":"..."}, /native/capture {"source":"screen"}.',
    { device_id, operation_id, path: { ...string, enum: nativePaths }, args: { type: 'object' } }, ['device_id', 'path'])],
  device_result: [variant('Read the original state, phase, outcome and any later effect. Accepted, speaking and posted do not prove completion.',
    { operation_id }, ['operation_id'])],
  pet_interrupt: [variant('Request interruption of the current phone pet animation.', { device_id }, ['device_id'])],
};

const list = Object.keys(actions);
const helpText = new Map();
const helpSchema = object({ action: string });
const maxArgs = 65536;
export const toolSchemas = [{
  name: 'milkcoo_use', tags: ['flow'],
  description: 'Phone reply: device_id,in_reply_to,text|handle. camera reads the shared camera frame. screen reads the shared screen frame. capture requests a new frame.',
  parameters: object({
    action: { ...string, enum: ['help', ...list] },
    argsJson: { ...string, maxLength: maxArgs, description: 'JSON. help: {"action":"reply"}' },
  }, ['action']),
}];

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function invalid(value, rule) {
  if (rule.type === 'array') {
    if (!Array.isArray(value)) return 'expected array';
    if (value.length > rule.maxItems) return `max ${rule.maxItems} items`;
    if (rule.items && value.some(item => invalid(item, rule.items))) return `expected array of ${rule.items.type}`;
  } else if (rule.type === 'object') {
    if (!isObject(value)) return 'expected object';
  } else if (rule.type === 'integer' || rule.type === 'number') {
    if (!(rule.type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value))) return `expected ${rule.type}`;
    if (value < rule.minimum) return `min ${rule.minimum}`;
    if (value > rule.maximum) return `max ${rule.maximum}`;
  } else if (typeof value !== rule.type) return `expected ${rule.type}`;
  if (rule.type === 'string') {
    if (rule.enum && !rule.enum.includes(value)) return `expected ${rule.enum.join('/')}`;
    if (rule.pattern && !new RegExp(rule.pattern).test(value)) return 'invalid format';
    if (rule.minLength && [...value].length < rule.minLength) return 'too short';
    if (rule.maxLength && value.length > rule.maxLength && [...value].length > rule.maxLength) return 'too long';
  }
}

function validate(args, schema) {
  if (!isObject(args)) return 'argsJson must be a JSON object';
  const allowed = Object.keys(schema.properties).join(', ') || 'none';
  const missing = schema.required.filter(key => !Object.hasOwn(args, key));
  if (missing.length) return `missing required key: ${missing.join(', ')} (allowed: ${allowed})`;
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) return `unexpected key: ${key} (allowed: ${allowed})`;
    const reason = invalid(value, schema.properties[key]);
    if (reason) return `invalid key: ${key} (${reason})`;
  }
}

function parseArgs(raw) {
  try { return JSON.parse(raw); } catch {
    // Some clients leave line breaks inside quoted JSON text. Preserve literal
    // content, escapes and structural whitespace. Never repair missing fields.
    let escaped = false, quoted = false, repaired = '';
    for (const ch of raw) {
      if (escaped) escaped = false;
      else if (quoted && ch === '\\') escaped = true;
      else if (ch === '"') quoted = !quoted;
      else if (quoted && /[\n\r\t]/.test(ch)) { repaired += JSON.stringify(ch).slice(1, -1); continue; }
      repaired += ch;
    }
    return JSON.parse(repaired);
  }
}

function bad(error, detail) {
  return { response: { text: JSON.stringify({ ok: false, state: 'rejected', phase: 'blocked', outcome: 'rejected', error, detail }), failed: true } };
}

export function resolveDock(input) {
  if (!isObject(input) || typeof input.action !== 'string') return bad('INVALID_MILKCOO_INPUT', 'Expected { action, argsJson }.');
  const { action, argsJson, ...flat } = input;
  const help = action === 'help';
  const unknown = name => bad('UNKNOWN_MILKCOO_ACTION', `Unknown action "${name}" (allowed: ${list.join(', ')})`);
  if (!help && !Object.hasOwn(actions, action)) return unknown(action);
  let args;
  if (argsJson === undefined) {
    // Direct callers from older hosts may pass flat fields. The advertised
    // API 6 shape remains {action, argsJson} with an optional JSON argument.
    if (!Object.keys(flat).length && !help) {
      const { required } = actions[action][0].parameters;
      if (required.length || action === 'room_post') {
        const fields = required.length ? required : ['text'];
        return bad('INVALID_MILKCOO_INPUT', `Missing argsJson for ${action}. Include ${fields.join(', ')}. help/devices/status/screen/camera/stickers/room_read can omit argsJson.`);
      }
    }
    if (JSON.stringify(flat).length > maxArgs) return bad('INVALID_MILKCOO_INPUT', 'Flat arguments exceed the JSON size limit.');
    args = flat;
  } else {
    if (typeof argsJson !== 'string' || argsJson.length > maxArgs) return bad('INVALID_MILKCOO_INPUT', 'Expected a JSON object string up to 65536 characters.');
    if (Object.keys(flat).length) return bad('INVALID_MILKCOO_INPUT', 'Do not mix argsJson with top-level keys.');
    try { args = parseArgs(argsJson); }
    catch { return bad('INVALID_MILKCOO_ARGS_JSON', 'argsJson must be valid JSON.'); }
  }
  if (help) {
    const problem = validate(args, helpSchema);
    if (problem) return bad('INVALID_MILKCOO_INPUT', problem);
    if (args.action === undefined) return { response: JSON.stringify({ actions: list }) };
    if (!Object.hasOwn(actions, args.action)) return unknown(args.action);
    if (!helpText.has(args.action)) helpText.set(args.action, JSON.stringify({ action: args.action, variants: actions[args.action] }));
    return { response: helpText.get(args.action) };
  }
  const media = action === 'reply' && isObject(args) && Object.hasOwn(args, 'handle');
  const problem = validate(args, actions[action][media ? 1 : 0].parameters);
  if (problem) return bad(action.startsWith('room_') ? 'INVALID_WORLD_CHAT_INPUT' : 'INVALID_MILKCOO_ACTION_ARGS', problem);
  return { action, args, media };
}
