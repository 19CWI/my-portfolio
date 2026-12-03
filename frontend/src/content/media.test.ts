import { describe, expect, it } from 'vitest';
import { VARIANT_NAME, imageVariants } from '../lib/imageVariants';
import { experience } from './experience';
import { profile } from './profile';
import { projects } from './projects';
import { site } from './site';
import type { ImageAsset } from './types';

// Same patterns as PageMeta.test.tsx: no contact details in anything public.
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const PHONE = /\+?\d[\d\s().-]{7,}\d/;

const carousels: Array<{ owner: string; images: ImageAsset[] }> = [
  ...experience.map((entry) => ({ owner: entry.id, images: entry.images })),
  ...projects.map((project) => ({ owner: project.id, images: project.images })),
];
const allImages: ImageAsset[] = [
  profile.headshot,
  ...carousels.flatMap((carousel) => carousel.images),
  ...(site.shareImage ? [site.shareImage] : []),
];

describe.each(allImages)('content image $src', ({ src, alt }) => {
  it('has meaningful alt text', () => {
    expect(alt.trim().length).toBeGreaterThanOrEqual(5);
    expect(alt).not.toMatch(/^(image|picture|photo|screenshot|graphic) of\b/i);
    expect(alt).not.toMatch(/\.(jpe?g|png|webp|avif|gif)$/i);
    expect(alt).not.toMatch(EMAIL);
    expect(alt).not.toMatch(PHONE);
  });

  it('points at a publishable media path', () => {
    expect(src).not.toMatch(/^\//);
    expect(src).not.toContain('\\');
    expect(VARIANT_NAME.test(src)).toBe(false);
    expect(imageVariants(src).length > 0 || /\.(svg|gif)$/.test(src)).toBe(true);
  });
});

describe('content media', () => {
  it('links a PDF resume', () => {
    expect(site.resumePath).toMatch(/\.pdf$/);
  });

  it.each(carousels)('uses unique image paths in the $owner carousel', ({ images }) => {
    const paths = images.map((image) => image.src);
    expect(new Set(paths).size).toBe(paths.length);
  });
});
