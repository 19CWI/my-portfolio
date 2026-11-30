import { render, screen } from '@testing-library/react';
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
    expect(screen.getByAltText('First')).toHaveAttribute('src', '/assets/a.jpg');
    expect(screen.queryByRole('button', { name: 'Next image' })).not.toBeInTheDocument();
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
