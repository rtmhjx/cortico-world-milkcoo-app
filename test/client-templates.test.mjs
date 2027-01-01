import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import release from '../client/android.json' with { type: 'json' };
import { clientTemplates, devicePanel, readTemplate } from '../src/client-templates.mjs';
import { ecosystemPanel } from '../src/ecosystem-panel.mjs';

const html = readFileSync(new URL('../client/DevicePanel.html', import.meta.url), 'utf8');
function emptyClientDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'coodock-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return pathToFileURL(dir + sep);
}

test('missing, unrecognized and truncated templates leave the manual connection flow available', async t => {
  const root = emptyClientDir(t);
  writeFileSync(new URL('CooDock-personal.apk', root), 'not a template');
  writeFileSync(new URL(release.companion.file, root), 'truncated');
  const clients = clientTemplates(root);
  assert.deepEqual(clients.android, []);
  const panel = devicePanel(html, clients, 'http://127.0.0.1:7801');
  assert.match(panel, /手动直连/);
  assert.match(panel, /核对监听范围/);
  assert.ok(panel.includes(release.releaseUrl));
  assert.doesNotMatch(panel, /href="\/_coo\/(install|relay-apk)|127\.0\.0\.1/);
  const accounts = ecosystemPanel({ providers: [], services: [] }, 'fixture', null, clients.android);
  assert.match(accounts, /href="\/_coo\/devices"/);
  assert.doesNotMatch(accounts, /install(-workbench)?\.apk/);
  await assert.rejects(readTemplate(null), { message: 'APP_NOT_AVAILABLE', status: 503 });
});

test('read the exact approved bytes and refuse a same-length replacement or deletion', async t => {
  const path = new URL('fixture.apk', emptyClientDir(t));
  const original = Buffer.from('test-template');
  const entry = { path, size: original.length, sha256: createHash('sha256').update(original).digest('hex') };
  writeFileSync(path, original);
  assert.deepEqual(await readTemplate(entry), original);
  writeFileSync(path, Buffer.alloc(entry.size, 1));
  await assert.rejects(readTemplate(entry), { message: 'APP_NOT_AVAILABLE', status: 503 });
  rmSync(path);
  await assert.rejects(readTemplate(entry), { message: 'APP_NOT_AVAILABLE', status: 503 });
});

test('the panel labels only available variants, reports file size and scopes the v71 warning', () => {
  const companion = { variant: 'companion', versionCode: 95, label: 'CooDock Companion v95',
    route: '/_coo/install.apk', size: 16 * 1024 * 1024 };
  const workbench = { variant: 'workbench', versionCode: 71, label: 'CooDock Workbench v71',
    route: '/_coo/install-workbench.apk', size: 80 * 1024 * 1024 };
  const single = devicePanel(html, { android: [companion] }, 'http://desk.local:7801');
  assert.match(single, /Companion v95/);
  assert.match(single, /16\.0 MiB/);
  assert.match(single, /desk\.local:7801/);
  assert.doesNotMatch(single, /核对监听范围/);
  assert.doesNotMatch(single, /install-workbench|统计服务地址/);
  const mixed = devicePanel(html, { android: [companion, workbench] }, '');
  assert.match(mixed, /Workbench v71/);
  assert.match(mixed, /v71 含旧版统计服务地址/);
  assert.ok(mixed.includes(release.releaseUrl));
  const current = devicePanel(html, { android: [companion, { ...workbench, versionCode: 95, label: 'CooDock Workbench v95' }] }, '');
  assert.doesNotMatch(current, /v71|统计服务地址|从 GitHub 下载/);
  const accounts = ecosystemPanel({ providers: [], services: [] }, 'fixture', null, [companion]);
  assert.match(accounts, /href="\/_coo\/install\.apk".+Companion v95/);
  assert.doesNotMatch(accounts, /install-workbench/);
});
