/**
 * Canonical site origin, from `VITE_SITE_URL` at build time (e.g. `https://example.com`).
 * Unset (no domain yet) or invalid: `undefined`, and canonical links, absolute `og:url` and the
 * sitemap are omitted (see `scripts/prerender.mjs`).
 */
export function parseSiteUrl(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

// Read once at build time: changing VITE_SITE_URL changes the build's digest.
export const SITE_URL = parseSiteUrl(import.meta.env.VITE_SITE_URL);

/** Absolute URL for a site path, or `undefined` when no site URL is configured. */
export function absoluteUrl(path: string, siteUrl: string | undefined = SITE_URL) {
  if (!siteUrl) return undefined;
  return `${siteUrl}/${path.replace(/^\/+/, '')}`;
}
