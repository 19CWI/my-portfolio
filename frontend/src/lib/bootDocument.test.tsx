import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Imports the app fresh, as a page load would: boot captures the document as it is now. */
async function boot() {
  vi.resetModules();
  const bootDocument = await import('./bootDocument');
  const documentNavigation = await import('./documentNavigation');
  const { renderRoute } = await import('../test/renderRoute');
  return { ...bootDocument, documentNavigation, renderRoute };
}

function addBeacon() {
  const script = document.createElement('script');
  script.type = 'module';
  script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
  document.body.append(script);
  return script;
}

describe('contact isolation decided from the document as it booted', () => {
  afterEach(() => {
    document.querySelectorAll('script[src]').forEach((script) => script.remove());
  });

  it('keeps blocking the form after the beacon tag is removed post-boot', async () => {
    const beacon = addBeacon();
    const { BEACON_LOADED_AT_BOOT, documentNavigation, renderRoute } = await boot();
    expect(BEACON_LOADED_AT_BOOT).toBe(true);

    // Code that ran after boot removes the evidence before the route renders.
    beacon.remove();
    expect(document.querySelector('script[src*="cloudflareinsights"]')).toBeNull();

    const load = vi.spyOn(documentNavigation, 'loadDocument').mockImplementation(() => {});
    renderRoute('/CONTACT');
    await waitFor(() => expect(load).toHaveBeenCalledWith('/contact?isolated=1'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /send/i })).not.toBeInTheDocument();
  });

  it('renders the form in a document that booted without the beacon', async () => {
    const { BEACON_LOADED_AT_BOOT, documentNavigation, renderRoute } = await boot();
    expect(BEACON_LOADED_AT_BOOT).toBe(false);
    const load = vi.spyOn(documentNavigation, 'loadDocument').mockImplementation(() => {});
    renderRoute('/contact');
    expect((await screen.findAllByRole('textbox')).length).toBeGreaterThan(0);
    expect(load).not.toHaveBeenCalled();
  });
});

describe('contact isolation reloads at most once', () => {
  afterEach(() => {
    document.querySelectorAll('script[src]').forEach((script) => script.remove());
    vi.unstubAllEnvs();
  });

  it('reloads with the marker on the first boot with the beacon', async () => {
    addBeacon();
    const { documentNavigation, renderRoute } = await boot();
    const load = vi.spyOn(documentNavigation, 'loadDocument').mockImplementation(() => {});
    renderRoute('/contact');
    await waitFor(() => expect(load).toHaveBeenCalledWith('/contact?isolated=1'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('stops after one reload when the marked document still has the beacon', async () => {
    addBeacon();
    const { documentNavigation, renderRoute } = await boot();
    const load = vi.spyOn(documentNavigation, 'loadDocument').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderRoute('/contact?isolated=1');
    expect(await screen.findByText(/couldn.t be isolated/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open the contact form/i })).toHaveAttribute(
      'href',
      '/contact',
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  });

  it.each(['/contact', '/contact?isolated=1'])(
    'renders the form at %s in a document that booted without the beacon',
    async (url) => {
      vi.stubEnv('VITE_SITE_URL', 'https://site.invalid');
      const { documentNavigation, renderRoute } = await boot();
      const load = vi.spyOn(documentNavigation, 'loadDocument').mockImplementation(() => {});
      renderRoute(url);
      expect((await screen.findAllByRole('textbox')).length).toBeGreaterThan(0);
      expect(load).not.toHaveBeenCalled();
      // The marker never reaches the canonical link.
      const canonical = document.head.querySelector('link[rel="canonical"]');
      expect(canonical).toHaveAttribute('href', 'https://site.invalid/contact');
    },
  );
});
