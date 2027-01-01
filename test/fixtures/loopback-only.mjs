// Preload for this Node test suite only. The public tests use ephemeral listeners
// and synthetic data, never the user's active Cortico server or a live FFA account.
import net from 'node:net';

const servers = new Set();
const listen = net.Server.prototype.listen;
const connect = net.Socket.prototype.connect;
const loopback = new Set(['127.0.0.1', '::1', 'localhost']);
process.env.MILKCOO_OFFLINE_TEST = '1';

net.Server.prototype.listen = function (...args) {
  if (typeof args[0] === 'object' && args[0] !== null && 'port' in args[0]) {
    args[0] = { ...args[0], host: '127.0.0.1' };
  } else if (typeof args[0] === 'number') {
    if (typeof args[1] === 'string') args[1] = '127.0.0.1';
    else args.splice(1, 0, '127.0.0.1');
  } else {
    throw new Error('Offline fixtures require a numeric TCP port');
  }
  this.once('listening', () => servers.add(this));
  this.once('close', () => servers.delete(this));
  return listen.apply(this, args);
};

net.Socket.prototype.connect = function (...args) {
  const input = Array.isArray(args[0]) ? args[0] : args;
  const options = typeof input[0] === 'object'
    ? input[0] : { port: input[0], host: typeof input[1] === 'string' ? input[1] : 'localhost' };
  if (options?.path || !loopback.has(options?.host || 'localhost') ||
      !Array.from(servers).some(server => server.address()?.port === Number(options.port))) {
    throw new Error('Offline test connections must target this process’s own loopback listeners');
  }
  return connect.apply(this, args);
};
