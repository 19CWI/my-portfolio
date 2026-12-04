import { afterEach, describe, expect, it } from 'vitest';
import {
  UNTRACKED_PATHS,
  documentHasAnalyticsBeacon,
  isUntracked,
  withoutAnalyticsBeacon,
} from './analyticsIsolation';

/** The tag exactly as `vite build` emits it for a made-up token (Vite HTML-escapes the JSON). */
const BEACON_TAG =
  '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}"></script>';
const page = (beacon: string) =>
  `<!doctype html>\n<html lang="en">\n  <head>\n    <title>Contact</title>\n  </head>\n  <body>\n    <div id="root"><form></form></div>\n${beacon}\n  </body>\n</html>\n`;

describe('analytics isolation', () => {
  afterEach(() => {
    document.querySelectorAll('script[src]').forEach((script) => script.remove());
  });

  it('keeps the contact page untracked', () => {
    expect(UNTRACKED_PATHS).toEqual(['/contact']);
    expect(isUntracked('/contact')).toBe(true);
    expect(isUntracked('/about')).toBe(false);
  });

  it('strips exactly the injected beacon tag from a page', () => {
    expect(withoutAnalyticsBeacon(page(`    ${BEACON_TAG}`))).toBe(page('').replace('\n\n', '\n'));
    expect(withoutAnalyticsBeacon(page(''))).toBe(page(''));
  });

  it('fails when anything from the analytics vendor survives', () => {
    const reordered =
      '<script data-cf-beacon="{}" type="module" src="https://static.cloudflareinsights.com/beacon.min.js"></script>';
    expect(() => withoutAnalyticsBeacon(page(reordered))).toThrow(/cloudflareinsights/);
    expect(() =>
      withoutAnalyticsBeacon(
        page(`${BEACON_TAG}<link rel="preconnect" href="https://cloudflareinsights.com">`),
      ),
    ).toThrow(/cloudflareinsights/);
  });

  it('detects a document that loaded the beacon', () => {
    expect(documentHasAnalyticsBeacon(document)).toBe(false);
    const script = document.createElement('script');
    script.type = 'module';
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    document.body.append(script);
    expect(documentHasAnalyticsBeacon(document)).toBe(true);
  });
});
