import { render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Picture } from './Picture';

describe('Picture', () => {
  it('renders AVIF and WebP sources before the fallback img', () => {
    const { container } = render(
      <Picture src="a.jpg" alt="A screenshot" sizes="4rem" className="size-full" />,
    );
    const picture = container.querySelector('picture');
    expect(picture).not.toBeNull();
    const children = Array.from(picture!.children);
    expect(children.map((child) => child.tagName.toLowerCase())).toEqual([
      'source',
      'source',
      'img',
    ]);
    expect(children[0]).toHaveAttribute('type', 'image/avif');
    expect(children[1]).toHaveAttribute('type', 'image/webp');
    expect(children[0]).toHaveAttribute('sizes', '4rem');
    expect(children[1]).toHaveAttribute('sizes', '4rem');
    const img = children[2];
    expect(img).toHaveAttribute('src', '/assets/a.w960.jpg');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img).toHaveAttribute('decoding', 'async');
    expect(img).toHaveAttribute('alt', 'A screenshot');
    expect(img).toHaveClass('size-full');
  });

  it('renders a plain img for media without variants', () => {
    const { container } = render(<Picture src="logo.svg" alt="Logo" sizes="4rem" />);
    expect(container.querySelector('picture')).toBeNull();
    expect(container.querySelector('img')).toHaveAttribute('src', '/assets/logo.svg');
  });

  it('preloads a priority image as responsive AVIF', () => {
    const html = renderToString(<Picture priority src="images/h.jpg" alt="x" sizes="12rem" />);
    expect(html).toMatch(
      /<link rel="preload" as="image"[^>]*imagesrcset="[^"]*\/assets\/images\/h\.w480\.avif 480w/i,
    );
    expect(html).toMatch(/<link[^>]*type="image\/avif"/i);
    expect(html).toMatch(/<img[^>]*loading="eager"/i);
    expect(html).toMatch(/<img[^>]*fetchpriority="high"/i);
  });
});
