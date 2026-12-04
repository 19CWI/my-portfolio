/**
 * Keeps the third-party analytics beacon (Cloudflare Web Analytics, unpinned: no SRI is possible)
 * out of every document that can host the contact form, so it never shares a page with what
 * visitors type there.
 * - prerender writes these pages without the beacon tag (and fails the build if any remains);
 * - in-app links to them are full document loads (`reloadDocument`), so a document that loaded
 *   the beacon never renders them through client-side navigation;
 * - their route reloads itself as its own document if the document booted with the beacon
 *   (lib/bootDocument.ts, captured before the beacon's code can run).
 * The cost: these pages, and pages visited after them in the same document, aren't counted.
 */
export const UNTRACKED_PATHS: readonly string[] = ['/contact'];

export const isUntracked = (path: string): boolean => UNTRACKED_PATHS.includes(path);

/** The beacon tag exactly as `vite build` injects it (frontend/vite.config.ts › cloudflareAnalytics). */
const BEACON_TAG =
  /\s*<script type="module" src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js" data-cf-beacon="[^"<>]*"><\/script>/g;

/** `html` without the injected beacon tag; throws if anything from the vendor remains. */
export function withoutAnalyticsBeacon(html: string): string {
  const stripped = html.replace(BEACON_TAG, '');
  if (stripped.includes('cloudflareinsights')) {
    throw new Error(
      'An untracked page still references cloudflareinsights after stripping the beacon.',
    );
  }
  return stripped;
}

/** The beacon's script element, by its vendor origin. */
export const ANALYTICS_BEACON_SELECTOR = 'script[src^="https://static.cloudflareinsights.com/"]';

const SCRIPT_TAG = /<script\b([^>]*)>/g;
const srcOf = (attrs: string) => /\bsrc="([^"]*)"/.exec(attrs)?.[1];
/** Attribute names only: quoted values (the beacon's JSON) can't fake an `async`. */
const hasAttr = (attrs: string, name: string) =>
  attrs
    .replace(/"[^"]*"/g, '""')
    .split(/[\s=]+/)
    .includes(name);

/**
 * Why the app might not capture `BEACON_LOADED_AT_BOOT` before the beacon's code runs in `html`:
 * every app module script must come before the beacon, and neither may be async (a non-async
 * module script runs after parsing, in document order). Empty when there's no beacon.
 */
export function bootOrderProblems(html: string): string[] {
  const scripts = [...html.matchAll(SCRIPT_TAG)].map(([, attrs]) => ({ attrs, src: srcOf(attrs) }));
  const beacons = scripts.filter(({ src }) =>
    src?.startsWith('https://static.cloudflareinsights.com/'),
  );
  if (beacons.length === 0) return [];
  if (beacons.length > 1) return [`${beacons.length} beacon scripts`];
  const [beacon] = beacons;
  const beaconAt = scripts.indexOf(beacon);
  const problems: string[] = [];
  if (!/\btype="module"/.test(beacon.attrs))
    problems.push('the beacon script is not type="module"');
  if (hasAttr(beacon.attrs, 'async')) problems.push('the beacon script is async');
  const apps = scripts.filter((s) => s !== beacon && s.src && /\btype="module"/.test(s.attrs));
  if (apps.length === 0) {
    problems.push('no app module script precedes the beacon');
  }
  for (const app of apps) {
    if (scripts.indexOf(app) > beaconAt) {
      problems.push(`the app module script ${app.src} comes after the beacon`);
    }
    if (hasAttr(app.attrs, 'async')) problems.push(`the app module script ${app.src} is async`);
  }
  return problems;
}
