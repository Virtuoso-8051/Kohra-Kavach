import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Synthesising five stacks with cdk-nag takes a few seconds.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
