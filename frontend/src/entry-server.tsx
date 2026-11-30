import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router';
import { pages } from './content/pages';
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
