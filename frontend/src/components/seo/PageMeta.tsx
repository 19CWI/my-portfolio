import type { PageSeo } from '../../content/seo';
import { site } from '../../content/site';
import { absoluteUrl, SITE_URL } from '../../lib/siteUrl';

interface PageMetaProps extends PageSeo {
  /** Route path, e.g. `/about`. Used for the canonical link and `og:url`. */
  path: string;
  /** Open Graph type. */
  type?: 'website' | 'profile';
  /** Site origin; defaults to `VITE_SITE_URL` (`''` = none). Without one, canonical/og:url are omitted. */
  siteUrl?: string;
}

/**
 * Document metadata for a page: title, description, canonical link, Open Graph and Twitter card.
 * React 19 hoists these into `<head>` on the client; the build-time prerender moves them there too.
 * TODO(seo): add og:image / twitter:image (and switch to `summary_large_image`) once a share
 * image exists.
 */
export function PageMeta({ title, description, path, type = 'website', siteUrl }: PageMetaProps) {
  const fullTitle = `${title} | ${site.name}`;
  const url = absoluteUrl(path, siteUrl ?? SITE_URL);

  return (
    <>
      <title>{fullTitle}</title>
      <meta name="description" content={description} />
      {url && <link rel="canonical" href={url} />}
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={description} />
      <meta property="og:type" content={type} />
      <meta property="og:site_name" content={site.name} />
      {url && <meta property="og:url" content={url} />}
      <meta name="twitter:card" content="summary" />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={description} />
    </>
  );
}
