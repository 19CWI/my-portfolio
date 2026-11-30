import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Synthesizing stacks (asset hashing, bundling of BucketDeployment) can be slow.
    testTimeout: 60_000,
  },
});
