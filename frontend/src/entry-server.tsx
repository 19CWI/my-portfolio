import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router';
import { pages } from './content/pages';
import { bootOrderProblems, isUntracked, withoutAnalyticsBeacon } from './lib/analyticsIsolation';
import { routes } from './router';

/**
 * Build-time server entry (bundled by `vite build --ssr`, run by `scripts/prerender.mjs`).
 * Not shipped to the browser.
 */
export { SITE_URL } from './lib/siteUrl';

/** Content routes that get a prerendered `/<route>/index.html`. */
export const prerenderPaths: string[] = pages.map((page) => page.path);

const handler = createStaticHandler(routes);

export interface RenderResult {
  /** App markup for `#root`, with React's hoisted `<title>`/`<meta>`/`<link>` tags prepended. */
  html: string;
  status: number;
}

/** Renders one route to HTML. Must render the same tree as `main.tsx` so hydration matches. */
export async function render(path: string): Promise<RenderResult> {
  const context = await handler.query(new Request(new URL(path, 'http://localhost')));
  if (context instanceof Response) {
    throw new Error(`Cannot prerender ${path}: route responded with ${context.status}`);
  }
  const router = createStaticRouter(handler.dataRoutes, context);
  const html = renderToString(
    <StrictMode>
      {/* No loaders, so no hydration data (and no inline script) is needed. */}
      <StaticRouterProvider router={router} context={context} hydrate={false} />
    </StrictMode>,
  );
  return { html, status: context.statusCode };
}

/**
 * Splits React's output for a non-document root: hoistable head tags are emitted first, followed
 * by the body markup.
 */
export function splitHead(html: string): { head: string; body: string } {
  const match = /^(?:<title\b[^>]*>[^<]*<\/title>|<(?:meta|link)\b[^>]*\/?>)*/.exec(html);
  const head = match?.[0] ?? '';
  return { head, body: html.slice(head.length) };
}

const SHELL_TITLE = /<title>[^<]*<\/title>\s*/;
const SHELL_DESCRIPTION = /<meta name="description"[^>]*>\s*/;
const EMPTY_ROOT = '<div id="root"></div>';

/**
 * The prerendered document for `path`, built from the SPA shell `template` (dist/index.html): page
 * head tags replace the shell's generic title and description, keeping the inline theme script and
 * Vite's stylesheet/module tags exactly as built, and the rendered markup fills #root. Untracked
 * pages (the contact form) are written without the analytics beacon; anything else from the vendor
 * left on them throws, failing the build (lib/analyticsIsolation.ts).
 */
export async function prerenderPage(template: string, path: string): Promise<string> {
  for (const [what, pattern] of [
    ['<title>', SHELL_TITLE],
    ['meta description', SHELL_DESCRIPTION],
    [EMPTY_ROOT, EMPTY_ROOT],
  ] as const) {
    if (!template.match(pattern)) throw new Error(`prerender: the template has no ${what}`);
  }
  // The shell (and so every tracked page) must run the app before the beacon (lib/bootDocument.ts).
  const order = bootOrderProblems(template);
  if (order.length > 0) throw new Error(`prerender: unsafe script order: ${order.join('; ')}`);
  const { html, status } = await render(path);
  if (status !== 200) throw new Error(`prerender: ${path} rendered with status ${status}`);
  const { head, body } = splitHead(html);
  if (!head.includes('<title>')) throw new Error(`prerender: ${path} rendered no <title>`);

  const page = template
    .replace(SHELL_DESCRIPTION, '')
    .replace(SHELL_TITLE, () => `${head}\n    `)
    .replace(EMPTY_ROOT, () => `<div id="root">${body}</div>`);
  return isUntracked(path) ? withoutAnalyticsBeacon(page) : page;
}
