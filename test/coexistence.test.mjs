import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MobileStore } from '../src/store.mjs';
import newDefinition, { TinaMobileWorld as NewWorld } from '../src/world.mjs';

// cortico-world-coo-mobile@0.3.32 has the same MobileStore implementation.
// Recreate its data layout and host event without another checkout or listener.
const legacyTools = new Set([
  'coo_mobile_reply', 'coo_mobile_send_media', 'coo_mobile_status', 'coo_mobile_read_screen',
  'coo_mobile_read_camera', 'coo_mobile_camera_control', 'coo_mobile_camera_say', 'coo_desktop_read_screen',
]);

test('current World keeps data, tools and events distinct from a legacy SQLite deployment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'milkcoo-coexistence-'));
  const events = [];
  const host = {
    store: {
      latestCursor: () => events.at(-1)?.cursor ?? 0,
      range: q => events.filter(e => (q.source === undefined || e.source === q.source)
        && (q.senderKey === undefined || e.senderKey === q.senderKey)
        && (q.fromCursor === undefined || e.cursor >= q.fromCursor)
        && (q.toCursor === undefined || e.cursor <= q.toCursor)),
    },
    async pushEvent(event) { const saved = { ...event, cursor: events.length + 1 }; events.push(saved); return saved; },
  };
  const context = id => ({ id, cfg: { host: '127.0.0.1', port: 0, tokenSecret: 'FIXTURE' },
    dataDir: dir, botDir: dir, secret: () => 'fixture-token' });
  const old = new MobileStore(join(dir, 'mobile.sqlite'));
  const current = new NewWorld(context('milkcoo-app'));
  try {
    assert.equal(newDefinition.id, current.id);
    assert.equal(current.id, 'milkcoo-app');
    assert.equal(newDefinition.defaults().port, 7801);
    assert.notEqual(newDefinition.defaults().tokenSecret, 'COO_MOBILE_TOKEN');
    assert.ok(current.tools().length > 0);
    assert.ok(current.tools().every(tool => !legacyTools.has(tool.name)));

    const message = { id: 'same-message-id', device_id: 'fixture-phone', text: 'legacy', created_at: '2026-10-31T00:00:00Z' };
    assert.ok(old.insert(message, 'user_message').inserted);
    const event = await host.pushEvent({ source: 'coo_mobile', type: 'coo_mobile.message', origin: 'external',
      senderKey: message.id, text: message.text, ts: message.created_at,
      meta: { device_id: message.device_id, message_id: message.id } });
    old.setHostCursor(message.id, event.cursor);
    await current.start(host);
    assert.ok(existsSync(join(dir, 'mobile.sqlite')));
    assert.ok(existsSync(join(dir, 'milkcoo_app', 'mobile.sqlite')));
    assert.notEqual(old.serverId, current.store.serverId);

    const res = await fetch(`http://127.0.0.1:${current.address().port}/v1/messages`, { method: 'POST',
      headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json' },
      body: JSON.stringify({ ...message, text: 'current' }) });
    assert.equal(res.status, 201);
    while (current.pending) await current.pending;
    assert.equal(current.store.get(message.id).text, 'current');
    assert.equal(old.get(message.id).text, 'legacy');
    assert.deepEqual(events.map(e => e.source), ['coo_mobile', 'milkcoo-app']);
    assert.ok(events.every(e => e.type === 'coo_mobile.message'));
    const response = await fetch(`http://127.0.0.1:${current.address().port}/v1/coo-events`, { headers: { authorization:'Bearer fixture-token' } });
    const feed = await response.json();
    assert.deepEqual(feed.events.map(e => e.source), ['coo_mobile', 'milkcoo_app']);
  } finally {
    await current.stop(); old.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
