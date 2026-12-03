import type { PageSeo } from '../../content/seo';
import { site } from '../../content/site';
import type { ShareImage } from '../../content/types';
import { absoluteAssetUrl } from '../../lib/assetUrl';
import { absoluteUrl, SITE_URL } from '../../lib/siteUrl';

interface PageMetaProps extends PageSeo {
  /** Route path, e.g. `/about`. Used for the canonical link and `og:url`. */
  path: string;
  /** Open Graph type. */
  type?: 'website' | 'profile';
  /** Site origin; defaults to `VITE_SITE_URL` (`''` = none). Without one, canonical/og:url are omitted. */
  siteUrl?: string;
  /** Social card image; defaults to `site.shareImage`. `null` disables it. */
  image?: ShareImage | null;
}

/**
 * Document metadata for a page: title, description, canonical link, Open Graph and Twitter card.
 * React 19 hoists these into `<head>` on the client; the build-time prerender moves them there too.
 * The image tags need an absolute URL, so without a site URL they're omitted and the Twitter card
 * stays `summary`.
 */
export function PageMeta({
  title,
  description,
  path,
  type = 'website',
  siteUrl,
  image = site.shareImage,
}: PageMetaProps) {
  const fullTitle = `${title} | ${site.name}`;
  const origin = siteUrl ?? SITE_URL;
  const url = absoluteUrl(path, origin);
  const imageUrl = image ? absoluteAssetUrl(image.src, origin) : undefined;

  return (
    <>
      <title>{fullTitle}</title>
      <meta name="description" content={description} />
      <meta name="author" content={site.name} />
      {url && <link rel="canonical" href={url} />}
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={description} />
      <meta property="og:type" content={type} />
      <meta property="og:site_name" content={site.name} />
      {url && <meta property="og:url" content={url} />}
      {image && imageUrl && (
        <>
          <meta property="og:image" content={imageUrl} />
          <meta property="og:image:width" content={String(image.width)} />
          <meta property="og:image:height" content={String(image.height)} />
          <meta property="og:image:alt" content={image.alt} />
        </>
      )}
      <meta name="twitter:card" content={imageUrl ? 'summary_large_image' : 'summary'} />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={description} />
      {image && imageUrl && (
        <>
          <meta name="twitter:image" content={imageUrl} />
          <meta name="twitter:image:alt" content={image.alt} />
        </>
      )}
    </>
  );
}
