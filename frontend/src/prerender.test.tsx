import { act } from 'react';
import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Root } from 'react-dom/client';
import { createBrowserRouter, type DataRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pageSeo } from './content/seo';
import { site } from './content/site';
import { prerenderPage, prerenderPaths, render, splitHead } from './entry-server';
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
    expect(document.head.querySelector('meta[name="author"]')).toHaveAttribute(
      'content',
      site.name,
    );
    // Body markup only: no head tags left inside #root.
    expect(container.querySelector('title, meta')).toBeNull();
  });

  // style-src has no 'unsafe-inline': a prerendered style attribute would be blocked by the CSP.
  it.each(prerenderPaths)('%s has no inline style attributes', async (path) => {
    const { container } = await prerenderInto(path);
    expect(container.querySelectorAll('[style]')).toHaveLength(0);
  });

  // Page copy is ASCII-only ("resume", not the accented spelling). Accented Latin letters decompose
  // (NFD) into a base letter plus a combining mark, so this covers text, attributes, head tags and
  // JSON-LD in one check.
  it.each([...prerenderPaths, '/does-not-exist'])(
    '%s has no accented letters in its rendered copy',
    async (path) => {
      const { html } = await render(path);
      expect(html.normalize('NFD')).not.toMatch(/[\u0300-\u036f]/);
    },
  );

  it('preloads the headshot as AVIF, not the original', async () => {
    await prerenderInto('/about');
    const preloads = Array.from(
      document.head.querySelectorAll('link[rel="preload"][as="image"]'),
      (link) => link.getAttribute('imagesrcset') ?? '',
    );
    expect(preloads.some((srcset) => srcset.includes('.w480.avif 480w'))).toBe(true);
    expect(document.querySelector('link[href="/assets/images/headshot.jpg"]')).toBeNull();
  });

  it('puts Person JSON-LD on /about only', async () => {
    const about = await prerenderInto('/about');
    expect(about.container.querySelector('script[type="application/ld+json"]')).not.toBeNull();
    const contact = await prerenderInto('/contact');
    expect(contact.container.querySelector('script[type="application/ld+json"]')).toBeNull();
  });

  it('disables native contact submission in the prerendered page', async () => {
    const { container } = await prerenderInto('/contact');
    const form = container.querySelector('form')!;
    const controls = [
      ...form.querySelectorAll('input[name], textarea[name], button[type="submit"]'),
    ];

    expect(form).toHaveAttribute('method', 'post');
    expect(controls).toHaveLength(6);
    for (const control of controls) expect(control).toBeDisabled();
    expect([...new FormData(form)]).toEqual([]);
    expect(container.querySelector('noscript')).toHaveTextContent(/enable javascript/i);
  });

  it.each(['button', 'Enter'])(
    'submits the hydrated form via %s without changing the URL',
    async (trigger) => {
      const { container } = await prerenderInto('/contact');
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(Response.json({ ok: true, id: 'abc' }));
      await hydrate('/contact', container);
      const location = window.location.href;
      const user = userEvent.setup();
      const page = within(container);
      const name = page.getByLabelText('Name');
      const submit = page.getByRole('button', { name: 'Send message' });

      expect(name).toBeEnabled();
      expect(submit).toBeEnabled();
      await user.type(name, 'Ada Lovelace');
      await user.type(page.getByLabelText('Email'), 'ada@example.com');
      await user.type(page.getByLabelText('Message'), 'Hello there, this is a test message.');
      if (trigger === 'button') {
        await user.click(submit);
      } else {
        await user.click(name);
        await user.keyboard('{Enter}');
      }

      expect(await page.findByRole('status')).toHaveTextContent('Thanks for reaching out!');
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        '/api/contact',
        expect.objectContaining({ method: 'POST', body: expect.any(String) }),
      );
      expect(window.location.href).toBe(location);
    },
  );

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

describe('prerendered pages and the analytics beacon', () => {
  // dist/index.html as `vite build` writes it with a made-up VITE_CF_ANALYTICS_TOKEN.
  const BEACON =
    '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}"></script>';
  const shell = [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="description" content="Shell description" />',
    '    <title>Shell</title>',
    '    <script type="module" crossorigin src="/static/index-abc.js"></script>',
    '  </head>',
    '  <body>',
    '    <div id="root"></div>',
    `    ${BEACON}`,
    '  </body>',
    '</html>',
    '',
  ].join('\n');

  it('writes the contact page without the beacon and every other page with it', async () => {
    expect(shell).toContain(BEACON);
    const pages = await Promise.all(
      prerenderPaths.map(async (path) => [path, await prerenderPage(shell, path)] as const),
    );
    // Beacon tags per page: one everywhere but the contact page, which keeps its app script.
    expect(
      Object.fromEntries(pages.map(([path, page]) => [path, page.split(BEACON).length - 1])),
    ).toEqual({
      '/about': 1,
      '/experience': 1,
      '/projects': 1,
      '/contact': 0,
    });
    const contact = pages.find(([path]) => path === '/contact')?.[1] ?? '';
    expect(contact).not.toContain('cloudflareinsights');
    expect(contact).toContain('/static/index-abc.js');
    expect(contact).toContain('<div id="root"><');
  });

  it('fails the contact page if anything from the analytics vendor is left', async () => {
    const extra = shell.replace(
      '</head>',
      '<link rel="preconnect" href="https://cloudflareinsights.com" />\n  </head>',
    );
    await expect(prerenderPage(extra, '/contact')).rejects.toThrow(/cloudflareinsights/);
    await expect(prerenderPage(extra, '/about')).resolves.toContain(BEACON);
  });

  it('rejects a template whose beacon could run before the app boots', async () => {
    const appScript =
      '    <script type="module" crossorigin src="/static/index-abc.js"></script>\n';
    const misordered = shell.replace(appScript, '').replace('  </body>', `${appScript}  </body>`);
    await expect(prerenderPage(misordered, '/about')).rejects.toThrow(/after the beacon/);
    const asyncBeacon = shell.replace(
      BEACON,
      BEACON.replace('type="module" ', 'type="module" async '),
    );
    await expect(prerenderPage(asyncBeacon, '/about')).rejects.toThrow(/async/);
  });

  it('rejects a template without the shell placeholders', async () => {
    await expect(
      prerenderPage(shell.replace('<div id="root"></div>', ''), '/about'),
    ).rejects.toThrow(/root/);
  });
});
