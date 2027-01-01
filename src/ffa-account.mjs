import { MobileError } from './store.mjs';

// Registered FFA service name used for both the grant and the audience check.
export const FFA_SERVICE = 'coodock';

export function createMilkCooFfaAccount(hostServices) {
  const capability = hostServices?.get('ffa-hub.login');
  if (!capability) return null;
  let serviceSession = null;
  let revision = 0;

  function invalidate() {
    revision++;
    serviceSession = null;
  }

  async function refresh() {
    const started = revision;
    const identity = await capability.identity();
    if (started !== revision) return { status: 'account_changed' };
    if (identity.status !== 'ready') {
      invalidate();
      return identity;
    }
    const service = await capability.signIn();
    if (started !== revision) return { status: 'account_changed' };
    const session = service.session;
    if (service.status === 'ready' && (session?.audience !== FFA_SERVICE || session.scope !== 'login' ||
        (identity.subject !== undefined && session.subject !== identity.subject) ||
        (identity.issuer !== undefined && session.issuer !== identity.issuer))) {
      invalidate();
      throw new MobileError('FFA_SERVICE_SESSION_MISMATCH', 502);
    }
    serviceSession = service.status === 'ready' ? session : null;
    return { ...identity, serviceStatus: service.status, businessId: serviceSession?.businessId,
      ...(service.accounts ? { businessAccounts: service.accounts } : {}) };
  }

  return {
    canManage: Boolean(capability.interactive), refresh,
    serviceSession: () => serviceSession,
    async control(action, businessId) {
      if (action === 'status') return refresh();
      const owner = capability.interactive;
      if (!owner) throw new MobileError('FFA_HOST_LOGIN_OWNER_REQUIRED', 403);
      if (action === 'begin') return owner.begin();
      if (action === 'complete') {
        const result = await owner.complete();
        if (result.status !== 'ready') return result;
        invalidate();
        return refresh();
      }
      if (action === 'logout') {
        await owner.logout();
        invalidate();
        return { status: 'login_required' };
      }
      if (action === 'choose') {
        await owner.chooseBusinessAccount(businessId);
        invalidate();
        return refresh();
      }
      throw new MobileError('FFA_HOST_LOGIN_ACTION_UNKNOWN', 400);
    },
  };
}
