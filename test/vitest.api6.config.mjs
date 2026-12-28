import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run with Vitest from the sibling Cortico checkout. Do not copy files into the host tree.
export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  cacheDir: join(tmpdir(), 'coodock-vite-' + process.pid),
  resolve: { alias: [
    { find: 'node:sqlite', replacement: fileURLToPath(new URL('./fixtures/native-sqlite.mjs', import.meta.url)) },
    { find: /^cortico\//, replacement: fileURLToPath(new URL('../../Cortico/src/', import.meta.url)) },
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
