import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { swcOptions } from './swc.config.mjs';

// SWC (not oxc) transpiles tests, with the same options as the Lambda bundles, so Nest's
// decorator metadata is emitted. See https://docs.nestjs.com/recipes/swc#vitest
export default defineConfig({
  test: {
    include: ['apps/**/*.spec.ts', 'libs/**/*.spec.ts'],
    environment: 'node',
  },
  plugins: [swc.vite(swcOptions)],
  resolve: {
    alias: {
      '@app/common': resolve(import.meta.dirname, 'libs/common/src'),
    },
  },
});
