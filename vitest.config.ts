import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Unit tests for the plain-Node parts of the main process. They do not start
// Electron or Claude Code; `electron` is replaced by a small stub.
export default defineConfig({
  resolve: { alias: { electron: path.resolve('tests/unit/electron-stub.ts') } },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node', pool: 'forks' },
});
