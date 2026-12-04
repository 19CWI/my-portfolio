import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ImageContainer } from './ImageContainer';

describe('ImageContainer', () => {
  // style-src has no 'unsafe-inline', so a prerendered style attribute would be blocked.
  it('frames images with aspect classes, not inline styles', () => {
    const square = render(<ImageContainer src="a.jpg" alt="A" aspect="square" />);
    const squareFrame = square.container.querySelector('figure > div');
    expect(squareFrame).toHaveClass('aspect-square');
    expect(squareFrame).not.toHaveAttribute('style');

    const video = render(<ImageContainer src="a.jpg" alt="A" />);
    const videoFrame = video.container.querySelector('figure > div');
    expect(videoFrame).toHaveClass('aspect-video');
    expect(videoFrame).not.toHaveAttribute('style');
  });
});
