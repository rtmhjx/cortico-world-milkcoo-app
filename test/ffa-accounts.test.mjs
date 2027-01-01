import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ecosystemPanel } from '../src/ecosystem-panel.mjs';
import { MilkCooCloudChannel } from '../src/dock-channel.mjs';
import { createMilkCooFfaAccount } from '../src/ffa-account.mjs';
import { createStandaloneFfaAccount } from '../src/ffa-standalone.mjs';
import { TinaMobileWorld } from '../src/world.mjs';

const issuer = 'https://ffahub.net';
const deployment = () => ({ installationId: 'fixture-pc', routeEpoch: 1, botId: '112233', expiresAt: Date.now() + 240000 });
const identity = { status: 'ready', subject: 'person', issuer };
const ready = businessId => ({ status: 'ready', session: {
  subject: identity.subject, issuer, businessId, accessToken: 'test-only-' + businessId,
  scope: 'login', audience: 'coodock', expiresAt: Date.now() + 180000,
} });
const services = capability => ({ get: key => key === 'ffa-hub.login' ? capability : undefined });

test('late service acquisition cannot replace a newer business choice or undo logout', async () => {
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  let current = 'first';
  const account = createMilkCooFfaAccount(services({
    identity: async () => current ? identity : { status: 'login_required' },
    async signIn() {
      if (current === 'first') { entered.resolve(); return late.promise; }
      return ready(current);
    },
    interactive: {
      chooseBusinessAccount(choice) { current = choice; },
      async logout() { current = null; },
    },
  }));
  const old = account.refresh();
  await entered.promise;
  const state = await account.control('choose', 'second');
  assert.equal(state.businessId, 'second');
  assert.ok(!JSON.stringify(state).includes('test-only-'));
  late.resolve(ready('first'));
  assert.notEqual((await old).serviceStatus, 'ready');
  assert.equal(account.serviceSession().businessId, 'second');
  assert.equal((await account.control('logout')).status, 'login_required');
  assert.equal(account.serviceSession(), null);
});

test('a late channel refresh cannot repopulate cached credentials after cloud logout', async () => {
  const pending = Promise.withResolvers();
  let saved;
  const channel = new MilkCooCloudChannel({ botDir: 'fixture', deployment: deployment() }, {
    cfg: {}, secret: () => saved, storeSecret: (_, value) => { saved = value; },
  }, { refresh: () => pending.promise, serviceSession: () => ready('old').session });
  const attempt = channel.credentials();
  await channel.logoutCloud();
  pending.resolve({ serviceStatus: 'ready' });
  assert.equal(await attempt, null);
  assert.ok(!channel.hostSession);
  assert.equal(channel.status().state, 'login_required');
});

test('a proof stays bound to its installation and device across restarts', async () => {
  const token = 'ffa_local_' + 'x'.repeat(43);
  let saved;
  const ctx = { cfg: {}, secret: () => saved, storeSecret: (_, value) => { saved = value; } };
  const lan = { botDir: 'fixture', deployment: deployment() };
  const requests = [];
  const opts = { origin: 'https://relay.example.test', fetcher: async (url, init) => {
    requests.push(url);
    const req = JSON.parse(init.body);
    return Response.json({ credential: { accessToken: token }, principalType: 'human', subject: 'one',
      deviceId: req.device_id, installationId: req.installation_id, expiresAt: Date.now() + 120000 });
  } };
  await new MilkCooCloudChannel(lan, ctx, null, opts).loginWithProof('synthetic');
  assert.equal((await new MilkCooCloudChannel(lan, ctx, null, opts).credentials()).token, token);
  assert.equal(await new MilkCooCloudChannel({ ...lan, botDir: 'other-pc' }, ctx, null, opts).credentials(), null);
  lan.deployment.installationId = 'other-install';
  assert.equal(await new MilkCooCloudChannel(lan, ctx, null, opts).credentials(), null);
  assert.equal(requests.length, 1);
});

async function fixture(t, capability) {
  const dir = await mkdtemp(join(tmpdir(), 'milkcoo-login-'));
  const values = new Map([['MILKCOO_APP_TOKEN', 'test-direct-only']]);
  const context = {
    cfg: { host: '127.0.0.1', port: 0 }, dataDir: dir, botDir: dir,
    hostServices: services(capability),
    secret: key => values.get(key), storeSecret: (key, value) => values.set(key, value),
  };
  const world = new TinaMobileWorld(context);
  await world.start({ store: { range: () => [], latestCursor: () => 0 }, pushEvent: () => assert.fail('no model') });
  t.after(async () => { await world.stop(); await rm(dir, { recursive: true, force: true }); });
  const cloud = world.dockChannel, lan = world.starpostLan;
  t.mock.method(lan, 'ensureListening', async () => {});
  t.mock.method(lan, 'prepare', () => null);
  const leases = [];
  cloud.fetcher = async (url, init) => {
    const method = url.split('/').at(-1);
    if (method === 'poll') return new Promise((resolve, reject) => {
      if (init.signal.aborted) reject(init.signal.reason);
      else init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
    leases.push([method, init.headers.authorization]);
    if (method === 'connect') return Response.json({ leaseId: 'test-lease', botId: '112233', ownerSubject: identity.subject });
    assert.equal(method, 'disconnect');
    return Response.json({ ok: true });
  };
  const origin = 'http://127.0.0.1:' + world.address().port;
  async function panel(body, nonce = world.panelNonce) {
    const path = body.method ? 'ecosystem-control' : 'dock-cloud-auth';
    const res = await fetch(origin + '/_coo/' + path, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-coo-panel': nonce },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }
  const ffa = (action, businessId) => panel({ method: 'ffaHub', input: { action, businessId } });
  return { context, values, leases, world, cloud, lan, panel, ffa };
}

test('standalone login requires a local opt-in, and logout drops the lease but preserves direct access', async t => {
  const { context, values, world, cloud, lan, panel, ffa, leases } = await fixture(t);
  const seen = [];
  world.ffaAccount = createStandaloneFfaAccount(context, async (url, init) => {
    const action = url.split('/').at(-1);
    seen.push(action);
    if (action === 'acquire') assert.equal(JSON.parse(init.body).service, 'coodock');
    const result = action === 'begin' ? { authorizationUrl: issuer + '/?hostLogin=abc', hostLoginId: 'abc' }
      : action === 'acquire' ? ready('standalone') : identity;
    return Response.json({ ok: true, result });
  });
  await lan.setStarpostDeployment(deployment());
  assert.equal((await ffa('begin')).status, 200);
  assert.equal((await ffa('complete')).body.serviceStatus, 'ready');
  assert.equal(leases.length, 0);
  assert.equal((await panel({ action: 'useHost' }, 'invalid')).status, 403);
  assert.equal((await panel({ action: 'status' })).body.canManageHost, true);
  const use = await panel({ action: 'useHost' });
  assert.equal(use.status, 200);
  assert.ok(!JSON.stringify(use.body).includes('test-only-'));
  await t.waitFor(() => assert.equal(cloud.status().state, 'online'));
  assert.deepEqual(leases, [['connect', 'Bearer test-only-standalone']]);
  assert.equal((await ffa('logout')).status, 200);
  assert.equal(cloud.status().leaseId, null);
  assert.equal(leases.at(-1)[0], 'disconnect');
  assert.ok(!cloud.hostSession);
  assert.equal(values.get('MILKCOO_APP_TOKEN'), 'test-direct-only');
  assert.equal(values.get('MILKCOO_FFA_HOST_SESSION'), 'none');
  assert.ok(seen.includes('logout'));
});

test('changing a host business account to one with no grant drops the old lease', async t => {
  let granted = true;
  const { lan, cloud, leases, ffa } = await fixture(t, {
    async identity() { return identity; },
    async signIn() { return granted ? ready('first') : { status: 'business_account_required', accounts: ['other'] }; },
    interactive: { chooseBusinessAccount() { granted = false; } },
  });
  await lan.setStarpostDeployment(deployment());
  await t.waitFor(() => assert.equal(cloud.status().state, 'online'));
  assert.equal((await ffa('choose', 'other')).body.serviceStatus, 'business_account_required');
  assert.equal(cloud.status().leaseId, null);
  assert.deepEqual(leases.map(([action]) => action), ['connect', 'disconnect']);
  assert.ok(!cloud.hostSession);
});

test('legacy proof needs confirmation and cannot silently select another host account', async () => {
  const legacy = JSON.stringify({
    origin: 'https://relay.example.test', subject: 'old', token: 'ffa_local_' + 'x'.repeat(43), expiresAt: Date.now() + 120000,
  });
  const cloud = new MilkCooCloudChannel({ botDir: 'demo', deployment: deployment() },
    { cfg: {}, secret: () => legacy }, { refresh: () => assert.fail('must not select another account') },
    { origin: 'https://relay.example.test' });
  assert.equal(await cloud.credentials(), null);
  assert.equal(cloud.status().proofNeedsRenewal, true);
  assert.ok(!JSON.stringify(cloud.status()).includes('ffa_local_'));
  await assert.rejects(cloud.useHostLogin(), /DOCK_CLOUD_LOGOUT_REQUIRED/);
});

test('explicit cloud logout wins a race with a slow confirmation', async t => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const { panel, cloud } = await fixture(t, {
    identity: async () => identity, interactive: {},
    async signIn() { started.resolve(); return resume.promise; },
  });
  const linking = panel({ action: 'useHost' });
  await started.promise;
  const stopped = await panel({ action: 'logout' });
  resume.resolve(ready('account'));
  assert.equal(stopped.status, 200);
  assert.equal((await linking).status, 409);
  assert.equal(cloud.paused, true);
  assert.equal(await cloud.credentials(), null);
});

test('wrong subject, issuer, scope or service cannot populate the MilkCoo account', async () => {
  for (const invalid of [{ subject: 'other' }, { issuer: 'https://other.example.test' },
    { scope: 'other' }, { audience: 'starpost' }]) {
    const result = ready('first');
    const account = createMilkCooFfaAccount(services({ identity: async () => identity, signIn: async () => result }));
    await account.refresh();
    Object.assign(result.session, invalid);
    await assert.rejects(account.refresh(), /FFA_SERVICE_SESSION_MISMATCH/);
    assert.equal(account.serviceSession(), null);
  }
});

test('an independent proof cannot be replaced by a host refresh or revoked by host sign-out', async () => {
  const lan = { botDir: 'demo', deployment: deployment() };
  let saved;
  const ctx = { cfg: {}, secret: () => saved, storeSecret: (_, value) => { saved = value; } };
  const cloud = new MilkCooCloudChannel(lan, ctx, {
    refresh: async () => ({ serviceStatus: 'ready' }), serviceSession: () => ready('host').session,
  }, {
    origin: 'https://relay.example.test',
    fetcher: async (_, init) => {
      const req = JSON.parse(init.body);
      return Response.json({ credential: { accessToken: 'ffa_local_' + 'x'.repeat(43) }, principalType: 'human',
        subject: 'other', deviceId: req.device_id, installationId: req.installation_id, expiresAt: Date.now() + 120000 });
    },
  });
  assert.equal((await cloud.credentials()).subject, identity.subject);
  await cloud.loginWithProof('synthetic');
  assert.equal((await cloud.credentials()).subject, 'other');
  const before = saved;
  await cloud.hostLoginChanged(true);
  assert.equal(saved, before);
  assert.equal((await cloud.credentials()).source, 'ffa_local');
});

test('standalone login fails closed when the host store silently rejects the session', async () => {
  const account = createStandaloneFfaAccount({ secret: () => undefined, storeSecret() {} }, async url => {
    const flow = { authorizationUrl: issuer + '/?hostLogin=abc', hostLoginId: 'abc' };
    return Response.json({ ok: true, result: url.endsWith('/begin') ? flow : identity });
  });
  await account.control('begin');
  await assert.rejects(account.control('complete'), { message: 'FFA_HOST_SECRET_STORAGE_UNAVAILABLE', status: 503 });
  assert.equal(account.serviceSession(), null);
  assert.equal((await account.refresh()).status, 'login_required');
});

test('account picker displays names but submits only the selected business ID', async () => {
  const html = ecosystemPanel({ providers: [], services: [] }, 'fixture', { canManage: true });
  const actions = [], choices = [], shown = Promise.withResolvers();
  const nodes = new Map([['ffa-choices', {
    replaceChildren() { choices.length = 0; },
    append(b) { choices.push(b); shown.resolve(); },
  }]]);
  runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], {
    document: {
      getElementById(id) { if (!nodes.has(id)) nodes.set(id, {}); return nodes.get(id); },
      createElement(name) { assert.equal(name, 'button'); return {}; },
    },
    async fetch(path, init) {
      assert.equal(path, '/_coo/ecosystem-control');
      const { input } = JSON.parse(init.body);
      actions.push(input);
      return Response.json({ ...identity, businessAccounts: ['home', { businessId: 'work', nickname: '工作' }, null] });
    },
  });
  await shown.promise;
  assert.deepEqual(choices.map(item => item.textContent), ['home', '工作']);
  await choices[1].onclick();
  assert.deepEqual(actions, [{ action: 'status' }, { action: 'choose', businessId: 'work' }]);
});

test('a denied proof pauses the cloud instead of silently switching to a host identity', async t => {
  const lan = { botDir: 'fixture', deployment: deployment(), prepare: () => null, revoke() {} };
  let saved, hostChecks = 0;
  const ctx = { cfg: {}, secret: () => saved, storeSecret: (_, value) => { saved = value; } };
  const cloud = new MilkCooCloudChannel(lan, ctx, {
    refresh: async () => { hostChecks++; return { serviceStatus: 'ready' }; },
    serviceSession: () => ready('host').session,
  }, {
    origin: 'https://relay.example.test',
    fetcher: async (url, init) => {
      if (url.endsWith('/connect')) return Response.json({ ok: false }, { status: 403 });
      const req = JSON.parse(init.body);
      return Response.json({ credential: { accessToken: 'ffa_local_' + 'y'.repeat(43) }, principalType: 'human',
        subject: 'person-two', deviceId: req.device_id, installationId: req.installation_id, expiresAt: Date.now() + 120000 });
    },
  });
  t.after(() => cloud.stop());
  await cloud.loginWithProof('synthetic');
  cloud.start();
  await t.waitFor(() => assert.equal(cloud.paused, true));
  assert.equal(await cloud.credentials(), null);
  assert.equal(JSON.parse(saved).paused, true);
  assert.equal(hostChecks, 0);
});
