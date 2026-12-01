/// <reference types="vitest/config" />
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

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

/**
 * Dev only: serve the repo-level `assets/` folder at `/assets/*`, mirroring the S3 `/assets/` prefix
 * that CloudFront serves in production. The production build never includes these files.
 */
function localMedia(): Plugin {
  return {
    name: 'portfolio-local-media',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/assets', (req, res, next) => {
        const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
        const filePath = normalize(join(MEDIA_DIR, urlPath));
        if (
          !filePath.startsWith(MEDIA_DIR) ||
          !existsSync(filePath) ||
          !statSync(filePath).isFile()
        ) {
          res.statusCode = 404;
          return res.end('Not found');
        }
        res.setHeader(
          'Content-Type',
          MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        );
        createReadStream(filePath).pipe(res).on('error', next);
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
      '/api': 'http://localhost:3000',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
