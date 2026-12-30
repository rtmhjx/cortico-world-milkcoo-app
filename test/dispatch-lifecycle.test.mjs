import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { Server as HttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { STARPOST_LAN } from '../src/starpost-lan.mjs';
import { TinaMobileWorld } from '../src/world.mjs';

const phone = { device_id: 'phone', capabilities: { protocol: 'tina-native/1',
  capture: { device_id: 'phone', screen: { active: true, state: 'available' } } } };
const capture = operation_id => ({ device_id: 'phone', operation_id, world_id: 'milkcoo-app',
  path: '/native/capture', args: { source: 'screen' } });

async function fixture(t, login) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dock-wake-'));
  const values = new Map([['TEST', 'synthetic-local-token']]);
  const world = new TinaMobileWorld({ dataDir, botDir: dataDir,
    cfg: { host: '127.0.0.1', port: 0, tokenSecret: 'TEST' },
    secret: key => values.get(key), storeSecret: (key, value) => values.set(key, value),
    hostServices: new Map(login ? [['ffa-hub.login', login]] : []) });
  const events = [];
  const host = {
    store: { range: () => [] },
    async pushEvent(event) {
      if (this.fail) throw new Error('offline host');
      return { cursor: events.push(event) };
    },
  };
  const drain = async () => {
    await Promise.resolve();
    while (world.pending) await world.pending;
  };
  t.after(async () => {
    await world.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await world.start(host);
  await drain();
  return { world, host, drain, events };
}

async function until(condition) {
  for (let n = 0; n < 300; n++) {
    if (condition()) return;
    await setTimeout(10);
  }
  assert.fail('offline fixture did not reach the expected state');
}

test('registration is idle until an authenticated deployment needs a listener', async t => {
  const listen = HttpsServer.prototype.listen;
  const opens = t.mock.method(HttpsServer.prototype, 'listen', function (...args) {
    return listen.call(this, 0, '127.0.0.1', args.at(-1));
  });
  let checks = 0;
  const expiresAt = Date.now() + 180_000;
  const { world } = await fixture(t, {
    async identity() { checks++; return { status: 'ready' }; },
    async signIn() { return { status: 'ready', session: { subject: 'fixture', audience: 'coodock',
      scope: 'login', accessToken: 'synthetic-local-only', expiresAt } }; },
  });
  const lan = world.starpostLan;
  const registry = globalThis[STARPOST_LAN];
  assert.equal(registry.get(lan.botDir), lan);
  assert.ok(!lan.server && !world.timer && !world.stickers && !world.bottle);
  assert.equal(checks, 0);
  assert.equal(opens.mock.callCount(), 0);
  const calls = [];
  world.dockChannel.fetcher = async (url, options) => {
    const action = url.split('/').at(-1);
    calls.push(action);
    if (action === 'connect') return Response.json({ leaseId: 'lease', botId: '10001', ownerSubject: 'fixture' });
    if (action === 'poll') return new Promise((_, reject) => {
      if (options.signal.aborted) reject(options.signal.reason);
      else options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    });
    return Response.json({ ok: true });
  };
  const deployment = { botId: '10001', installationId: 'local', expiresAt, routeEpoch: 1 };
  await lan.setStarpostDeployment(deployment);
  await until(() => world.dockChannel.state === 'online');
  assert.equal(opens.mock.callCount(), 1);
  assert.equal(checks, 1);
  const first = lan.server;
  assert.equal(first.address().address, '127.0.0.1');
  await lan.setStarpostDeployment(deployment);
  assert.equal(lan.server, first);
  await lan.clearStarpostDeployment();
  await until(() => !first.listening);
  assert.equal(registry.get(lan.botDir), lan);
  assert.equal(lan.grants.length, 0);
  assert.equal(calls.filter(action => action === 'disconnect').length, 1);
  await lan.setStarpostDeployment({ ...deployment, routeEpoch: 2 });
  await until(() => world.dockChannel.state === 'online');
  assert.equal(opens.mock.callCount(), 2);
  await world.dockChannel.logoutCloud();
  await until(() => !lan.server);
  assert.equal(world.dockChannel.state, 'login_required');
  await world.stop();
  assert.equal(registry.has(lan.botDir), false);
});

test('no idle dispatch, one retry for a failed message, then no recurring timer', async t => {
  const { world, host, drain, events } = await fixture(t);
  const scans = t.mock.method(world.store, 'pending');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  t.mock.timers.tick(3_600_000);
  assert.equal(scans.mock.callCount(), 0);
  const message = { device_id: 'phone', id: 'saved-1', created_at: new Date().toISOString(), text: 'test' };
  world.store.insert(message, 'user_message');
  host.fail = true;
  world.kick();
  await drain();
  assert.ok(world.timer);
  host.fail = false;
  t.mock.timers.tick(1999);
  assert.equal(scans.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await drain();
  assert.equal(events.length, 1);
  assert.ok(!world.timer);
  t.mock.timers.tick(60_000);
  assert.equal(scans.mock.callCount(), 2);
  t.mock.timers.reset();
});

test('unclaimed frames retain their deadline across restart and claims remove that wake-up', async t => {
  const { world, host, drain, events } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  world.nativeDevices.poll(phone);
  world.nativeDevices.enqueue(capture('expires'));
  assert.ok(world.timer);
  await world.stop();
  assert.ok(!world.timer);
  t.mock.timers.tick(10_000);
  await world.start(host);
  await drain();
  assert.ok(world.timer);
  t.mock.timers.tick(19_999);
  assert.equal(world.nativeDevices.row('expires').state, 'queued');
  t.mock.timers.tick(1);
  await drain();
  assert.equal(world.nativeDevices.row('expires').reason, 'capture_expired');
  assert.equal(events.filter(item => item.meta.operation_id === 'expires').length, 1);
  assert.ok(!world.timer);

  const channel = world.nativeDevices;
  channel.poll(phone);
  channel.enqueue(capture('claimed'));
  const writes = t.mock.method(channel.claim, 'run');
  for (let i = 0; i < 100; i++) assert.equal(channel.poll(phone).operations[0].state, 'claimed');
  assert.equal(writes.mock.callCount(), 1);
  assert.ok(!world.timer);
  t.mock.timers.tick(60_000);
  assert.equal(channel.row('claimed').state, 'claimed');
  t.mock.timers.reset();
});

test('a burst of admission receipts drains in batches with no timer or lost event', async t => {
  const { world, events, drain } = await fixture(t);
  for (let i = 0; i < 70; i++) world.nativeDevices.enqueue(capture('offline-' + i));
  await setImmediate();
  await drain();
  assert.equal(events.length, 70);
  assert.equal(new Set(events.map(event => event.meta.operation_id)).size, 70);
  assert.ok(!world.timer && !world.nativeDevices.events.pending);
});

test('a media conflict or failed feed or receipt write leaves no detached bytes', async t => {
  const { world } = await fixture(t);
  const { store, nativeDevices: channel } = world;
  const bytes = Buffer.from('test');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const attachment = { bytes, hash, mime: 'image/jpeg' };
  const input = { id: 'msg', device_id: 'phone', text: 'plain', created_at: new Date().toISOString() };
  store.insert(input, 'user_message');
  assert.throws(() => store.insert(input, 'user_message', attachment), /ID_PAYLOAD_CONFLICT/);
  assert.equal(store.getMedia(input.id), null);
  store.db.exec("CREATE TRIGGER broken_feed BEFORE INSERT ON feed BEGIN SELECT RAISE(ABORT,'feed stopped'); END;");
  assert.throws(() => store.insert({ ...input, id: 'new' }, 'user_message', attachment), /feed stopped/);
  assert.equal(store.getMedia('new'), null);
  assert.equal(store.get('new'), null);

  channel.poll(phone);
  channel.enqueue(capture('frame'));
  channel.poll(phone);
  const receipt = { operation_id: 'frame', device_id: 'phone',
    result: { state: 'succeeded', media_id: hash, captured_at: input.created_at },
    media: { mime: 'image/jpeg', data: bytes.toString('base64') } };
  store.db.exec("CREATE TRIGGER broken_receipt BEFORE INSERT ON native_observations BEGIN SELECT RAISE(ABORT,'receipt stopped'); END;");
  assert.throws(() => channel.complete(receipt), /receipt stopped/);
  assert.equal(channel.media('phone', hash), null);
  assert.equal(channel.row('frame').state, 'claimed');
  store.db.exec('DROP TRIGGER broken_receipt');
  assert.equal(channel.complete(receipt).state, 'succeeded');
  assert.deepEqual(Buffer.from(channel.media('phone', hash).data), bytes);
});

test('panel and phone use the same model control behind separate authentication', async t => {
  const { world } = await fixture(t);
  const origin = 'http://127.0.0.1:' + world.address().port;
  const phoneAuth = { authorization: 'Bearer synthetic-local-token' };
  const panelAuth = { 'x-coo-panel': world.panelNonce };
  let writes = 0;
  world.modelControl = {
    async brief() { return { provider: 'fixture' }; },
    async state(provider) { return { provider }; },
    async apply({ provider }) { writes++; return { provider }; },
  };
  const get = (path, headers) => fetch(origin + path, { headers });
  const save = (path, headers) => fetch(origin + path, { method: 'POST', headers, body: '{"provider":"fixture"}' });
  for (const [panel, mobile] of [['/_coo/model-status', '/v1/model/status'],
    ['/_coo/model-control?provider=a', '/v1/model?provider=a'], ['/_coo/desktop-screen', '/v1/desktop-screen']]) {
    assert.equal((await get(mobile, panelAuth)).status, 401);
    assert.equal((await get(panel, phoneAuth)).status, 403);
    const a = await get(panel, panelAuth);
    const b = await get(mobile, phoneAuth);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.deepEqual(await a.json(), await b.json());
  }
  assert.equal((await save('/_coo/model-control', panelAuth)).status, 403);
  assert.equal((await save('/v1/model', panelAuth)).status, 401);
  assert.equal(writes, 0);
  assert.equal((await save('/_coo/model-control', { ...panelAuth, origin })).status, 200);
  assert.equal((await save('/v1/model', phoneAuth)).status, 200);
  assert.equal(writes, 2);
});

test('concurrent observers share one operation and do no polling while waiting', async t => {
  const { world } = await fixture(t);
  const channel = world.nativeDevices;
  channel.poll(phone);
  const use = (operation_id, signal) => world.tools()[0].handler({ action: 'capture',
    argsJson: JSON.stringify({ operation_id, device_id: 'phone', source: 'screen', wait_ms: 15_000 }) }, { signal });
  const cancel = new AbortController();
  const first = use('observe', cancel.signal);
  const second = use('observe');
  assert.equal(channel.waiting.get('observe').size, 2);
  const read = t.mock.method(channel, 'row');
  await setTimeout(380);
  assert.equal(read.mock.callCount(), 0);
  cancel.abort();
  assert.equal(JSON.parse((await first).text).reason, 'wait_cancelled');
  assert.equal(channel.waiting.get('observe').size, 1);
  assert.equal(channel.poll(phone).operations.length, 1);
  channel.complete({ operation_id: 'observe', device_id: 'phone', result: { state: 'needs_permission' } });
  assert.equal(JSON.parse((await second).text).outcome, 'needs_permission');
  assert.equal(channel.waiting.size, 0);
  const stopping = use('stopping');
  await world.stop();
  assert.equal(JSON.parse((await stopping).text).reason, 'wait_cancelled');
  assert.equal(channel.waiting.size, 0);
});

test('native writes return the durable wire snapshot without rereading it', async t => {
  const { world } = await fixture(t);
  const channel = world.nativeDevices;
  const reads = t.mock.method(channel.findOperation, 'get');
  const verify = (operation, expected) => {
    assert.equal(reads.mock.callCount(), expected);
    assert.equal(JSON.stringify(operation), JSON.stringify(channel.row(operation.operation_id)));
    reads.mock.resetCalls();
  };
  const target = { device_id: 'phone', operation_id: 'snapshot' };
  const args = { text: 'initial' };
  const saved = channel.enqueue({ ...target, world_id: world.id, path: '/native/tts', args });
  args.text = 'another caller';
  verify(saved, 1);
  verify(channel.poll(phone).operations[0], 0);
  verify(channel.poll(phone).operations[0], 0);
  const result = { state: 'queued', ok: true, utterance_id: 'u', device_detail: { count: 1 } };
  const accepted = channel.complete({ ...target, result });
  result.device_detail.count++;
  verify(accepted, 1);
  const effect = { utterance_id: 'u', state: 'succeeded' };
  const completed = channel.recordEffect({ ...target, effect });
  effect.state = 'stopped';
  verify(completed, 1);
  assert.equal(accepted.outcome, 'pending');
  assert.equal(completed.outcome, 'succeeded');
  assert.equal(saved.state, 'queued');
});

test('an ignored native write cannot advance a receipt or partially claim a batch', async t => {
  const { world, events, drain } = await fixture(t);
  const channel = world.nativeDevices;
  const target = { device_id: 'phone', operation_id: 'first' };
  const task = { ...target, world_id: world.id, path: '/native/tts', args: { text: 'test' } };
  const ignore = (condition, run, reason) => {
    channel.db.exec(`CREATE TEMP TRIGGER ignore_write BEFORE ${condition} BEGIN SELECT RAISE(IGNORE); END`);
    try { assert.throws(run, reason); }
    finally { channel.db.exec('DROP TRIGGER ignore_write'); }
  };
  ignore('INSERT ON native_operations', () => channel.enqueue(task), /NATIVE_OPERATION_CONFLICT/);
  assert.equal(channel.row('first'), null);
  channel.enqueue(task);
  channel.enqueue({ ...task, operation_id: 'second' });
  ignore("UPDATE ON native_operations WHEN NEW.operation_id='second'", () => channel.poll(phone), /NATIVE_NOT_CLAIMED/);
  assert.equal(channel.row('first').state, 'queued');
  assert.equal(channel.row('second').state, 'queued');
  assert.equal(channel.poll(phone).operations.length, 2);
  const complete = () => channel.complete({ ...target, result: { state: 'queued', ok: true, utterance_id: 'u' } });
  ignore('UPDATE ON native_operations', complete, /NATIVE_RESULT_CONFLICT/);
  assert.equal(channel.row('first').state, 'claimed');
  assert.equal(complete().phase, 'accepted');
  const effect = () => channel.recordEffect({ ...target, effect: { state: 'succeeded', utterance_id: 'u' } });
  ignore('INSERT ON native_effects', effect, /NATIVE_EFFECT_CONFLICT/);
  assert.equal(channel.row('first').phase, 'accepted');
  assert.equal(effect().phase, 'completed');
  await drain();
  assert.deepEqual(events.filter(e => e.meta?.operation_id === 'first').map(e => e.meta.receipt_kind), ['result', 'effect']);
});

// Fail exactly where an admission or an archival receipt would be appended.
function rejectState(store) {
  store.db.exec(`CREATE TRIGGER fail_state BEFORE INSERT ON feed
    WHEN NEW.kind = 'message_state' BEGIN SELECT RAISE(ABORT, 'no receipt'); END;`);
}

test('buffered admission and its receipt commit together, including a retry of the same touch', async t => {
  const { world, events } = await fixture(t);
  const { store } = world;
  const touch = { id: 'one-touch', device_id: 'phone', kind: 'pet', created_at: new Date().toISOString() };
  rejectState(store);
  assert.throws(() => world.recordPetTouch(touch), /no receipt/);
  assert.equal(store.get(touch.id), null);
  assert.equal(store.feed('phone', 0, 10).items.length, 0);
  assert.equal(world.petTouchBuffers.size, 0);
  store.db.exec('DROP TRIGGER fail_state');
  const first = world.recordPetTouch(touch);
  const retry = world.recordPetTouch(touch);
  assert.equal(first.inserted, true);
  assert.equal(retry.inserted, false);
  assert.deepEqual(first.acknowledgement, retry.acknowledgement);
  const rows = store.feed('phone', 0, 10).items;
  assert.equal(first.acknowledgement.server_seq, rows[0].seq);
  assert.deepEqual(rows.map(row => [row.kind, row.state]), [['pet_touch', 'accepted'], ['message_state', 'delivered']]);
  assert.equal(rows[1].in_reply_to, touch.id);
  await world.flushPetTouches('phone');
  assert.deepEqual(events.map(event => event.meta.count), [1]);
});

test('archive-only delivery retries a failed receipt without re-pushing the host event', async t => {
  const { world, host, events, drain } = await fixture(t);
  const { store } = world;
  const message = { id: 'hidden-1', device_id: 'phone', text: 'archived', created_at: new Date().toISOString() };
  host.store.range = ({ source, senderKey }) => events.filter(event => event.source === source && event.senderKey === senderKey);
  host.pushEvent = async event => {
    const saved = { ...event, cursor: 41, contextDelivery: 'archive-only' };
    events.push(saved);
    return saved;
  };
  store.insert(message, 'user_message');
  rejectState(store);
  world.kick();
  await drain();
  assert.equal(events.length, 1);
  assert.equal(store.get(message.id).host_cursor, null);
  assert.equal(store.pending().length, 1);
  assert.ok(world.timer);
  store.db.exec('DROP TRIGGER fail_state');
  world.kick();
  await drain();
  assert.equal(events.length, 1);
  assert.equal(store.pending().length, 0);
  assert.equal(store.get(message.id).host_cursor, 41);
  assert.deepEqual(store.feed('phone', 0, 10).items.map(row => row.state), ['accepted', 'discarded']);
  assert.ok(!world.timer);
});

async function inbox(t) {
  const f = await fixture(t);
  for (const id of ['ordinary-a', 'ordinary-b']) {
    f.world.store.insert({ id, device_id: 'phone', text: 'body ' + id,
      created_at: '2026-10-28T00:00:00Z' }, 'user_message');
  }
  f.world.kick();
  await f.drain();
  assert.equal(f.events.length, 2);
  return f;
}

function failSecondReceipt(store) {
  store.db.exec(`CREATE TEMP TRIGGER block_second BEFORE INSERT ON feed
    WHEN NEW.kind='message_state' AND NEW.in_reply_to='ordinary-b'
    BEGIN SELECT RAISE(ABORT,'feed offline'); END`);
}

function phoneReceiptStates(world) {
  return world.store.feed('phone', 0, 20).items.filter(r => r.kind === 'message_state')
    .map(row => [row.in_reply_to, row.state]);
}

test('delivery batch uses one transaction and retries only its receipts on the existing timer', async t => {
  const { world, events, drain } = await inbox(t);
  const commits = t.mock.method(world.store, 'transaction');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  failSecondReceipt(world.store);
  assert.throws(() => world.onEventsSettled(events, 'delivered'), /feed offline/);
  assert.deepEqual(phoneReceiptStates(world), []);
  assert.equal(commits.mock.callCount(), 1);
  assert.equal(world.store.pending().length, 0);
  assert.ok(world.timer);
  world.store.db.exec('DROP TRIGGER block_second');
  t.mock.timers.tick(1999);
  assert.deepEqual(phoneReceiptStates(world), []);
  t.mock.timers.tick(1);
  await drain();
  assert.deepEqual(phoneReceiptStates(world), [['ordinary-a', 'delivered'], ['ordinary-b', 'delivered']]);
  assert.equal(commits.mock.callCount(), 2);
  assert.equal(events.length, 2);
  assert.ok(!world.timer);
  assert.equal(world.store.db.prepare('SELECT count(*) AS n FROM meta').get().n, 1);
  t.mock.timers.reset();
});

test('failed receipt batch survives a reboot without duplicating events or inferring delivery', async t => {
  const { world, host, events, drain } = await inbox(t);
  failSecondReceipt(world.store);
  assert.throws(() => world.onEventsSettled(events, 'discarded'), /feed offline/);
  assert.throws(() => world.onEventsSettled(events, 'delivered'), /feed offline/);
  const journal = world.store.db.prepare("SELECT value FROM meta WHERE key<>'server_id'").all();
  assert.equal(journal.length, 1);
  assert.equal(JSON.stringify(journal).includes('body '), false);
  await world.stop();
  await world.start(host);
  await drain();
  assert.equal(events.length, 2);
  const expected = [['ordinary-a', 'discarded'], ['ordinary-b', 'discarded']];
  assert.deepEqual(phoneReceiptStates(world), expected);
  assert.equal(world.store.db.prepare('SELECT count(*) AS n FROM meta').get().n, 1);
  world.onEventsSettled(events, 'delivered');
  assert.deepEqual(phoneReceiptStates(world), expected);
  assert.ok(!world.timer);
});

test('normal delivery commits all receipts once without a retry record', async t => {
  const { world, events } = await inbox(t);
  const commits = t.mock.method(world.store, 'transaction');
  world.onEventsSettled(events, 'delivered');
  assert.equal(commits.mock.callCount(), 1);
  assert.deepEqual(phoneReceiptStates(world), [['ordinary-a', 'delivered'], ['ordinary-b', 'delivered']]);
  assert.equal(world.store.db.prepare('SELECT count(*) AS n FROM meta').get().n, 1);
  assert.ok(!world.timer);
});

test('one delayed phone receipt does not delay another device or redeliver a message', async t => {
  const { world, events, drain } = await inbox(t);
  const store = world.store;
  failSecondReceipt(store);
  assert.throws(() => world.onEventsSettled(events, 'delivered'), /feed offline/);
  store.insert({ id: 'other-device', device_id: 'tablet', text: 'next request',
    created_at: '2026-10-28T00:00:01Z' }, 'user_message');
  world.kick();
  await drain();
  assert.equal(events.length, 3);
  world.onEventsSettled(events.slice(2), 'delivered');
  assert.equal(store.get('other-device').delivery_state, 'delivered');
  assert.deepEqual(phoneReceiptStates(world), []);
  store.db.exec('DROP TRIGGER block_second');
  world.kick();
  await drain();
  assert.equal(events.length, 3);
  assert.equal(phoneReceiptStates(world).length, 2);
  assert.ok(!world.timer);
});

test('an ignored feed insertion retries the original outcomes, even if the retry log was unwritable', async t => {
  const { world, events, drain } = await inbox(t);
  const store = world.store;
  store.db.exec(`CREATE TEMP TRIGGER no_state BEFORE INSERT ON feed WHEN NEW.kind='message_state'
      BEGIN SELECT RAISE(IGNORE); END;
    CREATE TEMP TRIGGER no_backup BEFORE INSERT ON meta BEGIN SELECT RAISE(ABORT,'storage offline'); END`);
  assert.throws(() => world.onEventsSettled(events, 'delivered'), /storage offline/);
  assert.equal(store.get('ordinary-a').delivery_state, 'accepted');
  assert.deepEqual(phoneReceiptStates(world), []);
  store.db.exec('DROP TRIGGER no_state; DROP TRIGGER no_backup');
  world.kick();
  await drain();
  assert.equal(events.length, 2);
  assert.deepEqual(phoneReceiptStates(world), [['ordinary-a', 'delivered'], ['ordinary-b', 'delivered']]);
  assert.ok(!world.timer);
});

test('one phone failing to save a cursor or receipt cannot change another phone’s delivery mode', async t => {
  const { world, host, events, drain } = await fixture(t);
  const { store } = world;
  let hidden = true;
  host.store.range = ({ source, senderKey }) => events.filter(e => e.source === source && e.senderKey === senderKey);
  host.pushEvent = async input => {
    const event = { ...input, cursor: events.length + 1, contextDelivery: hidden ? 'archive-only' : 'deliver' };
    events.push(event);
    return event;
  };
  const insert = id => store.insert({ id, device_id: 'phone-' + id, text: id,
    created_at: '2026-10-28T00:00:00Z' }, 'user_message');
  const run = async () => { world.kick(); await drain(); };
  store.db.exec(`CREATE TEMP TRIGGER lost_receipt BEFORE INSERT ON feed
    WHEN NEW.kind='message_state' AND NEW.in_reply_to='a' BEGIN SELECT RAISE(ABORT,'busy'); END;
    CREATE TEMP TRIGGER lost_cursor BEFORE UPDATE OF host_cursor ON records
    WHEN NEW.id='c' BEGIN SELECT RAISE(ABORT,'busy'); END`);
  insert('a');
  insert('b');
  await run();
  assert.equal(store.get('a').host_cursor, null);
  assert.equal(store.get('b').delivery_state, 'discarded');
  assert.ok(world.timer);
  hidden = false;
  insert('c');
  insert('d');
  await run();
  assert.deepEqual(events.map(e => [e.senderKey, e.contextDelivery]), [
    ['a', 'archive-only'], ['b', 'archive-only'], ['c', 'deliver'], ['d', 'deliver'],
  ]);
  assert.equal(store.get('c').host_cursor, null);
  assert.equal(store.get('d').host_cursor, 4);
  assert.ok(world.timer);
  store.db.exec('DROP TRIGGER lost_receipt; DROP TRIGGER lost_cursor');
  await run();
  assert.equal(events.length, 4);
  assert.equal(store.get('a').host_cursor, 1);
  assert.equal(store.get('a').delivery_state, 'discarded');
  assert.equal(store.get('c').host_cursor, 3);
  assert.ok(!world.timer);
  assert.equal(store.pending().length, 0);
});
