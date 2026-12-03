import { describe, expect, it } from 'vitest';
import { responsiveImage } from './responsiveImage';

describe('responsiveImage', () => {
  it('builds AVIF and WebP srcsets with a fallback', () => {
    const image = responsiveImage('images/a.jpg');
    expect(image?.src).toBe('/assets/images/a.w960.jpg');
    expect(image?.sources[0]).toEqual({
      type: 'image/avif',
      srcSet:
        '/assets/images/a.w480.avif 480w, /assets/images/a.w960.avif 960w, /assets/images/a.w1600.avif 1600w, /assets/images/a.w2400.avif 2400w',
    });
    expect(image?.sources[1].type).toBe('image/webp');
    expect(responsiveImage('resume.pdf')).toBeUndefined();
    expect(responsiveImage('logo.svg')).toBeUndefined();
  });
});
