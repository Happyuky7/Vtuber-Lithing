import { defineConfig } from 'vitest/config';

// Pure-logic tests of the app (tests/**/*.test.ts). Node environment: tests that need
// localStorage install the small in-memory one from tests/helpers.ts.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    restoreMocks: true,
    unstubGlobals: true
  }
});
