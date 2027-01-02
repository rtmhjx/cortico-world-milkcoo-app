import { createServer } from 'node:http';
import { randomInt, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ChatStore, RequestError } from './store.mjs';

const id = 'milkcoo-app';
const label = '奶coo APP';
const protocol = 'tina-mobile/1';
const { tools, events } = JSON.parse(readFileSync(new URL('../describe.json', import.meta.url)));
const describe = { tools, events };
const prompt = fileURLToPath(new URL('../ENV_PROMPT.md', import.meta.url));
const apkFile = 'MilkCoo-0.6.0-beta.31-public.apk';

function download() {
  const info = JSON.parse(readFileSync(new URL('../client/android.json', import.meta.url)));
  const bytes = readFileSync(new URL('../client/' + apkFile, import.meta.url));
  if (info.file !== apkFile || info.bytes !== bytes.length ||
      createHash('sha256').update(bytes).digest('hex') !== info.sha256) throw new Error('APK 校验未通过');
  return { $binary: { mime: 'application/vnd.android.package-archive', base64: bytes.toString('base64') } };
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
    throw new RequestError(415, 'JSON_REQUIRED');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 32768) throw new RequestError(413, 'BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw new RequestError(400, 'BAD_JSON');
}

class MilkCooWorld {
  id = id;
  constructor(context) { this.context = context; }
  envPromptVars() { return {}; }

  webUi() {
    const active = Boolean(this.server?.listening);
    return {
      label,
      lamps: [{ label: '文字通道', state: active ? 'online' : 'offline' }],
      config: [{ id: 'world:' + id, owner: 'world:' + id, schema: {
        type: 'object', title: '连接', properties: {
          ['worlds.' + id + '.publicPort']: { type: 'integer', title: '本机反向代理目标端口',
            minimum: 1, maximum: 65535, 'x-hot': false },
        },
      } }],
      panels: [{ id: 'phone', title: '连接手机', description: '下载公版，生成一次性配对码或撤销连接。' }],
      promptDocs: [{ key: 'worlds.' + id + '.envPrompt', title: label, role: 'envPrompt',
        description: '文字消息及回复方式。', path: prompt }],
      invoke: async (panel, method, args = []) => {
        if (panel !== 'phone' || !Array.isArray(args) || args.length) throw new Error('未知面板');
        if (method === 'download') return download();
        if (method === 'status') return { active: Boolean(this.server?.listening),
          port: this.server?.address()?.port, file: apkFile };
        if (!this.server?.listening) throw new Error('请先启用奶coo');
        if (method === 'pair') {
          const code = randomInt(100_000_000).toString().padStart(8, '0');
          this.ticket = { code, until: Date.now() + 120_000, attempts: 5 };
          return { code, expiresIn: 120 };
        }
        if (method === 'revoke') {
          this.ticket = null;
          this.store.revoke();
          return { revoked: true };
        }
        throw new Error('未知操作');
      },
    };
  }

  tools() {
    return [{ ...describe.tools[0], handler: async (args, call) => {
      try {
        if (!this.host || call?.signal?.aborted) throw new RequestError(503, 'INACTIVE');
        const reply = this.store.reply(args, call?.callId);
        return JSON.stringify({ id: reply, state: 'queued' });
      } catch (error) {
        return { failed: true, text: error instanceof RequestError ? error.message : 'REPLY_UNAVAILABLE' };
      }
    } }];
  }

  async start(host) {
    if (this.server) throw new Error('World already running');
    const port = this.context.cfg.publicPort ?? 17810;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
    this.store = new ChatStore(this.context.dataDir);
    this.host = host;
    this.server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      try {
        const answer = await this.request(req);
        res.end(JSON.stringify(answer));
      } catch (error) {
        const known = error instanceof RequestError;
        res.writeHead(known ? error.status : 500).end(JSON.stringify({ error: known ? error.message : 'REQUEST_FAILED' }));
      }
    });
    try {
      await new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(port, '127.0.0.1', resolve);
      });
    } catch (error) {
      await this.stop();
      throw error;
    }
    this.flush();
  }

  async stop() {
    this.host = null;
    this.ticket = null;
    clearTimeout(this.retry);
    if (this.server?.listening) {
      const closed = new Promise(resolve => this.server.close(resolve));
      this.server.closeAllConnections();
      await closed;
    }
    await this.pending;
    this.server = null;
    this.store?.close();
    this.store = null;
  }

  async request(req) {
    if (!this.host) throw new RequestError(503, 'INACTIVE');
    if (req.headers.origin) throw new RequestError(403, 'NATIVE_ONLY');
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const route = req.method + ' ' + pathname;
    if (route === 'POST /v1/pair') {
      const input = await readBody(req);
      const ticket = this.ticket;
      if (!ticket || ticket.until <= Date.now() || ticket.attempts <= 0)
        throw new RequestError(403, 'NEW_CODE_REQUIRED');
      ticket.attempts--;
      if (ticket.code !== input.code) throw new RequestError(403, 'INVALID_CODE');
      this.ticket = null;
      const token = this.store.link(input.device_id);
      return { protocol, server_id: this.store.serverId, device_id: input.device_id, token };
    }
    const message = route === 'POST /v1/messages' ? await readBody(req) : null;
    const device = this.store.identify(req.headers.authorization);
    if (route === 'GET /v1/health') return { ok: true, protocol, server_id: this.store.serverId };
    if (message) {
      const result = this.store.accept(device, message);
      this.flush();
      return result;
    }
    if (route === 'GET /v1/feed') {
      if (device !== searchParams.get('device_id')) throw new RequestError(403, 'WRONG_SESSION');
      return this.store.page(device, Number(searchParams.get('after') ?? 0), Number(searchParams.get('limit') ?? 32));
    }
    throw new RequestError(404, 'NOT_FOUND');
  }

  flush() {
    if (!this.host || this.pending) return;
    clearTimeout(this.retry);
    this.pending = this.dispatch().catch(() => {
      if (this.host) this.retry = setTimeout(() => this.flush(), 5000).unref();
    }).finally(() => { this.pending = null; });
  }

  async dispatch() {
    const host = this.host;
    const events = host.storeAsync ?? host.store;
    while (this.host === host) {
      const row = this.store.next();
      if (!row) break;
      // If Core committed before a restart, acknowledge the same event without redelivery.
      const prior = await events.range({ source: id, senderKey: row.id, limit: 2 });
      if (!this.host || this.store.next()?.id !== row.id) continue;
      const event = prior.find(item => item.type === 'milkcoo.text' && item.meta?.message_id === row.id)
        ?? await host.pushEvent({
          source: id, type: 'milkcoo.text', origin: 'external', senderKey: row.id, ts: row.created_at,
          text: '[奶coo message_id=' + row.id + ']\n' + row.text, meta: { message_id: row.id },
        }, { trigger: 'flush' });
      this.store.settle(row.id, event.contextDelivery === 'archive-only' ? 'archived' : 'delivered');
    }
  }
}

export default { id, label, defaults: () => ({ enabled: false, publicPort: 17810 }),
  create: context => new MilkCooWorld(context), describe };
