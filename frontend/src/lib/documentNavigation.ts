/** Replaces the current document with a full page load of `url` (a seam for tests). */
export function loadDocument(url: string): void {
  window.location.replace(url);
}
