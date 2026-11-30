// Builds every app in apps/ into a single CommonJS file, dist/apps/<app>/main.js, with ALL
// dependencies inlined, so each Lambda ships one file (fast cold starts, no node_modules).
// SWC compiles the TypeScript (decorator metadata for Nest DI); rolldown only resolves and bundles.
import { readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'rolldown';
import swc from 'unplugin-swc';
import { swcOptions } from './swc.config.mjs';

const root = import.meta.dirname;
const apps = readdirSync(resolve(root, 'apps'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

// Start from an empty dist/ so removed apps or stale files never ship.
rmSync(resolve(root, 'dist'), { recursive: true, force: true });

// Optional Nest peer deps that are only required lazily (inside try/catch) when installed.
const lazyImports = [
  /^@nestjs\/microservices(\/.*)?$/,
  /^@nestjs\/websockets(\/.*)?$/,
  /^class-validator$/,
  /^class-transformer(\/.*)?$/,
];

export default defineConfig(
  apps.map((app) => ({
    input: { main: resolve(root, 'apps', app, 'src/main.ts') },
    platform: 'node',
    external: lazyImports,
    resolve: {
      alias: { '@app/common': resolve(root, 'libs/common/src') },
    },
    plugins: [swc.rolldown({ ...swcOptions, tsconfigFile: false })],
    output: {
      dir: resolve(root, 'dist/apps', app),
      format: 'cjs',
      entryFileNames: '[name].js',
      // AWS SDK uses dynamic imports: emit one file instead of numbered chunks.
      codeSplitting: false,
      minify: false,
    },
  })),
);
