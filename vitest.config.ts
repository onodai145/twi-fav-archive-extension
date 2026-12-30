import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['extension/tests/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['extension/tests/helpers/setup-idb.ts'],
  },
});
