import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@simple-sync-kit/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@simple-sync-kit/node': path.resolve(rootDir, 'packages/node/src/index.ts'),
      '@simple-sync-kit/worker': path.resolve(rootDir, 'packages/worker/src/index.ts'),
      '@simple-sync-kit/react-headless': path.resolve(rootDir, 'packages/react-headless/src/index.ts'),
      '@simple-sync-kit/react-ui': path.resolve(rootDir, 'packages/react-ui/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx}', 'packages/*/tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 30000,
  },
});
