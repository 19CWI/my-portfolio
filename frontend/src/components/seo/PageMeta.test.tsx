import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { pageSeo, truncate } from '../../content/seo';
import { site } from '../../content/site';
import { absoluteAssetUrl } from '../../lib/assetUrl';
import { parseSiteUrl } from '../../lib/siteUrl';
import { PageMeta } from './PageMeta';
import { PersonJsonLd, personSchema } from './PersonJsonLd';

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const PHONE = /\+?\d[\d\s().-]{7,}\d/;

const head = () => document.head;

afterEach(() => {
  document.head.innerHTML = '';
});

function meta(selector: string) {
  return head().querySelector<HTMLMetaElement>(`meta[${selector}]`)?.content;
}

describe('PageMeta', () => {
  it('renders title, description, Open Graph and Twitter tags', () => {
    const html = renderToString(
      <PageMeta path="/about" siteUrl="https://example.com" {...pageSeo['/about']} />,
    );
    document.head.innerHTML = html;

    const title = `About | ${site.name}`;
    expect(head().querySelector('title')?.textContent).toBe(title);
    expect(meta('name="description"')).toBe(pageSeo['/about'].description);
    expect(meta('property="og:title"')).toBe(title);
    expect(meta('property="og:description"')).toBe(pageSeo['/about'].description);
    expect(meta('property="og:type"')).toBe('website');
    expect(meta('property="og:site_name"')).toBe(site.name);
    expect(meta('property="og:url"')).toBe('https://example.com/about');
    expect(meta('name="twitter:card"')).toBe('summary_large_image');
    expect(meta('name="twitter:title"')).toBe(title);
    const image = 'https://example.com/assets/images/share.jpg';
    expect(meta('property="og:image"')).toBe(image);
    expect(meta('property="og:image:width"')).toBe('1200');
    expect(meta('property="og:image:height"')).toBe('630');
    expect(meta('property="og:image:alt"')).toBe(site.shareImage!.alt);
    expect(meta('name="twitter:image"')).toBe(image);
    expect(meta('name="twitter:image:alt"')).toBe(site.shareImage!.alt);
    expect(head().querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      'https://example.com/about',
    );
    expect(html).not.toMatch(EMAIL);
    expect(html).not.toMatch(PHONE);
  });

  it.each(Object.keys(pageSeo) as Array<keyof typeof pageSeo>)(
    'names the site owner as the author of %s, with or without a site URL',
    (path) => {
      for (const siteUrl of ['https://example.com', '']) {
        document.head.innerHTML = renderToString(
          <PageMeta path={path} siteUrl={siteUrl} {...pageSeo[path]} />,
        );
        expect(head().querySelectorAll('meta[name="author"]')).toHaveLength(1);
        expect(meta('name="author"')).toBe(site.name);
      }
    },
  );

  it('omits canonical and og:url without a site URL', () => {
    document.head.innerHTML = renderToString(
      <PageMeta path="/contact" siteUrl="" {...pageSeo['/contact']} />,
    );
    expect(head().querySelector('link[rel="canonical"]')).toBeNull();
    expect(meta('property="og:url"')).toBeUndefined();
    expect(meta('property="og:title"')).toBe(`Contact | ${site.name}`);
  });

  it('falls back to a summary card without an absolute image URL', () => {
    document.head.innerHTML = renderToString(
      <PageMeta path="/about" siteUrl="" {...pageSeo['/about']} />,
    );
    expect(meta('property="og:image"')).toBeUndefined();
    expect(meta('name="twitter:image"')).toBeUndefined();
    expect(meta('name="twitter:card"')).toBe('summary');
  });

  it('omits image tags when the page has no share image', () => {
    document.head.innerHTML = renderToString(
      <PageMeta path="/about" siteUrl="https://example.com" image={null} {...pageSeo['/about']} />,
    );
    expect(meta('name="twitter:card"')).toBe('summary');
    expect(meta('property="og:image"')).toBeUndefined();
  });

  it('keeps the share image alt text free of contact details', () => {
    expect(site.shareImage?.alt).toBeTruthy();
    expect(site.shareImage?.alt).not.toMatch(EMAIL);
    expect(site.shareImage?.alt).not.toMatch(PHONE);
  });

  it('keeps every page description short and free of contact details', () => {
    for (const { title, description } of Object.values(pageSeo)) {
      expect(title).toBeTruthy();
      expect(description.length).toBeGreaterThan(50);
      expect(description.length).toBeLessThanOrEqual(160);
      expect(description).not.toMatch(EMAIL);
      expect(description).not.toMatch(PHONE);
    }
  });
});

describe('PersonJsonLd', () => {
  it('describes the site owner as a schema.org Person', () => {
    expect(personSchema('https://example.com')).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Person',
      name: site.name,
      jobTitle: site.headline,
      url: 'https://example.com/about',
      address: { '@type': 'PostalAddress', addressLocality: 'Hamilton, ON' },
      sameAs: site.socials.map((s) => s.href),
    });
    expect(personSchema('')).not.toHaveProperty('url');
  });

  it('renders valid JSON with no email or phone number', () => {
    const html = renderToString(<PersonJsonLd siteUrl="https://example.com" />);
    const json = html.match(/<script type="application\/ld\+json">(.*)<\/script>/)?.[1];
    expect(json).toBeDefined();
    const data = JSON.parse(json!);
    expect(data['@type']).toBe('Person');
    expect(data).not.toHaveProperty('email');
    expect(data).not.toHaveProperty('telephone');
    expect(html).not.toMatch(EMAIL);
    expect(html).not.toMatch(PHONE);
  });
});

describe('helpers', () => {
  it('normalizes VITE_SITE_URL', () => {
    expect(parseSiteUrl(undefined)).toBeUndefined();
    expect(parseSiteUrl('  ')).toBeUndefined();
    expect(parseSiteUrl('not a url')).toBeUndefined();
    expect(parseSiteUrl('ftp://example.com')).toBeUndefined();
    expect(parseSiteUrl('https://example.com/')).toBe('https://example.com');
    expect(parseSiteUrl('https://example.com/me/')).toBe('https://example.com/me');
  });

  it('resolves media URLs for social cards', () => {
    expect(absoluteAssetUrl('images/share.jpg', 'https://example.com')).toBe(
      'https://example.com/assets/images/share.jpg',
    );
    expect(absoluteAssetUrl('https://cdn.example.com/x.jpg', 'https://example.com')).toBe(
      'https://cdn.example.com/x.jpg',
    );
    expect(absoluteAssetUrl('x.jpg', undefined)).toBeUndefined();
  });

  it('truncates at a word boundary', () => {
    expect(truncate('short')).toBe('short');
    const long = truncate('word '.repeat(50));
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long).toMatch(/word…$/);
  });
});
