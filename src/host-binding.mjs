import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { MobileError } from './store.mjs';

const lifecycle = '/api/run/lifecycle';
const petState = '/api/webui/providers/world%3Adesktop-pet/panels/pet/state';
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const validPort = port => Number.isInteger(port) && port > 0 && port <= 65535;

// Cortico's public lifecycle endpoint uses the exact LoadedConfig.dataDir
// string. It identifies a deployment, not a person or a permission.
export const deploymentId = dataDir => dataDir ? createHash('sha256').update(dataDir).digest('hex') : null;

function consoleOrigin(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new MobileError('CONSOLE_ADDRESS_INVALID', 503); }
  const { hostname, username, password, pathname, search, hash, protocol } = parsed;
  if (!['http:', 'https:'].includes(protocol) || username || password || pathname !== '/' || search || hash) {
    throw new MobileError('CONSOLE_ADDRESS_INVALID', 503);
  }
  // A WebUI bound to one specific local interface advertises that address
  // instead of loopback. Never infer a remote target from phone input.
  if (!loopback.has(hostname) && !Object.values(networkInterfaces()).flat().some(item =>
    item?.address === hostname.replace(/^\[|\]$/g, ''))) throw new MobileError('CONSOLE_NOT_LOCAL', 503);
  return parsed.origin;
}

function petLink(href) {
  try {
    const url = new URL(href);
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/pet'
        && !url.username && !url.password && !url.search && !url.hash && validPort(Number(url.port))) {
      return Number(url.port);
    }
  } catch { /* An incomplete panel is not an active pet. */ }
  return null;
}

/**
 * One binding per World start. A known Core with a disabled console is
 * different from a legacy host without coreApi. Only the latter uses cfg.
 * Never share auth, probe adjacent ports or cache a pet address across calls.
 */
export class HostBinding {
  #api;
  #cfg;
  #closed = new AbortController();
  #origin;
  #deployment;

  constructor(context, host) {
    this.#cfg = context.cfg ?? {};
    this.#api = typeof host?.coreApi === 'function' ? () => host.coreApi() : null;
    this.#deployment = deploymentId(context.dataDir);
  }

  get managed() { return this.#api !== null; }

  close() { this.#closed.abort(); }

  #target() {
    if (this.#closed.signal.aborted) throw new MobileError('MOBILE_STOPPED', 503);
    if (!this.managed) {
      const port = this.#cfg.consolePort ?? 17788;
      if (!validPort(port)) throw new MobileError('INVALID_CONSOLE_PORT', 503);
      return { origin: `http://127.0.0.1:${port}`, headers: {} };
    }
    let api;
    try { api = this.#api(); }
    catch { throw new MobileError('CONSOLE_UNAVAILABLE', 503); }
    if (!api?.url) throw new MobileError('CONSOLE_UNAVAILABLE', 503);
    const origin = consoleOrigin(api.url);
    // The console is bound before World start. A changed origin requires a
    // new World instance so a multi-step edit cannot cross deployments.
    this.#origin ??= origin;
    if (origin !== this.#origin) throw new MobileError('CONSOLE_CHANGED', 409);
    return { origin, headers: api.headers ?? {} };
  }

  providerLinks() {
    try { return [{ label: '模型连接详细设置', href: this.#target().origin + '/#/providers' }]; }
    catch { return []; }
  }

  async fetchConsole(path, init = {}, legacyFetch = fetch) {
    if (!path.startsWith('/api/')) throw new MobileError('CONSOLE_PATH_INVALID');
    const { origin, headers } = this.#target();
    const signal = AbortSignal.any([this.#closed.signal, init.signal ?? AbortSignal.timeout(20_000)]);
    const send = async (route, options) => {
      try {
        return await (this.managed ? fetch : legacyFetch)(origin + route, {
          ...options, signal, redirect: 'error', headers: { ...options.headers, ...headers, origin },
        });
      } catch (error) {
        if (!this.managed) throw error;
        // A lost write response does not imply that retrying is safe.
        if (options.method === 'POST') throw new MobileError('CONSOLE_WRITE_UNCONFIRMED', 502);
        throw new MobileError('CONSOLE_UNAVAILABLE', 503);
      }
    };
    if (this.managed && path !== lifecycle) {
      const check = await send(lifecycle, { method: 'GET' });
      if (!check.ok) {
        await check.body?.cancel();
        throw new MobileError('CONSOLE_UNAVAILABLE', check.status);
      }
      const info = await check.json().catch(() => null);
      if (!info) throw new MobileError('CONSOLE_UNAVAILABLE', 503);
      if (!this.#deployment || info?.deployment !== this.#deployment) throw new MobileError('CONSOLE_DEPLOYMENT_MISMATCH', 409);
      if (info.ready !== true) throw new MobileError('CONSOLE_NOT_READY', 503);
    }
    return send(path, init);
  }

  async petPort() {
    if (this.#closed.signal.aborted) throw new MobileError('MOBILE_STOPPED', 503);
    if (!this.managed) {
      const port = this.#cfg.petPort ?? 7797;
      if (!validPort(port)) throw new MobileError('INVALID_PET_PORT', 503);
      return port;
    }
    const signal = AbortSignal.timeout(5000);
    const panel = await this.fetchConsole(petState, { signal });
    if (panel.ok) {
      const port = petLink((await panel.json().catch(() => null))?.url);
      if (port) return port;
    } else {
      await panel.body?.cancel();
      // Older API 6 pets may declare public links without a state panel.
      // Consume only a unique /pet link on this Core's active pet.
      if (panel.status === 404 || panel.status === 405) {
        const list = await this.fetchConsole('/api/worlds', { signal });
        if (list.ok) {
          const worlds = (await list.json().catch(() => null))?.worlds;
          const active = Array.isArray(worlds) ? worlds.filter(item => item?.id === 'desktop-pet' && item.status === 'active') : [];
          const links = active.length === 1 && Array.isArray(active[0].links) ? active[0].links : [];
          const ports = new Set(links.map(link => petLink(link?.href)).filter(Boolean));
          if (ports.size === 1) return ports.values().next().value;
        } else await list.body?.cancel();
      }
    }
    throw new MobileError('PET_INSTANCE_UNAVAILABLE', 503);
  }
}
