import { absoluteUrl } from './siteUrl';

/**
 * Resolves a media path (relative to the S3 `/assets/` prefix) to a URL.
 * In production CloudFront serves `/assets/*` from the same origin as the site; in dev the Vite
 * server serves the repo-level `assets/` folder at the same path.
 * Set VITE_ASSETS_BASE_URL to point elsewhere (e.g. a deployed distribution while developing).
 */
const base = (import.meta.env.VITE_ASSETS_BASE_URL || '/assets').replace(/\/+$/, '');

export function assetUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${base}/${path.replace(/^\/+/, '')}`;
}

/**
 * Absolute media URL, for tags that require one (`og:image`). Absolute `assetUrl()` results pass
 * through; otherwise the URL is joined to `siteUrl`. `undefined` without a site URL: the caller
 * passes it explicitly (no `VITE_SITE_URL` default), so an explicit `undefined` or `''` means none.
 */
export function absoluteAssetUrl(path: string, siteUrl: string | undefined) {
  const url = assetUrl(path);
  if (/^https?:\/\//.test(url)) return url;
  // absoluteUrl() would substitute SITE_URL for an undefined siteUrl, so stop here instead.
  if (!siteUrl) return undefined;
  return absoluteUrl(url, siteUrl);
}
