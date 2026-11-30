/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ASSETS_BASE_URL?: string;
  /** Canonical origin, e.g. https://example.com. Enables canonical links, og:url and sitemap.xml. */
  readonly VITE_SITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
