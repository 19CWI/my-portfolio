import type { HtmlTagDescriptor, IndexHtmlTransformHook, Plugin } from 'vite';
import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_BEACON_SRC, cloudflareAnalytics } from '../../vite.config';

/** Made-up token in the documented shape; never the site's real token. */
const TOKEN = '0123456789abcdef0123456789abcdef';

function tagsFor(plugin: Plugin): HtmlTagDescriptor[] {
  const hook = plugin.transformIndexHtml;
  // The plugin's hook ignores its plugin context, so a plain call is enough.
  const handler = (typeof hook === 'function' ? hook : hook?.handler) as unknown as (
    ...args: Parameters<IndexHtmlTransformHook>
  ) => HtmlTagDescriptor[];
  return handler('<html></html>', { path: '/index.html', filename: 'index.html' });
}

describe('Cloudflare Web Analytics beacon', () => {
  it('injects nothing without a token', () => {
    expect(tagsFor(cloudflareAnalytics({ token: undefined }))).toEqual([]);
    expect(tagsFor(cloudflareAnalytics({ token: '' }))).toEqual([]);
  });

  it('injects one module beacon tag carrying only the token', () => {
    const tags = tagsFor(cloudflareAnalytics({ token: TOKEN }));
    expect(tags).toHaveLength(1);
    const [tag] = tags;
    expect(tag.tag).toBe('script');
    expect(tag.injectTo).toBe('body');
    const attrs = tag.attrs ?? {};
    expect(attrs.type).toBe('module');
    expect(attrs.src).toBe('https://static.cloudflareinsights.com/beacon.min.js');
    expect(CLOUDFLARE_BEACON_SRC).toBe(attrs.src);
    expect(JSON.parse(String(attrs['data-cf-beacon']))).toStrictEqual({ token: TOKEN });
    for (const name of ['defer', 'async', 'integrity', 'crossorigin']) {
      expect(attrs).not.toHaveProperty(name);
    }
    expect(Object.keys(attrs).toSorted()).toEqual(['data-cf-beacon', 'src', 'type']);
  });

  it('rejects malformed tokens', () => {
    for (const token of [
      `${TOKEN.slice(0, 31)}"`,
      `${TOKEN.slice(0, 31)} `,
      `${TOKEN.slice(0, 31)}<`,
      TOKEN.toUpperCase(),
      TOKEN.slice(0, 31),
      `${TOKEN}0`,
    ]) {
      expect(() => tagsFor(cloudflareAnalytics({ token }))).toThrow(/VITE_CF_ANALYTICS_TOKEN/);
    }
  });

  it('runs only for builds', () => {
    expect(cloudflareAnalytics({ token: TOKEN }).apply).toBe('build');
  });
});
