// API / integration tests: run against the real Worker and a real local D1 database (wrangler dev).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/api/**/*.test.js'],
    globalSetup: ['test/api/setup.js'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
