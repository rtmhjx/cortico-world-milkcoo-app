// The integrated API 6 World and the selected Cortico checkout run in
// a temporary deployment. Only the responses provider is scripted.
import { test, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { type ResponseClient, unknownMeters } from 'cortico/core/generation.ts';
import { createResponse } from 'cortico/protocol/open-responses/index.ts';
import { Core } from 'cortico/core/core.ts';
import { CORE_DEFAULTS, type LoadedConfig } from 'cortico/core/config.ts';
import type { Persona } from 'cortico/core/types.ts';
import { TinaMobileWorld } from '../src/world.mjs';
import { dockTool } from './dock-tool-fixture.mjs';

function mobileHost(directory: string, llm: ResponseClient) {
  const loaded: LoadedConfig = {
    rootDir: directory, memoryDir: join(directory, 'memory'), dataDir: join(directory, 'core'),
    secret: () => '', config: { ...structuredClone(CORE_DEFAULTS), activeProvider: 'fixture',
      providers: { fixture: { kind: 'openai-responses-compat', baseUrl: 'https://model.example.test',
        spec: { model: 'fixture', thinking: true, reasoningEffort: 'low', temperature: 1 } } } },
  };
  const world = new TinaMobileWorld({
    cfg: { host: '127.0.0.1', port: 0, tokenSecret: 'FIXTURE' },
    dataDir: join(directory, 'world'), botDir: directory, secret: () => 'fixture',
  });
  const persona: Persona = {
    memoryDir: loaded.memoryDir,
    blobs: { put: () => { throw new Error('Unexpected persona media write'); }, get: () => null, list: () => [] },
    attach() {},
    async systemSegments() { return []; },
    declareSessions: () => [{ id: 'main', label: 'Offline fixture', persistent: true, receivesEvents: true,
      rounds: () => ({ soft: 2, hard: 4 }), tools: () => world.tools() }],
  };
  return { core: new Core(loaded, { persona, worlds: [world], llm }), world };
}

test('Cortico API 6 accepts phone blobs and returns their bytes through the CooDock tool', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coo-real-core-'));
  const llm = { respond: vi.fn(async () => { throw new Error('Unexpected model wake'); }) };
  const { core, world } = mobileHost(directory, llm);
  try {
    await core.start();
    core.bus.setPaused(true);
    const endpoint = `http://127.0.0.1:${world.address().port}`;
    const headers = { authorization: 'Bearer fixture', 'content-type': 'application/json' };
    const device_id = 'fixture-phone';
    const send = dockTool(world, 'reply').handler;
    for (const [id, mime, file_name] of [
      ['photo-real-core', 'image/png', 'fixture.png'],
      ['file-real-core', 'application/pdf', 'sample.pdf'],
    ]) {
      const data = Buffer.from('synthetic content for ' + file_name);
      const sha256 = createHash('sha256').update(data).digest('hex');
      const result = await fetch(endpoint + '/v1/media', { method: 'POST', headers,
        body: JSON.stringify({ id, device_id, created_at: '2026-10-28T00:00:00Z', text: file_name,
          mime, file_name, sha256, data: data.toString('base64') }) });
      expect(result.status).toBe(201);
      while (world.pending) await world.pending;
      const events = core.store.range({ source: 'milkcoo-app', senderKey: id });
      expect(events).toHaveLength(1);
      expect(events[0].meta).toMatchObject({ source_kind: 'mobile', reply_channel: 'mobile', device_evidence: 'channel_only' });
      const handle = events[0].blobs?.[0]?.handle;
      expect(handle).toMatch(/^log:/);
      expect(Buffer.from(core.resolveBlob(handle!)!.bytes)).toEqual(data);

      const receipt = JSON.parse(await send({ device_id, in_reply_to: id, handle, text: 'Return fixture' },
        { role: 'fixture', callId: 'reply-' + id }));
      expect(receipt).toMatchObject({ state: 'queued_for_phone', phase: 'queued', outcome: 'pending', phone_read: 'unknown' });
      const query = new URLSearchParams({ id: receipt.id, device_id });
      const reply = await fetch(endpoint + '/v1/media?' + query, { headers });
      expect(reply.status).toBe(200);
      const payload = await reply.json();
      expect(Buffer.from(payload.data, 'base64')).toEqual(data);
      expect(payload.mime).toBe(mime);
      expect(payload.sha256).toBe(sha256);
    }
    const post = async (suffix: string, fields: object) => {
      const res = await fetch(endpoint + '/v1/native/' + suffix, { method: 'POST', headers, body: JSON.stringify(fields) });
      expect(res.status).toBe(200);
      return await res.json();
    };
    const target = { device_id, operation_id: 'native-speech' };
    const enqueue = dockTool(world, 'device_request').handler;
    expect(JSON.parse(await enqueue({ ...target, path: '/native/tts', args: { text: 'excluded speech' } })))
      .toMatchObject({ phase: 'queued', outcome: 'pending' });
    const poll = await post('poll', { device_id });
    expect(poll.native_effects).toBe(true);
    expect(poll.operations[0]).toMatchObject({ ...target, phase: 'claimed', outcome: 'pending' });
    const receipt = { ...target, result: { state: 'queued', ok: true, utterance_id: 'u-1' } };
    expect(await post('result', receipt)).toMatchObject({ state: 'queued', phase: 'accepted', outcome: 'pending' });
    const finished = { ...target, effect: { state: 'succeeded', utterance_id: 'u-1' } };
    expect(await post('effect', finished)).toMatchObject({ state: 'queued', phase: 'completed', outcome: 'succeeded' });
    await post('result', receipt);
    await post('effect', finished);
    while (world.pending) await world.pending;
    const observed = core.store.range({ source: 'milkcoo-app' }).filter(item => item.type === 'coo_mobile.native_receipt');
    expect(observed.map(item => item.contextDelivery)).toEqual(['archive-only', 'archive-only']);
    expect(observed.map(item => item.meta?.receipt_kind)).toEqual(['result', 'effect']);
    expect(JSON.stringify(observed)).not.toContain('excluded speech');
    expect(llm.respond).not.toHaveBeenCalled();
  } finally {
    try { await core.stop(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});

test.each([false, true])('phone restart preserves order and privacy (interrupt receipt write: %s)', async failReceipt => {
  const directory = mkdtempSync(join(tmpdir(), 'coo-restart-'));
  const inputs: string[] = [];
  const llm: ResponseClient = {
    async respond(request) {
      const turn = inputs.push(JSON.stringify(request.input));
      const origin = { instance: 'offline', module: 'test', model: 'fixture', compatibilityDomain: 'local' };
      const response = createResponse('response-' + turn, request);
      response.status = 'completed';
      response.output = [{ type: 'function_call', name: 'end_turn', arguments: '{}',
        id: 'fc-' + turn, call_id: 'call-' + turn, status: 'completed' }];
      return { response, origin, attempts: [{
        id: 'attempt-' + turn, generationId: response.id, ordinal: 0, origin, startedAt: new Date().toISOString(),
        elapsedMs: 1, requestId: null, responseId: response.id, outcome: 'completed', status: 200,
        serviceTier: null, meters: unknownMeters(), charges: [],
      }] };
    },
  };
  let { core, world } = mobileHost(directory, llm);
  async function message(id: string, text: string, status = 201) {
    const sent = await fetch('http://127.0.0.1:' + world.address().port + '/v1/messages', {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ id, text, device_id: 'phone', created_at: '2026-10-28T00:00:00Z' }),
    });
    expect(sent.status).toBe(status);
    await sent.json();
    while (world.pending) await world.pending;
    const events = core.store.range({ source: world.id, senderKey: id });
    expect(events).toHaveLength(1);
    return events[0];
  }

  try {
    await core.start();
    core.bus.setPaused(true);
    const waiting = await message('first', 'ordinary-pending-body');
    core.setWorldVisible(world.id, false);
    const hidden = await message('second', 'archive-private-body');
    expect(world.store.get('second').delivery_state).toBe('discarded');
    expect(core.state.data.lastDeliveredCursor).toBeLessThan(waiting.cursor);
    core.setWorldVisible(world.id, true);
    // Simulate stopping after SQLite committed a phone message but before the
    // dispatcher handed it to Core. The next World.start will enqueue it.
    world.store.insert({ id: 'saved', device_id: 'phone', created_at: '2026-10-28T00:00:01Z',
      text: 'waiting-in-phone-store' }, 'user_message');
    expect(core.store.range({ source: world.id, senderKey: 'saved' })).toHaveLength(0);
    await core.stop();
    expect(inputs).toEqual([]);

    ({ core, world } = mobileHost(directory, llm));
    core.bus.setPaused(true);
    await core.start();
    while (world.pending) await world.pending;
    const restored = core.store.range({ source: world.id, senderKey: 'saved' });
    expect(restored).toHaveLength(1);
    const retry = await message('second', 'archive-private-body', 200);
    expect(retry.cursor).toBe(hidden.cursor);
    expect(retry.contextDelivery).toBe('archive-only');
    const next = await message('third', 'ordinary-new-body');
    if (failReceipt) {
      world.store.db.exec(`CREATE TEMP TRIGGER stop_receipt BEFORE INSERT ON feed
        WHEN NEW.kind='message_state' AND NEW.in_reply_to='saved'
        BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END`);
    }
    core.bus.setPaused(false);
    await expect.poll(() => inputs.join('\n'), { timeout: 10000 }).toContain('ordinary-new-body');
    const request = inputs.find(input => input.includes('ordinary-new-body'))!;
    expect(request.match(/ordinary-pending-body/g)).toHaveLength(1);
    expect(request.match(/waiting-in-phone-store/g)).toHaveLength(1);
    expect(request.indexOf('ordinary-pending-body')).toBeLessThan(request.indexOf('waiting-in-phone-store'));
    expect(inputs.join('\n')).not.toContain('archive-private-body');
    const frames = core.session.records.flatMap(({ context }) => context.frame?.events.map(event => event.cursor) ?? []);
    expect(frames).toEqual([waiting.cursor, restored[0].cursor, next.cursor]);
    if (failReceipt) {
      expect(world.store.get('saved').delivery_state).toBe('accepted');
      expect(world.store.pending()).toHaveLength(0);
      await core.stop();
      ({ core, world } = mobileHost(directory, llm));
      await core.start();
      while (world.pending) await world.pending;
      expect(core.session.records.flatMap(({ context }) => context.frame?.events.map(event => event.cursor) ?? []))
        .toEqual(frames);
      expect(core.store.range({ source: world.id, senderKey: 'saved' })).toHaveLength(1);
      expect(world.store.feed('phone', 0, 50).items.filter((row: { in_reply_to?: string }) =>
        row.in_reply_to === 'saved')).toHaveLength(1);
    }
    expect(world.store.get('saved').delivery_state).toBe('delivered');
    expect(world.store.get('second').delivery_state).toBe('discarded');
    expect(core.state.data.lastDeliveredCursor).toBeGreaterThanOrEqual(next.cursor);
  } finally {
    try { await core.stop(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
