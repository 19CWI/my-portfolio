import { site } from '../../content/site';
import { absoluteUrl, SITE_URL } from '../../lib/siteUrl';

/** schema.org `Person` for the site owner. Deliberately excludes email and telephone. */
export function personSchema(siteUrl?: string) {
  const url = absoluteUrl('/about', siteUrl ?? SITE_URL);
  return {
    '@context': 'https://schema.org',
    '@type': 'Person',
    name: site.name,
    jobTitle: site.headline,
    ...(url && { url }),
    ...(site.location && {
      address: { '@type': 'PostalAddress', addressLocality: site.location },
    }),
    sameAs: site.socials.map((link) => link.href),
  };
}

/**
 * JSON-LD structured data, rendered in place (React does not hoist inline scripts; crawlers read
 * JSON-LD anywhere in the document). `<` is escaped so content can never close the script tag.
 * It is a data block, not executable script, so the CSP's `script-src` doesn't need to allow it
 * (infra/lib/csp.ts doesn't hash it).
 */
export function PersonJsonLd({ siteUrl }: { siteUrl?: string }) {
  const json = JSON.stringify(personSchema(siteUrl)).replace(/</g, '\\u003c');
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
