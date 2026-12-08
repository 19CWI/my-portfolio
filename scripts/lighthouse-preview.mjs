// Lighthouse CI's server: the frontend's enforcing-CSP preview (README › Security headers and
// CSP), the same as `PREVIEW_CSP=… pnpm --filter @portfolio/frontend preview`. It serves the CSP
// from the check-only synth and routes /contact like CloudFront, so Lighthouse reports CSP
// violations as console errors. Needs frontend/dist and infra/cdk.check.out
// (`pnpm turbo run synth:check --filter=@portfolio/infra`).
// Vite runs in this process, so stopping the process (as Lighthouse CI does) stops the server on
// every platform, and no shell is needed for the environment variable.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const frontend = join(root, 'frontend');

process.env.PREVIEW_CSP = execFileSync(
  process.execPath,
  [join(root, 'scripts/csp-coverage.mjs'), 'frontend/dist', 'infra/cdk.check.out', '--print'],
  { cwd: root, encoding: 'utf8' },
).trim();

// Vite is the frontend's dependency, not the root's.
const vitePackage = createRequire(join(frontend, 'package.json')).resolve('vite/package.json');
const { preview } = await import(
  pathToFileURL(join(dirname(vitePackage), 'dist/node/index.js')).href
);
const server = await preview({
  root: frontend,
  preview: { port: 4173, strictPort: true, open: false },
});
server.printUrls();
