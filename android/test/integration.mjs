// SPDX-License-Identifier: AGPL-3.0-only
// Run from android/ with JSON_JAR pointing to org.json:json:20240303.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:https';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const { JSON_JAR, WORLD_MODULE } = process.env;
assert.ok(JSON_JAR, 'Set JSON_JAR');
const { default: module } = await import(WORLD_MODULE
  ? pathToFileURL(resolve(WORLD_MODULE)) : new URL('../../src/world.mjs', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'milkcoo-test-'));
const cert = join(work, 'temporary.crt');
const key = join(work, 'temporary.key');
const world = module.create({ cfg: { publicPort: 0 }, dataDir: work });
let server;
let events = 0;
try {
  execFileSync('javac', ['--release', '11', '-cp', JSON_JAR, '-encoding', 'UTF-8', '-d', work,
    'src/World.java', 'test/WorldTest.java']);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ], { stdio: 'ignore' });
  await world.start({
    store: { range: () => [] },
    async pushEvent(event) {
      events++;
      const result = await world.tools()[0].handler(
        { in_reply_to: event.meta.message_id, text: '已收到' }, { callId: randomUUID() });
      assert.equal(JSON.parse(result).state, 'queued');
      return { contextDelivery: 'delivered' };
    },
  });
  const { code } = await world.webUi().invoke('phone', 'pair');
  const origin = 'http://127.0.0.1:' + world.server.address().port;
  server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, async (req, res) => {
    const body = [];
    for await (const part of req) body.push(part);
    const headers = { accept: 'application/json' };
    if (req.headers.authorization) headers.authorization = req.headers.authorization;
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    const response = await fetch(origin + req.url, {
      method: req.method, headers, body: body.length ? Buffer.concat(body) : undefined,
    });
    res.writeHead(response.status, { 'content-type': 'application/json' }).end(await response.text());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn('java', ['-ea', '-cp', work + ':' + JSON_JAR,
    'net.tina.milkcoo.publicapp.WorldTest', cert], { stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.end('https://127.0.0.1:' + server.address().port + '\n' + code + '\n');
  const [status] = await once(child, 'exit');
  assert.equal(status, 0);
  assert.equal(events, 1);
} finally {
  server?.close();
  await world.stop();
  rmSync(work, { force: true, recursive: true });
}
