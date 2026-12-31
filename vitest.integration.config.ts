import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

/**
 * Tests that need a real PostgreSQL. Kept apart from the pure domain tests so
 * those stay instant and need no setup.
 */
export default defineConfig({
  // Next.js compiles the pages itself; here Vite has to.
  oxc: { jsx: { runtime: 'automatic' } },
  css: { postcss: { plugins: [] } },
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    globalSetup: ['tests/integration/global-setup.ts'],
    setupFiles: ['tests/integration/setup.ts'],
    // Every file shares one database, so files must not run side by side.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
