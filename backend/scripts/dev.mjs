// Local dev server: rolldown (+ SWC) rebuilds an app's bundle on change and restarts it.
// Usage: node scripts/dev.mjs [app=contact]
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { watch } from 'rolldown';
import configs from '../rolldown.config.mjs';

// Optional repo-root .env (see .env.example), inherited by the app process. Shell variables win.
const envFile = resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const app = process.argv[2] ?? 'contact';
const config = configs.find(
  (c) => c.output.dir === resolve(import.meta.dirname, '../dist/apps', app),
);
if (!config) {
  console.error(`Unknown app "${app}" (expected a directory in apps/)`);
  process.exit(1);
}

let child;
const restart = () => {
  child?.kill();
  child = spawn(process.execPath, ['--enable-source-maps', resolve(config.output.dir, 'main.js')], {
    stdio: 'inherit',
  });
};

const watcher = watch({ ...config, output: { ...config.output, sourcemap: true } });
watcher.on('event', (event) => {
  if (event.code === 'BUNDLE_END') {
    void event.result.close();
    console.log(`[dev] built ${app} in ${event.duration} ms`);
    restart();
  } else if (event.code === 'ERROR') {
    void event.result?.close();
    console.error('[dev] build failed:', event.error.message ?? event.error);
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child?.kill();
    void watcher.close().then(() => process.exit(0));
  });
}
