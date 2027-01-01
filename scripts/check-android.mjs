// Run in the release checkout before publishing. A source-only clone still works without APKs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import release from '../client/android.json' with { type: 'json' };
import { clientTemplates, readTemplate } from '../src/client-templates.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const clients = clientTemplates();
const expected = [];
for (const variant of ['companion', 'workbench']) {
  const entry = clients[variant];
  const spec = release[variant];
  assert.equal(entry?.versionCode, release.versionCode, `Missing current ${variant} release template`);
  assert.match(spec.sha256, /^[a-f0-9]{64}$/);
  assert.equal((await readTemplate(entry)).length, spec.bytes);
  expected.push('client/' + spec.file);
  console.log(variant, spec.versionName, spec.bytes, spec.sha256);
}

const args = ['pack', '--offline', '--ignore-scripts', '--dry-run', '--json'];
const windows = process.platform === 'win32';
const [pkg] = JSON.parse(execFileSync(windows ? 'cmd.exe' : 'npm',
  windows ? ['/d', '/c', 'npm.cmd', ...args] : args, { cwd: root, encoding: 'utf8' }));
const files = pkg.files.map(file => file.path);
assert.equal(release.releaseUrl, `https://github.com/rtmhjx/${pkg.name}/releases/tag/v${pkg.version}`);
assert.ok(files.includes('client/android.json'));
assert.deepEqual(files.filter(name => /\.(?:apk|aab|ipa|zip|keystore|jks|p12|properties|sqlite|db|log)$/i.test(name)).sort(), expected.sort());
console.log(`${pkg.name}@${pkg.version} · verified both generic v${release.versionCode} templates`);
