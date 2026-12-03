/// <reference types="vitest/config" />
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VARIANT_NAME, variantSources } from './src/lib/imageVariants.ts';

const MEDIA_DIR = resolve(import.meta.dirname, '../assets');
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

export default defineConfig({
  plugins: [react(), tailwindcss(), localMedia()],
  // One .env for the whole monorepo, at the repo root (see .env.example).
  envDir: resolve(import.meta.dirname, '..'),
  build: {
    // Hashed build output goes under /static/ so it never collides with media under /assets/ in S3.
    assetsDir: 'static',
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3000',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
