// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prerenderedRoutes } from '../../vite.config';

/** A small dist: the shell, two prerendered routes (one nested), a hashed asset. */
function fixtureDist(): string {
  const root = mkdtempSync(join(tmpdir(), 'preview-routes-'));
  const files: Record<string, string> = {
    'dist/index.html': '<!doctype html><title>shell</title>',
    'dist/contact/index.html': '<!doctype html><title>contact</title>',
    'dist/blog/post/index.html': '<!doctype html><title>post</title>',
    'dist/static/index-abc.js': 'export {};',
    'dist/static/nested/index.html': '<!doctype html><title>not a route</title>',
  };
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

describe('vite preview serves prerendered routes like CloudFront', () => {
  let server: PreviewServer;
  let origin: string;
  beforeAll(async () => {
    server = await preview({
      root: fixtureDist(),
      configFile: false,
      logLevel: 'silent',
      plugins: [prerenderedRoutes()],
      preview: { port: 0, host: '127.0.0.1' },
    });
    const { port } = server.httpServer.address() as AddressInfo;
    origin = `http://127.0.0.1:${port}`;
  });
  afterAll(() => server?.close());

  const title = async (path: string) => {
    const html = await (await fetch(origin + path)).text();
    return /<title>([^<]*)<\/title>/.exec(html)?.[1];
  };

  it.each([
    ['/contact', 'contact'],
    ['/contact/', 'contact'],
    ['/contact?isolated=1', 'contact'],
    ['/blog/post', 'post'],
    ['/nope', 'shell'],
    ['/CONTACT', 'shell'],
    ['/static/nested', 'shell'],
  ])('%s serves the %s document', async (path, expected) => {
    expect(await title(path)).toBe(expected);
  });

  it('passes files through unchanged', async () => {
    expect(await (await fetch(`${origin}/static/index-abc.js`)).text()).toBe('export {};');
  });
});
