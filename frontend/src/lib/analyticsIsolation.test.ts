import { describe, expect, it } from 'vitest';
import {
  UNTRACKED_PATHS,
  bootOrderProblems,
  isUntracked,
  withoutAnalyticsBeacon,
} from './analyticsIsolation';

/** The tag exactly as `vite build` emits it for a made-up token (Vite HTML-escapes the JSON). */
const BEACON_TAG =
  '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}"></script>';
const page = (beacon: string) =>
  `<!doctype html>\n<html lang="en">\n  <head>\n    <title>Contact</title>\n  </head>\n  <body>\n    <div id="root"><form></form></div>\n${beacon}\n  </body>\n</html>\n`;

const APP = '<script type="module" crossorigin src="/static/index-abc.js"></script>';
const doc = (head: string, body: string) =>
  `<html><head><script>theme()</script>${head}</head><body><div id="root"></div>${body}</body></html>`;

describe('analytics isolation', () => {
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

  describe('boot order', () => {
    it('accepts the app module before a deferred module beacon, or no beacon at all', () => {
      expect(bootOrderProblems(doc(APP, BEACON_TAG))).toEqual([]);
      expect(bootOrderProblems(doc(APP, ''))).toEqual([]);
    });

    it('rejects a beacon that can run before the app captures the document', () => {
      expect(bootOrderProblems(doc(BEACON_TAG, APP))).toEqual([
        'the app module script /static/index-abc.js comes after the beacon',
      ]);
      expect(
        bootOrderProblems(doc(APP, BEACON_TAG.replace('type="module" ', 'type="module" async '))),
      ).toEqual(['the beacon script is async']);
      expect(bootOrderProblems(doc(APP, BEACON_TAG.replace('type="module" ', '')))).toEqual([
        'the beacon script is not type="module"',
      ]);
      expect(
        bootOrderProblems(doc(APP.replace('crossorigin', 'async crossorigin'), BEACON_TAG)),
      ).toEqual(['the app module script /static/index-abc.js is async']);
      expect(bootOrderProblems(doc('', BEACON_TAG))).toEqual([
        'no app module script precedes the beacon',
      ]);
      expect(bootOrderProblems(doc(APP, BEACON_TAG + BEACON_TAG))).toEqual(['2 beacon scripts']);
    });
  });
});
