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
    await waitFor(() => expect(load).toHaveBeenCalledWith('/contact'));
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
