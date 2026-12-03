import { describe, expect, it } from 'vitest';
import { VARIANT_NAME, imageVariants, variantPath, variantSources } from './imageVariants';

describe('imageVariants', () => {
  it('names variants next to their source', () => {
    expect(variantPath('images/headshot.jpg', 480, 'avif')).toBe('images/headshot.w480.avif');
    expect(variantPath('a.b.png', 960, 'png')).toBe('a.b.w960.png');
  });

  it('lists AVIF and WebP at every width plus one fallback', () => {
    const variants = imageVariants('images/x.jpeg');
    expect(variants).toHaveLength(9);
    expect(variants[0]).toEqual({ path: 'images/x.w480.avif', width: 480, format: 'avif' });
    expect(variants.at(-1)).toEqual({ path: 'images/x.w960.jpg', width: 960, format: 'jpg' });
    expect(imageVariants('y.png').at(-1)?.format).toBe('png');
  });

  it('lists each variant once for WebP sources, whose fallback is a modern format', () => {
    const variants = imageVariants('images/z.webp');
    expect(variants).toHaveLength(8);
    expect(new Set(variants.map((variant) => variant.path)).size).toBe(8);
    expect(variants.filter((variant) => variant.path === 'images/z.w960.webp')).toEqual([
      { path: 'images/z.w960.webp', width: 960, format: 'webp' },
    ]);
  });

  it('publishes other media without variants', () => {
    for (const path of [
      'resume.pdf',
      'logo.svg',
      'anim.gif',
      'photo.JPG',
      'https://cdn.example.com/a.jpg',
    ]) {
      expect(imageVariants(path)).toEqual([]);
    }
  });

  it('recognises reserved variant names', () => {
    expect(VARIANT_NAME.test('a.w480.avif')).toBe(true);
    expect(VARIANT_NAME.test('dir/a.w2400.jpg')).toBe(true);
    expect(VARIANT_NAME.test('a.avif')).toBe(false);
    expect(VARIANT_NAME.test('w480.jpg')).toBe(false);
    expect(VARIANT_NAME.test('a.w480.gif')).toBe(false);
  });

  it('maps a variant back to its possible sources', () => {
    expect(variantSources('images/a.w960.avif')).toEqual([
      'images/a.jpg',
      'images/a.jpeg',
      'images/a.png',
      'images/a.webp',
    ]);
    expect(variantSources('images/a.jpg')).toEqual([]);
  });
});
