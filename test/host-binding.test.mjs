import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HostBinding } from '../src/host-binding.mjs';
import { MilkCooStarpostLan } from '../src/starpost-lan.mjs';
import { TinaMobileWorld } from '../src/world.mjs';

const panel = '/api/webui/providers/world%3Adesktop-pet/panels/pet/state';
const digest = value => createHash('sha256').update(value).digest('hex');
const json = (res, body, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const { port } = server.address();
  return { port, url: `http://127.0.0.1:${port}` };
}

async function deployment(t, name, obsolete) {
  const dir = mkdtempSync(join(tmpdir(), 'milkcoo-' + name + '-'));
  const state = { name, model: 'model-' + name, writes: 0, petWrites: 0, deployment: digest(dir), ready: true,
    petMode: 'panel', active: true, enabled: true, consoleRequests: [], petRequests: [] };
  const pet = await listen(t, (req, res) => {
    state.petRequests.push({ path: req.url, auth: req.headers.authorization, marker: req.headers['x-core-id'] });
    if (req.url === '/api/state') return json(res, { name });
    if (req.url === '/api/prefs' && req.method === 'POST') {
      state.petWrites++;
      return json(res, { ok: true });
    }
    return json(res, {}, 404);
  });
  state.pet = pet.url + '/pet';
  const core = await listen(t, async (req, res) => {
    state.consoleRequests.push(req.url);
    if (req.headers.authorization !== 'Bearer host-' + name || req.headers['x-core-id'] !== name) return json(res, {}, 401);
    switch (req.url) {
      case '/api/run/lifecycle': return json(res, { deployment: state.deployment, ready: state.ready });
      case '/api/worlds': return json(res, { worlds: [{ id: 'desktop-pet', status: state.active ? 'active' : 'inactive',
        links: [{ href: state.pet }, { href: pet.url + '/dress' }] }] });
      case panel:
        if (state.petMode === 'legacy') return json(res, {}, 404);
        if (state.petMode === 'redirect') { res.writeHead(302, { location: obsolete.url + '/pet' }); res.end(); return; }
        return json(res, { url: state.pet });
      case '/api/config': return json(res, { groups: [{ id: name }] });
      case '/api/providers': return json(res, { active: name, providers: [{ name, readiness: { state: 'ready' } }] });
      case '/api/providers/' + name: return json(res, { revision: 'v1', entry: { spec: { model: state.model } } });
      case '/api/providers/' + name + '/save': {
        if (req.method !== 'POST' || req.headers.origin !== core.url) return json(res, {}, 400);
        let text = '';
        for await (const piece of req) text += piece;
        state.model = JSON.parse(text).entry.spec.model;
        state.writes++;
        return json(res, { ok: true });
      }
      default: return json(res, {}, 404);
    }
  });
  state.origin = core.url;
  const world = new TinaMobileWorld({ botDir: dir, dataDir: dir, secret: () => 'phone-' + name,
    cfg: { host: '127.0.0.1', port: 0, consolePort: obsolete.port, petPort: obsolete.port } });
  await world.start({
    coreApi: () => state.enabled ? { url: state.origin, headers: { authorization: 'Bearer host-' + name, 'x-core-id': name } } : null,
    store: { range: () => [], latestCursor: () => 0 },
    pushEvent: () => { throw new Error('No model event expected'); },
  });
  t.after(async () => {
    await world.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (path, body, credential = name) => {
    const res = await fetch(`http://127.0.0.1:${world.address().port}${path}`, {
      headers: { authorization: 'Bearer phone-' + credential, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    const data = await res.json();
    assert.ok(!JSON.stringify(data).includes('Bearer host-'));
    return { status: res.status, data };
  };
  return { name, state, core, pet, world, call };
}

test('three concurrent deployments bind models, workbench and pet to live addresses despite stale configured ports', async t => {
  let wrongDestination = 0;
  const obsolete = await listen(t, (_req, res) => { wrongDestination++; json(res, {}, 500); });
  const targets = await Promise.all(['D', 'L', 'G'].map(id => deployment(t, id, obsolete)));
  assert.equal(new Set(targets.map(item => item.world.address().port)).size, 3);
  await Promise.all(targets.map(async ({ name, state, core, world, call }) => {
    const links = world.webUi().links;
    assert.ok(links.some(link => link.href === core.url + '/#/providers'));
    assert.ok(!JSON.stringify(links).includes('Bearer host-'));
    assert.equal((await call('/v1/model/status')).data.model, 'model-' + name);
    assert.equal((await call('/v1/model', { provider: name, model: 'new-' + name, effort: 'default', revision: 'v1' })).data.model, 'new-' + name);
    assert.equal((await call('/v1/desktop/settings')).data.groups[0].id, name);
    assert.equal((await call('/v1/pet/resource?path=/api/state')).data.name, name);
    assert.equal((await call('/v1/pet/prefs', { sound: true })).status, 200);
    const lane = new MilkCooStarpostLan(world, world.context.dataDir, world.context.botDir);
    lane.identity = { botId: '10001', installationId: 'fixture' };
    const services = await lane.relay('10001', 'fixture', { path: '/v1/services', method: 'GET' });
    assert.equal(services.result.services.pet.available, true);
    assert.equal(state.writes, 1);
    assert.equal(state.petWrites, 1);
    assert.equal(state.model, 'new-' + name);
    assert.ok(state.petRequests.every(req => !req.auth && !req.marker));
    await lane.close();
  }));
  assert.equal((await targets[0].call('/v1/model/status', undefined, 'L')).status, 401);
  assert.equal(wrongDestination, 0);
});

test('a missing, moved or mismatched Core never falls back to an adjacent deployment', async t => {
  let stale = 0;
  const obsolete = await listen(t, (_req, res) => { stale++; json(res, {}); });
  const { state, core, world, call } = await deployment(t, 'D', obsolete);
  assert.equal((await call('/v1/pet/prefs', { sound: true })).status, 200);
  state.enabled = false;
  assert.equal((await call('/v1/pet/prefs', { sound: true })).status, 503);
  assert.ok(!world.webUi().links.some(link => link.href.endsWith('/#/providers')));
  state.enabled = true;
  state.origin = obsolete.url;
  assert.equal((await call('/v1/model/status')).status, 409);
  assert.equal((await call('/v1/desktop/settings')).status, 409);
  state.origin = core.url;
  state.deployment = digest('other');
  const count = state.consoleRequests.length;
  assert.equal((await call('/v1/pet/prefs', { sound: true })).status, 409);
  await assert.rejects(world.modelControl.request('/api/providers/D/save', {}), /CONSOLE_DEPLOYMENT_MISMATCH/);
  assert.ok(state.consoleRequests.slice(count).every(path => path === '/api/run/lifecycle'));
  state.deployment = digest(world.context.dataDir);
  state.ready = false;
  assert.equal((await call('/v1/pet/prefs', { sound: true })).status, 503);
  state.ready = true;
  state.petMode = 'redirect';
  await assert.rejects(world.binding.petPort(), /CONSOLE_UNAVAILABLE/);
  assert.equal((await call('/v1/pet/prefs', { sound: true })).status, 503);
  assert.equal(state.petWrites, 1);
  assert.equal(state.writes, 0);
  assert.equal(stale, 0);
});

test('pet restart, disablement and legacy active links are resolved per request', async t => {
  let wrong = 0;
  const obsolete = await listen(t, (_req, res) => { wrong++; json(res, {}); });
  const { state, world, pet, call } = await deployment(t, 'L', obsolete);
  const before = await world.binding.petPort();
  assert.equal(before, pet.port);
  const changed = await listen(t, (_req, res) => json(res, { name: 'restarted' }));
  state.pet = changed.url + '/pet';
  assert.equal((await call('/v1/pet/resource?path=/api/state')).data.name, 'restarted');
  for (const address of [null, 'https://example.invalid/pet', obsolete.url + '/dress', obsolete.url + '/pet#private']) {
    state.pet = address;
    assert.equal((await call('/v1/pet/prefs', { sound: true })).status, 503);
  }
  state.petMode = 'legacy';
  state.pet = changed.url + '/pet';
  assert.equal(await world.binding.petPort(), changed.port);
  state.active = false;
  await assert.rejects(world.binding.petPort(), /PET_INSTANCE_UNAVAILABLE/);
  assert.equal(wrong, 0);
});

test('only a host lacking coreApi may use the configured standalone ports', async () => {
  const context = { cfg: { consolePort: 12345, petPort: 12346 } };
  const old = new HostBinding(context);
  assert.equal(await old.petPort(), 12346);
  assert.equal(old.providerLinks()[0].href, 'http://127.0.0.1:12345/#/providers');
  const disabled = new HostBinding(context, { coreApi: () => null });
  await assert.rejects(disabled.petPort(), /CONSOLE_UNAVAILABLE/);
  assert.deepEqual(disabled.providerLinks(), []);
  const invalid = new HostBinding(context, { coreApi: () => ({ url: 'https://example.invalid' }) });
  await assert.rejects(invalid.petPort(), /CONSOLE_NOT_LOCAL/);
  const stopped = new HostBinding(context, { coreApi: () => { throw new Error('Synthetic host closed'); } });
  await assert.rejects(stopped.petPort(), /CONSOLE_UNAVAILABLE/);
  old.close();
  await assert.rejects(old.petPort(), /MOBILE_STOPPED/);
});
