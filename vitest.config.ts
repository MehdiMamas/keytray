import path from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '~': path.resolve(__dirname),
    },
  },
  test: {
    // plugins/keytray-signin tests use node:test and run in their own CI step
    exclude: [...configDefaults.exclude, 'plugins/**'],
    environment: 'happy-dom',
    setupFiles: ['./tests/setup.ts'],
    coverage: { provider: 'v8', reporter: ['lcov', 'text-summary'] },
  },
});
