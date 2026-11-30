/**
 * Resolves a media path (relative to the S3 `/assets/` prefix) to a URL.
 * In production CloudFront serves `/assets/*` from the same origin as the site; in dev the Vite
 * server serves the repo-level `assets/` folder at the same path.
 * Set VITE_ASSETS_BASE_URL to point elsewhere (e.g. a deployed distribution while developing).
 */
const base = (import.meta.env.VITE_ASSETS_BASE_URL ?? '/assets').replace(/\/+$/, '');

export function assetUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${base}/${path.replace(/^\/+/, '')}`;
}
