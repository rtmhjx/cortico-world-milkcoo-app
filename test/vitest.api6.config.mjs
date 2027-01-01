import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load the selected API 6 host without copying fixtures into its source tree.
const host = process.env.COO_TEST_CORTICO_ROOT || fileURLToPath(new URL('../../Cortico/', import.meta.url));
const source = resolve(host, 'src').split(sep).join('/') + '/';
export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  cacheDir: join(tmpdir(), 'milkcoo-vite-' + process.pid),
  resolve: { alias: [
    { find: 'node:sqlite', replacement: fileURLToPath(new URL('./fixtures/native-sqlite.mjs', import.meta.url)) },
    { find: /^cortico\//, replacement: source },
  ] },
  test: {
    include: ['test/api6-fixture.test.ts'],
    setupFiles: ['test/fixtures/loopback-only.mjs'],
    env: { CORTICO_LANGUAGE: 'zh' },
    cache: false,
    pool: 'forks',
    testTimeout: 30_000,
  },
};
