import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import definition from '../src/world.mjs';

async function setup(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'milkcoo-'));
  const world = definition.create({ dataDir, cfg: { publicPort: 0 } });
  const events = [];
  const host = {
    storeAsync: { range: async ({ senderKey }) => events.filter(e => e.senderKey === senderKey) },
    pushEvent: async event => { events.push(event); return { ...event, cursor: events.length }; },
  };
  t.after(async () => {
    await world.stop();
    rmSync(dataDir, { force: true, recursive: true });
  });
  await world.start(host);
  const panel = method => world.webUi().invoke('phone', method, []);
  const request = async (path, token, data, headers = {}) => {
    const res = await fetch('http://127.0.0.1:' + world.server.address().port + '/v1/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }), ...headers },
      body: data && JSON.stringify(data),
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return { status: res.status, ...await res.json() };
  };
  async function pair(device_id = randomUUID()) {
    const { code } = await panel('pair');
    assert.match(code, /^[0-9]{8}$/);
    const res = await request('pair', null, { code, device_id });
    return { ...res, code };
  }
  return { world, host, events, panel, request, pair };
}

test('disabled by default; one reply tool and a single external text event', () => {
  assert.equal(definition.defaults().enabled, false);
  assert.deepEqual(definition.describe.tools.map(t => t.name), ['milkcoo_reply']);
  assert.deepEqual(definition.describe.events.map(e => e.type), ['milkcoo.text']);
});

test('codes are single use, time and attempt limited, and never served on the public API', async t => {
  const { pair, request, world, panel } = await setup(t);
  const first = await pair();
  assert.equal(first.protocol, 'tina-mobile/1');
  assert.equal((await request('health')).status, 401);
  assert.equal((await request('health', first.token)).server_id, first.server_id);
  assert.equal((await request('pair', null, { code: first.code, device_id: randomUUID() })).status, 403);
  assert.equal((await request('pair', first.token)).status, 404);
  const next = await panel('pair');
  for (let i = 0; i < 5; i++)
    assert.equal((await request('pair', null, { code: 'invalid', device_id: randomUUID() })).status, 403);
  assert.equal((await request('pair', null, { ...next, device_id: randomUUID() })).status, 403);
  const stale = await panel('pair');
  world.ticket.until = Date.now() - 1;
  assert.equal((await request('pair', null, { ...stale, device_id: randomUUID() })).status, 403);
  assert.equal((await request('health', first.token, null, { origin: 'https://browser.invalid' })).status, 403);
});

test('a duplicate cannot duplicate a Core event, overwrite text or create duplicate replies', async t => {
  const { world, events, request, pair } = await setup(t);
  const { token, device_id } = await pair();
  const id = randomUUID();
  const input = { device_id, id, text: '奶coo 🌿' };
  const accepted = await request('messages', token, input);
  assert.equal(accepted.state, 'accepted');
  await world.pending;
  assert.equal((await request('messages', token, input)).server_seq, accepted.server_seq);
  assert.equal((await request('messages', token, { ...input, text: 'changed' })).status, 409);
  assert.equal(events.length, 1);
  assert.equal(events[0].origin, 'external');
  assert.deepEqual(events[0].meta, { message_id: id });
  const reply = text => world.tools()[0].handler({ in_reply_to: id, text }, { callId: 'one' });
  const first = await reply('收到');
  assert.equal(await reply('收到'), first);
  assert.equal((await reply('changed')).failed, true);
  const page = await request('feed?device_id=' + device_id + '&limit=1', token);
  assert.equal(page.has_more, true);
  assert.equal(page.items[0].kind, 'user_message');
  const last = await request('feed?device_id=' + device_id + '&after=' + page.next_cursor, token);
  assert.deepEqual(last.items.map(row => row.text), ['收到']);
  assert.equal(last.items[0].kind, 'assistant_message');
  assert.equal(last.has_more, false);
});

test('pair rotation and explicit revocation isolate old conversations', async t => {
  const { panel, world, request, pair } = await setup(t);
  const { token, device_id } = await pair();
  const id = randomUUID();
  assert.equal((await request('messages', token, { device_id, id, text: 'fixture' })).status, 200);
  await world.pending;
  assert.equal((await pair(device_id)).status, 409);
  assert.equal((await request('health', token)).status, 200);
  const next = await pair();
  assert.equal((await request('health', token)).status, 401);
  assert.equal((await request('feed?device_id=' + device_id, next.token)).status, 403);
  assert.deepEqual((await request('feed?device_id=' + next.device_id, next.token)).items, []);
  assert.equal((await world.tools()[0].handler({ in_reply_to: id, text: 'fixture' }, { callId: 'late' })).failed, true);
  await panel('revoke');
  assert.equal((await request('health', next.token)).status, 401);
});

test('invalid text, unsupported endpoints, large bodies and pagination errors are rejected', async t => {
  const { request, pair } = await setup(t);
  const { token, device_id } = await pair();
  for (const text of ['', '   ', 'x'.repeat(4001)]) {
    assert.equal((await request('messages', token, { device_id, id: randomUUID(), text })).status, 400);
  }
  assert.equal((await request('messages', token, { text: 'x'.repeat(40000) })).status, 413);
  assert.equal((await request('feed?device_id=' + device_id + '&limit=51', token)).status, 400);
  assert.equal((await request('other', token, {})).status, 404);
});

test('restart keeps public identity and recovers a persisted Core event without a second push', async t => {
  const { request, host, events, world, pair } = await setup(t);
  const { token, device_id, server_id } = await pair();
  const id = randomUUID();
  host.pushEvent = async event => { events.push(event); throw new Error('lost receipt'); };
  await request('messages', token, { device_id, id, text: 'resume' });
  await world.pending;
  assert.equal(world.store.next().id, id);
  await world.stop();
  await world.start(host);
  await world.pending;
  assert.equal(events.length, 1);
  assert.equal(world.store.next(), undefined);
  assert.equal((await request('health', token)).server_id, server_id);
});

test('download returns the exact signed APK', { skip: process.env.MILKCOO_SOURCE_ONLY === '1' }, async t => {
  const { panel } = await setup(t);
  const receipt = JSON.parse(readFileSync(new URL('../client/android.json', import.meta.url)));
  const file = Buffer.from((await panel('download')).$binary.base64, 'base64');
  assert.equal(file.length, receipt.bytes);
  assert.equal(createHash('sha256').update(file).digest('hex'), receipt.sha256);
});
