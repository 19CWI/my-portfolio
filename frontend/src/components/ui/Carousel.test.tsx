import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Carousel } from './Carousel';

const images = [
  { src: 'a.jpg', alt: 'First' },
  { src: 'b.jpg', alt: 'Second' },
  { src: 'c.jpg', alt: 'Third' },
];

describe('Carousel', () => {
  it('renders nothing without images', () => {
    const { container } = render(<Carousel images={[]} label="Empty" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('hides controls for a single image', () => {
    render(<Carousel images={images.slice(0, 1)} label="One" />);
    expect(screen.getByAltText('First')).toHaveAttribute('src', '/assets/a.w960.jpg');
    expect(screen.queryByRole('button', { name: 'Next image' })).not.toBeInTheDocument();
  });

  it('preloads the neighbouring slides as responsive AVIF', () => {
    try {
      render(<Carousel images={images} label="Gallery" />);
      const srcsets = Array.from(
        document.head.querySelectorAll('link[rel="preload"][as="image"]'),
        (link) => link.getAttribute('imagesrcset') ?? '',
      );
      expect(srcsets.some((srcset) => srcset.includes('/assets/b.w480.avif 480w'))).toBe(true);
      expect(srcsets.some((srcset) => srcset.includes('/assets/c.w480.avif 480w'))).toBe(true);
    } finally {
      document.head.innerHTML = '';
    }
  });

  it('cycles forward and wraps around backward', async () => {
    const user = userEvent.setup();
    render(<Carousel images={images} label="Gallery" />);

    await user.click(screen.getByRole('button', { name: 'Next image' }));
    expect(screen.getByAltText('Second')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Previous image' }));
    await user.click(screen.getByRole('button', { name: 'Previous image' }));
    expect(screen.getByAltText('Third')).toBeInTheDocument();
  });
});

function swipe(el: HTMLElement, fromX: number, toX: number) {
  fireEvent.pointerDown(el, { pointerId: 1, clientX: fromX, clientY: 100, pointerType: 'touch' });
  fireEvent.pointerUp(el, { pointerId: 1, clientX: toX, clientY: 105, pointerType: 'touch' });
}

describe('Carousel interactions', () => {
  it('changes image on horizontal swipes and ignores small drags', () => {
    render(<Carousel images={images} label="Gallery" />);
    swipe(screen.getByAltText('First'), 200, 100);
    expect(screen.getByAltText('Second')).toBeInTheDocument();

    swipe(screen.getByAltText('Second'), 100, 120);
    expect(screen.getByAltText('Second')).toBeInTheDocument();

    swipe(screen.getByAltText('Second'), 100, 200);
    expect(screen.getByAltText('First')).toBeInTheDocument();
  });

  it('renders thumbnails when requested', async () => {
    const user = userEvent.setup();
    render(<Carousel images={images} label="Gallery" thumbnails />);
    await user.click(screen.getByRole('button', { name: 'Show image 3' }));
    expect(screen.getByAltText('Third')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show image 3' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('opens a fullscreen lightbox with arrow-key navigation and a close button', async () => {
    const user = userEvent.setup();
    render(<Carousel images={images} label="Gallery" />);

    await user.click(screen.getByRole('button', { name: 'View fullscreen' }));
    const dialog = screen.getByRole('dialog', { name: 'Gallery (fullscreen)' });
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).getByAltText('First')).toBeInTheDocument();

    // Browsers focus the first focusable element in a modal dialog; jsdom does not.
    within(dialog).getByRole('button', { name: 'Close fullscreen' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(within(dialog).getByAltText('Second')).toBeInTheDocument();
    expect(within(dialog).getByText(/2 of 3/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Close fullscreen' }));
    expect(dialog).not.toHaveAttribute('open');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByAltText('Second')).toBeInTheDocument();
  });
});
