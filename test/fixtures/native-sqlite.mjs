// Vite 5 strips the Node scheme from new built-ins. Use the actual Node 24 implementation.
import { createRequire } from 'node:module';
export const { DatabaseSync, backup } = createRequire(import.meta.url)('node:sqlite');
