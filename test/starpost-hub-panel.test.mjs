import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { starpostHubPanel } from '../src/starpost-hub-panel.mjs';

// Execute the shipped script. The fake clock and fetch deliberately allow a response after abort.
async function panel(state, hidden = false) {
  const html = starpostHubPanel('fixture');
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) =>
    [id, { value: '', replaceChildren() {} }]));
  const events = {}, timers = new Map(), calls = [];
  const addEventListener = (name, fn) => { events[name] = fn; };
  const document = { hidden, addEventListener, getElementById: id => nodes[id] };
  const fixture = {
    nodes, timers, calls, state,
    focus: () => events.focus(),
    visible(on) { document.hidden = !on; return events.visibilitychange(); },
    tick() {
      assert.equal(timers.size, 1);
      const [fn] = timers.keys();
      timers.delete(fn);
      return fn();
    },
  };
  await runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], {
    document, window: { addEventListener }, AbortController,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout: fn => timers.delete(fn),
    async fetch(path, { body, signal, headers }) {
      assert.equal(headers['x-coo-panel'], 'fixture');
      const { action, input } = JSON.parse(body);
      calls.push(input ? 'host.' + input.action : action);
      if (input) return Response.json({ status: 'ready', serviceStatus: 'ready' });
      assert.equal(path, '/_coo/dock-cloud-auth');
      if (action === 'logout') fixture.state = 'unavailable';
      const state = fixture.state;
      if (fixture.hold) {
        const pending = fixture.hold;
        fixture.hold = null;
        fixture.signal = signal;
        await pending.promise;
      }
      const botId = ['online', 'connecting', 'retrying'].includes(state) ? '12345' : null;
      return Response.json({ cloud: { state, botId, proofNeedsRenewal: fixture.proofNeedsRenewal }, handshakeBotId: botId, canManageHost: true });
    },
  });
  return fixture;
}

test('the Starpost panel stays idle when hidden, offline, paused, stopped or already connected', async () => {
  const ui = await panel('waiting_for_bot', true);
  assert.deepEqual(ui.calls, []);
  await ui.visible(true);
  assert.equal(ui.timers.size, 1);
  await ui.visible(false);
  await ui.focus();
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.calls.length, 2);
  for (const state of ['unavailable', 'login_required', 'stopped', 'online']) {
    ui.state = state;
    const n = ui.calls.length;
    await Promise.all([ui.visible(true), ui.focus(), ui.nodes.refresh.onclick()]);
    assert.equal(ui.calls.length - n, 2, 'only one channel read and one host read');
    assert.equal(ui.timers.size, 0);
  }
});

test('late Bot detection reads local state only, stops at a stable state and bounds an unattended wait', async () => {
  const ui = await panel('waiting_for_bot');
  for (const state of ['connecting', 'retrying', 'online']) {
    ui.state = state;
    await ui.tick();
  }
  assert.match(ui.nodes.handshake.textContent, /12345/);
  assert.match(ui.nodes.cloud.textContent, /已连接/);
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.calls.filter(name => name === 'host.status').length, 1);
  ui.state = 'waiting_for_bot';
  await ui.nodes.refresh.onclick();
  for (const delay of [3000, 6000, 12000, 24000]) {
    assert.deepEqual([...ui.timers.values()], [delay]);
    await ui.tick();
  }
  assert.equal(ui.timers.size, 0);
});

test('a delayed status response cannot restore the previous login or enable a disabled action', async () => {
  const ui = await panel('online');
  const hold = ui.hold = Promise.withResolvers();
  const stale = ui.focus();
  const logout = ui.nodes['cloud-logout'].onclick();
  assert.equal(ui.signal.aborted, true);
  assert.equal(ui.nodes.controls.disabled, true);
  await logout;
  assert.equal(ui.nodes.controls.disabled, false);
  assert.equal(ui.nodes['cloud-logout'].disabled, true);
  hold.resolve();
  await stale;
  assert.match(ui.nodes.cloud.textContent, /不可用/);
  assert.equal(ui.nodes['begin-proof'].disabled, true);
  assert.equal(ui.nodes['complete-proof'].disabled, true);
  assert.equal(ui.timers.size, 0);
});

test('a standalone session is used only on explicit confirmation, with a renewal hint for old proofs', async () => {
  const ui = await panel('login_required');
  assert.equal(ui.nodes['resume-host'].hidden, false);
  assert.ok(!ui.calls.includes('useHost'));
  await ui.nodes['resume-host'].onclick();
  assert.equal(ui.calls.filter(action => action === 'useHost').length, 1);
  ui.proofNeedsRenewal = true;
  await ui.nodes.refresh.onclick();
  assert.equal(ui.nodes['resume-host'].hidden, true);
  assert.match(ui.nodes.account.textContent, /重新获取 CooDock 授权证明/);
});
