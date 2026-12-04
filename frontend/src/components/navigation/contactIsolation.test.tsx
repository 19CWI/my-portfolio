import { createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prerenderPaths } from '../../entry-server';
import { UNTRACKED_PATHS } from '../../lib/analyticsIsolation';
import * as documentNavigation from '../../lib/documentNavigation';
import { renderRoute } from '../../test/renderRoute';

/**
 * Clicks `link` and reports whether the router intercepted it (called preventDefault). A link the
 * router leaves alone is a full document load in a browser. A window listener cancels the default
 * afterwards, because jsdom doesn't implement document navigation.
 */
function intercepted(link: HTMLElement): boolean {
  let prevented = false;
  const record = (event: Event) => {
    prevented = event.defaultPrevented;
    event.preventDefault();
  };
  window.addEventListener('click', record);
  try {
    fireEvent(link, createEvent.click(link, { button: 0 }));
  } finally {
    window.removeEventListener('click', record);
  }
  return prevented;
}

const linksTo = (container: HTMLElement, path: string) =>
  [...container.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(
    (a) => new URL(a.href, 'https://site.invalid').pathname === path,
  );

describe('contact page isolation from analytics', () => {
  it('opens Contact from the navigation as a full document load', async () => {
    const { router } = renderRoute('/about');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const contactLinks = within(nav).getAllByRole('link', { name: 'Contact', hidden: true });
    expect(contactLinks).toHaveLength(2); // desktop row and mobile menu
    for (const link of contactLinks) {
      expect(intercepted(link)).toBe(false);
      expect(router.state.location.pathname).toBe('/about');
    }
    // Other pages stay client-side.
    expect(intercepted(within(nav).getAllByRole('link', { name: 'Projects' })[0])).toBe(true);
  });

  it.each(prerenderPaths)('no link on %s reaches an untracked page client-side', async (path) => {
    const { container } = renderRoute(path);
    await screen.findByRole('navigation', { name: 'Primary' });
    for (const untracked of UNTRACKED_PATHS) {
      const links = linksTo(container, untracked);
      expect(links.length).toBeGreaterThan(0);
      const clientSide = links.filter(intercepted).map((link) => link.outerHTML);
      expect(clientSide).toEqual([]);
    }
  });
});

describe('contact route inside a document that loaded the beacon', () => {
  let beacon: HTMLScriptElement;
  beforeEach(() => {
    beacon = document.createElement('script');
    beacon.type = 'module';
    beacon.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    document.body.append(beacon);
  });
  afterEach(() => beacon.remove());

  it('reloads /contact as its own document instead of rendering the form', async () => {
    const load = vi.spyOn(documentNavigation, 'loadDocument').mockImplementation(() => {});
    renderRoute('/CONTACT');
    await waitFor(() => expect(load).toHaveBeenCalledWith('/contact'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /send/i })).not.toBeInTheDocument();
  });
});
