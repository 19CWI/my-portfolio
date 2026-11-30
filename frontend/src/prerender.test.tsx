import { act } from 'react';
import type { Root } from 'react-dom/client';
import { createBrowserRouter, type DataRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pageSeo } from './content/seo';
import { site } from './content/site';
import { prerenderPaths, render, splitHead } from './entry-server';
import { THEME_STORAGE_KEY } from './lib/theme';
import { mount } from './mount';
import { routes } from './router';

/*
 * Mirrors scripts/prerender.mjs: render each content route on the "server", load the result into
 * the jsdom document, then hydrate it with the real client entry and assert React reports nothing.
 */
const H1: Record<string, string> = {
  '/about': `About ${site.name}`,
  '/experience': 'Work Experience',
  '/projects': 'Personal Projects',
  '/contact': 'Contact',
};

beforeAll(() => {
  // Using React's act() directly (not via Testing Library's render).
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | undefined;
let router: DataRouter | undefined;

afterEach(() => {
  act(() => root?.unmount());
  router?.dispose();
  root = router = undefined;
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

async function prerenderInto(path: string) {
  const { html, status } = await render(path);
  const { head, body } = splitHead(html);
  document.head.innerHTML = head;
  document.body.innerHTML = `<div id="root">${body}</div>`;
  return { status, container: document.getElementById('root')! };
}

async function hydrate(url: string, container: HTMLElement) {
  window.history.replaceState(null, '', url);
  const consoleError = vi.spyOn(console, 'error');
  const consoleWarn = vi.spyOn(console, 'warn');
  const onRecoverableError = vi.fn();
  router = createBrowserRouter(routes);
  await act(async () => {
    root = mount(container, router!, { onRecoverableError });
  });
  return { consoleError, consoleWarn, onRecoverableError };
}

describe('prerendering', () => {
  it('covers every content route', () => {
    expect(prerenderPaths.toSorted()).toEqual(Object.keys(pageSeo).toSorted());
  });

  it.each(prerenderPaths)('%s renders its h1, title and description', async (path) => {
    const { status, container } = await prerenderInto(path);
    const seo = pageSeo[path as keyof typeof pageSeo];

    expect(status).toBe(200);
    expect(container.querySelector('h1')?.textContent).toBe(H1[path]);
    expect(document.head.querySelector('title')?.textContent).toBe(`${seo.title} | ${site.name}`);
    expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute(
      'content',
      seo.description,
    );
    // Body markup only: no head tags left inside #root.
    expect(container.querySelector('title, meta')).toBeNull();
  });

  it('puts Person JSON-LD on /about only', async () => {
    const about = await prerenderInto('/about');
    expect(about.container.querySelector('script[type="application/ld+json"]')).not.toBeNull();
    const contact = await prerenderInto('/contact');
    expect(contact.container.querySelector('script[type="application/ld+json"]')).toBeNull();
  });

  it.each(prerenderPaths)('%s hydrates without errors or warnings', async (path) => {
    const { container } = await prerenderInto(path);
    const h1 = container.querySelector('h1');
    const { consoleError, consoleWarn, onRecoverableError } = await hydrate(path, container);

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
    // Hydrated in place (a mismatch would have re-created the DOM) and head tags adopted, not duplicated.
    expect(container.querySelector('h1')).toBe(h1);
    expect(document.head.querySelectorAll('title')).toHaveLength(1);
    expect(document.head.querySelectorAll('meta[name="description"]')).toHaveLength(1);
  });

  it('hydrates a deep link with a hash and a stored dark theme without mismatches', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    const { container } = await prerenderInto('/experience');
    const section = container.querySelector('section[id]')!.id;
    const { consoleError, onRecoverableError } = await hydrate(`/experience#${section}`, container);

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    // After hydration the client state applies.
    expect(container.querySelector('button[aria-label="Dark theme"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('client-renders the empty SPA shell', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const container = document.getElementById('root')!;
    const { consoleError } = await hydrate('/does-not-exist', container);
    expect(container.querySelector('h1')?.textContent).toBe('Page not found');
    expect(consoleError).not.toHaveBeenCalled();
  });
});
