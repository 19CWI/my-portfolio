import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localMedia } from '../../vite.config';

describe('development media server', () => {
  let fixtureDir: string;
  let vite: ViteDevServer;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    fixtureDir = await mkdtemp(join(tmpdir(), 'portfolio-media-'));
    const mediaDir = join(fixtureDir, 'assets');
    const siblingDir = join(fixtureDir, 'assets-extra');
    await mkdir(join(mediaDir, 'directory'), { recursive: true });
    await mkdir(siblingDir);
    await writeFile(join(mediaDir, 'sample.pdf'), 'sample résumé');
    await writeFile(join(mediaDir, 'sample.svg'), '<svg/>');
    await writeFile(join(mediaDir, 'photo.jpg'), 'jpeg bytes');
    await writeFile(join(siblingDir, 'outside.jpg'), 'outside jpeg');
    await writeFile(join(siblingDir, 'outside.svg'), '<svg>outside</svg>');
    // Windows junctions do not require developer mode or elevated privileges.
    await symlink(
      siblingDir,
      join(mediaDir, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    vite = await createViteServer({
      configFile: false,
      root: fixtureDir,
      plugins: [localMedia(mediaDir)],
      server: { middlewareMode: true, ws: false },
    });
    server = createServer(vite.middlewares);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    await vite?.close();
    if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true });
  });

  it.each([
    ['sample.pdf', 'application/pdf', 'sample résumé'],
    ['sample.svg', 'image/svg+xml', '<svg/>'],
  ])('serves the in-root file %s with its media type', async (path, mediaType, body) => {
    const response = await fetch(`${origin}/assets/${path}?v=1`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(mediaType);
    expect(await response.text()).toBe(body);
  });

  it('serves the original for a variant that only exists in production', async () => {
    const response = await fetch(`${origin}/assets/photo.w960.avif`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(await response.text()).toBe('jpeg bytes');
  });

  it.each([
    'missing.svg',
    'directory',
    '..%2Fassets-extra%2Foutside.svg',
    'linked/outside.svg',
    'photo.w960.gif',
    'missing.w960.avif',
    'linked/outside.w960.jpg',
  ])('returns 404 for unavailable media at %s', async (path) => {
    const response = await fetch(`${origin}/assets/${path}`);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not found');
  });

  it('returns a client error for malformed URL encoding', async () => {
    const response = await fetch(`${origin}/assets/%ZZ.svg`);
    expect(response.status).toBe(400);
    await response.text();
  });
});
