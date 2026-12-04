/**
 * Keeps the third-party analytics beacon (Cloudflare Web Analytics, unpinned: no SRI is possible)
 * out of every document that can host the contact form, so it never shares a page with what
 * visitors type there.
 * - prerender writes these pages without the beacon tag (and fails the build if any remains);
 * - in-app links to them are full document loads (`reloadDocument`), so a document that loaded
 *   the beacon never renders them through client-side navigation;
 * - their route reloads itself as its own document if it ever renders where the beacon loaded.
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

/** Whether `doc` loaded the beacon script. */
export function documentHasAnalyticsBeacon(doc: Document): boolean {
  return doc.querySelector('script[src^="https://static.cloudflareinsights.com/"]') !== null;
}
