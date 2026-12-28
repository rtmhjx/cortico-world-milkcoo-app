// The integrated API 6 World and a sibling Cortico checkout run in
// a temporary deployment. The model is a test double and the bus stays paused.
import { test, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Core } from 'cortico/core/core.ts';
import { CORE_DEFAULTS, type LoadedConfig } from 'cortico/core/config.ts';
import type { Persona } from 'cortico/core/types.ts';
import { TinaMobileWorld } from '../src/world.mjs';
import { dockTool } from './dock-tool-fixture.mjs';

test('Cortico API 6 accepts phone blobs and returns their bytes through the CooDock tool', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'coo-real-core-'));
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
  const llm = { respond: vi.fn(async () => { throw new Error('Unexpected model wake'); }) };
  const core = new Core(loaded, { persona, worlds: [world], llm });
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
      const handle = events[0].blobs?.[0]?.handle;
      expect(handle).toMatch(/^log:/);
      expect(Buffer.from(core.resolveBlob(handle!)!.bytes)).toEqual(data);

      const receipt = JSON.parse(await send({ device_id, in_reply_to: id, handle, text: 'Return fixture' },
        { role: 'fixture', callId: 'reply-' + id }));
      expect(receipt.state).toBe('queued_for_phone');
      const query = new URLSearchParams({ id: receipt.id, device_id });
      const reply = await fetch(endpoint + '/v1/media?' + query, { headers });
      expect(reply.status).toBe(200);
      const payload = await reply.json();
      expect(Buffer.from(payload.data, 'base64')).toEqual(data);
      expect(payload.mime).toBe(mime);
      expect(payload.sha256).toBe(sha256);
    }
    expect(llm.respond).not.toHaveBeenCalled();
  } finally {
    try { await core.stop(); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
