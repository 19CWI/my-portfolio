#!/usr/bin/env node
/**
 * Postbuild static prerendering (SSG). Runs after `vite build` (client → dist/) and
 * `vite build --ssr` (server entry → dist-ssr/, never deployed):
 *   - dist/<route>/index.html for every content route: rendered markup in #root, page head tags
 *     (title, description, canonical, Open Graph, Twitter) in <head>; same hashed CSS/JS as the shell
 *   - dist/index.html stays the generic SPA shell (unknown routes; client-rendered)
 *   - with VITE_SITE_URL: dist/sitemap.xml and a `Sitemap:` line in dist/robots.txt
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const distDir = join(root, 'dist');
const ssrDir = join(root, 'dist-ssr');

const { render, splitHead, prerenderPaths, SITE_URL } = await import(
  pathToFileURL(join(ssrDir, 'entry-server.js')).href
);

const template = await readFile(join(distDir, 'index.html'), 'utf8');
const SHELL_TITLE = /<title>[^<]*<\/title>\s*/;
const SHELL_DESCRIPTION = /<meta name="description"[^>]*>\s*/;
const EMPTY_ROOT = '<div id="root"></div>';
for (const [what, pattern] of [
  ['<title>', SHELL_TITLE],
  ['meta description', SHELL_DESCRIPTION],
  [EMPTY_ROOT, EMPTY_ROOT],
]) {
  if (!template.match(pattern)) throw new Error(`prerender: dist/index.html has no ${what}`);
}

for (const path of prerenderPaths) {
  const { html, status } = await render(path);
  if (status !== 200) throw new Error(`prerender: ${path} rendered with status ${status}`);
  const { head, body } = splitHead(html);
  if (!head.includes('<title>')) throw new Error(`prerender: ${path} rendered no <title>`);

  // Page tags replace the shell's generic title/description, keeping the inline theme script and
  // Vite's stylesheet/module tags exactly as built.
  const page = template
    .replace(SHELL_DESCRIPTION, '')
    .replace(SHELL_TITLE, () => `${head}\n    `)
    .replace(EMPTY_ROOT, () => `<div id="root">${body}</div>`);

  const file = join(distDir, path.replace(/^\/+/, ''), 'index.html');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, page);
  console.log(`prerender: ${path} → ${file.slice(root.length + 1).replaceAll('\\', '/')}`);
}

const robotsFile = join(distDir, 'robots.txt');
if (SITE_URL) {
  const urls = prerenderPaths
    .map((path) => `  <url><loc>${escapeXml(`${SITE_URL}${path}`)}</loc></url>`)
    .join('\n');
  await writeFile(
    join(distDir, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
  );
  const robots = (await readFile(robotsFile, 'utf8')).trimEnd();
  await writeFile(robotsFile, `${robots}\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  console.log(`prerender: sitemap.xml for ${SITE_URL}`);
} else {
  console.log(
    'prerender: VITE_SITE_URL is not set: skipping sitemap.xml, canonical links and og:url.',
  );
}

// The server bundle is only a build tool: never leave it next to deployable output.
await rm(ssrDir, { recursive: true, force: true });

function escapeXml(value) {
  return value.replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c],
  );
}
