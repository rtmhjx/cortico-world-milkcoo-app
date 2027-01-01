import { createMilkCooFfaAccount, FFA_SERVICE } from './ffa-account.mjs';
import { createFfaHostLogin } from './ffa-host-login.mjs';
import { ffaTransport } from './ffa-transport.mjs';
import { MobileError } from './store.mjs';

const sessionKey = 'MILKCOO_FFA_HOST_SESSION';
const worldId = 'milkcoo-app';

export function createStandaloneFfaAccount(context, fetchImpl = fetch) {
  if (typeof context.secret !== 'function' || typeof context.storeSecret !== 'function') return null;

  const authority = createFfaHostLogin({
    issuer: 'https://ffahub.net',
    worlds: { [worldId]: FFA_SERVICE },
    interactiveWorld: worldId,
    hostLabel: 'Tina · 奶coo',
    fetcher: (url, options) => fetchImpl(ffaTransport(url), options),
    credentialStore: {
      load() {
        const saved = context.secret(sessionKey);
        if (!saved || saved === 'none') return null;
        try { return JSON.parse(Buffer.from(saved, 'base64url').toString('utf8')); }
        catch { return null; }
      },
      save(session) {
        const encoded = session ? Buffer.from(JSON.stringify(session)).toString('base64url') : 'none';
        try {
          context.storeSecret(sessionKey, encoded);
          if (context.secret(sessionKey) !== encoded) throw new Error();
        } catch {
          throw new MobileError('FFA_HOST_SECRET_STORAGE_UNAVAILABLE', 503);
        }
      },
    },
  });
  const account = createMilkCooFfaAccount(authority.forWorld(worldId));
  return {
    ...account,
    async control(action, businessId) {
      const result = await account.control(action, businessId);
      return action === 'begin'
        ? { ...result, authorizationUrl: ffaTransport(result.authorizationUrl) }
        : result;
    },
  };
}
