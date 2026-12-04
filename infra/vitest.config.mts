import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Synthesizing stacks (asset hashing, bundling of BucketDeployment) can be slow.
    testTimeout: 60_000,
    // Suites synthesize the stack in beforeAll. Under turbo's parallel `pnpm check` (frontend build,
    // typecheck and other suites at once) that has exceeded the 10 s default on Windows.
    hookTimeout: 30_000,
  },
});
