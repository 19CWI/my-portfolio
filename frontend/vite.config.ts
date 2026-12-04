/// <reference types="vitest/config" />
import { createReadStream, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VARIANT_NAME, variantSources } from './src/lib/imageVariants.ts';

const MEDIA_DIR = resolve(import.meta.dirname, '../assets');
// One .env for the whole monorepo, at the repo root (see .env.example).
const ENV_DIR = resolve(import.meta.dirname, '..');
const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

/** Real path of a regular file inside the media root, or undefined (missing, outside, a link out). */
function resolveMedia(mediaDir: string, urlPath: string): string | undefined {
  try {
    const root = realpathSync(mediaDir);
    const filePath = realpathSync(join(root, urlPath));
    const relativePath = relative(root, filePath);
    if (
      relativePath === '..' ||
      relativePath.startsWith(`..${sep}`) ||
      isAbsolute(relativePath) ||
      !statSync(filePath).isFile()
    ) {
      return undefined;
    }
    return filePath;
  } catch {
    return undefined;
  }
}

/**
 * Dev only: serve the repo-level `assets/` folder at `/assets/*`, mirroring the S3 `/assets/` prefix
 * that CloudFront serves in production. The production build never includes these files.
 */
export function localMedia(mediaDir = MEDIA_DIR): Plugin {
  return {
    name: 'portfolio-local-media',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/assets', (req, res, next) => {
        let urlPath: string;
        try {
          urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
        } catch {
          res.statusCode = 400;
          return res.end('Bad request');
        }

        // Production variants (`a.w960.avif`) are generated at publish time, so in dev a missing
        // variant falls back to its original through the same containment checks.
        const candidates = [
          urlPath,
          ...(VARIANT_NAME.test(urlPath) ? variantSources(urlPath) : []),
        ];
        const filePath = candidates
          .map((candidate) => resolveMedia(mediaDir, candidate))
          .find(Boolean);
        if (!filePath) {
          res.statusCode = 404;
          return res.end('Not found');
        }
        res.setHeader(
          'Content-Type',
          MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        );
        createReadStream(filePath).on('error', next).pipe(res);
      });
    },
  };
}

/**
 * URL paths of prerendered pages: every directory in the build (outside `static/`) that holds an
 * `index.html`. Mirrors `findPrerenderedRoutes` in infra/lib/constructs/static-site.ts, which
 * feeds the CloudFront viewer function (the two packages don't share source).
 */
export function findPrerenderedRoutes(distPath: string): string[] {
  const routes: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || (prefix === '' && entry.name === 'static')) continue;
      const route = `${prefix}/${entry.name}`;
      if (existsSync(join(dir, entry.name, 'index.html'))) routes.push(route);
      walk(join(dir, entry.name), route);
    }
  };
  walk(distPath, '');
  return routes.toSorted();
}

/**
 * The CloudFront viewer function's rewrite for a request path, given the prerendered routes:
 * prerendered routes, with or without trailing slashes, to `/<route>/index.html`; paths with a
 * file extension unchanged; `undefined` for anything else (the SPA shell).
 */
export function prerenderedRewrite(pathname: string, routes: ReadonlySet<string>) {
  if (pathname.split('/').pop()?.includes('.')) return undefined;
  const path = pathname.replace(/(.)\/+$/, '$1');
  return routes.has(path) ? `${path}/index.html` : undefined;
}

/**
 * `vite preview` only: serve prerendered routes the way CloudFront does, so `/contact` gets
 * dist/contact/index.html (no beacon) instead of the SPA shell. Query strings are kept, and
 * ignored for routing, as at CloudFront. Everything else falls through to Vite's SPA fallback.
 */
export function prerenderedRoutes(): Plugin {
  return {
    name: 'portfolio-prerendered-routes',
    configurePreviewServer(server) {
      const dist = resolve(server.config.root, server.config.build.outDir);
      const routes = new Set(existsSync(dist) ? findPrerenderedRoutes(dist) : []);
      server.middlewares.use((req, _res, next) => {
        const url = new URL(req.url ?? '/', 'http://preview.invalid');
        const rewritten = prerenderedRewrite(url.pathname, routes);
        if (rewritten) req.url = rewritten + url.search;
        next();
      });
    },
  };
}

export const CLOUDFLARE_BEACON_SRC = 'https://static.cloudflareinsights.com/beacon.min.js';
const CLOUDFLARE_TOKEN = /^[0-9a-f]{32}$/;

/**
 * Builds only: add the Cloudflare Web Analytics beacon before `</body>` when a site token is set
 * (production releases pass `VITE_CF_ANALYTICS_TOKEN`; dev, CI and validation builds have none).
 * Prerendering copies the whole template, so every page gets the tag.
 *
 * The CSP must allow it: the script origin is in `infra/cdk.json` › `portfolio.csp.scriptOrigins`
 * (synth fails otherwise), and the beacon endpoint `https://cloudflareinsights.com` is in
 * `connectOrigins`. No `integrity` attribute: Cloudflare doesn't version-pin the beacon, so the CSP
 * pins the origin, not the bytes. No `defer` (module scripts are deferred) and no `?token=` URL form.
 */
export function cloudflareAnalytics({ token }: { token?: string }): Plugin {
  return {
    name: 'portfolio-cloudflare-analytics',
    apply: 'build',
    transformIndexHtml() {
      if (!token) return [];
      if (!CLOUDFLARE_TOKEN.test(token)) {
        throw new Error('VITE_CF_ANALYTICS_TOKEN must be the 32-character hex site token.');
      }
      return [
        {
          tag: 'script',
          attrs: {
            type: 'module',
            src: CLOUDFLARE_BEACON_SRC,
            'data-cf-beacon': JSON.stringify({ token }),
          },
          injectTo: 'body',
        },
      ];
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    localMedia(),
    prerenderedRoutes(),
    cloudflareAnalytics({ token: loadEnv(mode, ENV_DIR, 'VITE_').VITE_CF_ANALYTICS_TOKEN }),
  ],
  envDir: ENV_DIR,
  build: {
    // Hashed build output goes under /static/ so it never collides with media under /assets/ in S3.
    assetsDir: 'static',
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3000',
    },
  },
  // Local enforcing-CSP preview only (README › Security headers and CSP).
  preview: {
    headers: process.env.PREVIEW_CSP ? { 'Content-Security-Policy': process.env.PREVIEW_CSP } : {},
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
}));
