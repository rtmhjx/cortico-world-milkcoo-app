import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = new URL('../client/', import.meta.url);
const info = JSON.parse(readFileSync(new URL('android.json', base)));
assert.equal(info.file, 'MilkCoo-0.6.0-beta.31-public.apk');
assert.equal(info.packageId, 'net.tina.milkcoo.publicapp');
assert.equal(info.versionCode, 101);
assert.equal(info.versionName, '0.6.0-beta.31');
const file = fileURLToPath(new URL(info.file, base));
assert.ok(lstatSync(file).isFile());
const bytes = readFileSync(file);
assert.equal(bytes.length, info.bytes);
assert.equal(createHash('sha256').update(bytes).digest('hex'), info.sha256);
const tool = (name, ...args) => execFileSync(
  process.env.ANDROID_BUILD_TOOLS ? join(process.env.ANDROID_BUILD_TOOLS, name) : name,
  [...args, file], { encoding: 'utf8' });
tool('zipalign', '-c', '4');
const manifest = tool('aapt2', 'dump', 'badging');
assert.match(manifest, /^package: name='net\.tina\.milkcoo\.publicapp' versionCode='101' versionName='0\.6\.0-beta\.31'/);
assert.match(manifest, /^application-label:'奶coo'/m);
assert.doesNotMatch(manifest, /application-debuggable/);
assert.deepEqual([...manifest.matchAll(/^uses-permission[^:]*: name='([^']+)'/gm)].map(m => m[1]),
  ['android.permission.INTERNET']);
assert.equal(Number(manifest.match(/^sdkVersion:'(\d+)'/m)[1]), info.minSdk);
assert.equal(Number(manifest.match(/^targetSdkVersion:'(\d+)'/m)[1]), info.targetSdk);
const tree = tool('aapt2', 'dump', 'xmltree', '--file', 'AndroidManifest.xml');
assert.match(tree, /android:allowBackup.*=false/);
assert.match(tree, /android:usesCleartextTraffic.*=false/);
assert.doesNotMatch(tree, /E: (service|receiver|provider|instrumentation|queries) /);
const signature = tool('apksigner', 'verify', '--verbose', '--print-certs');
assert.match(signature, /^Verified using v3 scheme.*: true/m);
assert.deepEqual([...signature.matchAll(/^Signer #\d+ certificate SHA-256 digest: (\w+)$/gm)].map(m => m[1]),
  [info.certificateSha256]);
console.log('Android public release verified', info.file, info.sha256);
