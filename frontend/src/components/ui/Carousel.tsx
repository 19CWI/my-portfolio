import { useState, type KeyboardEvent } from 'react';
import type { ImageAsset } from '../../content/types';
import { cn } from '../../lib/cn';
import { ImageContainer } from './ImageContainer';

interface CarouselProps {
  images: ImageAsset[];
  /** Accessible name, e.g. "Company A screenshots". */
  label: string;
  aspectRatio?: string;
  className?: string;
}

/**
 * Basic image carousel: prev/next buttons, dot indicators, left/right arrow keys.
 * Swipe gestures, thumbnails and a lightbox are on the roadmap.
 */
export function Carousel({ images, label, aspectRatio = '16 / 9', className }: CarouselProps) {
  const [index, setIndex] = useState(0);
  if (images.length === 0) return null;

  const count = images.length;
  const current = images[Math.min(index, count - 1)];
  const go = (next: number) => setIndex((next + count) % count);

  // Attached to the (interactive) controls rather than the region, so arrow keys work
  // whenever a carousel control has focus.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight') go(index + 1);
    if (e.key === 'ArrowLeft') go(index - 1);
  };

  return (
    <section
      aria-roledescription="carousel"
      aria-label={label}
      className={cn('relative', className)}
    >
      <div aria-roledescription="slide" aria-label={`${index + 1} of ${count}`} aria-live="polite">
        <ImageContainer
          key={current.src}
          src={current.src}
          alt={current.alt}
          caption={current.caption}
          aspectRatio={aspectRatio}
        />
      </div>

      {count > 1 && (
        <div className="mt-2 flex items-center justify-between">
          <button
            type="button"
            onClick={() => go(index - 1)}
            onKeyDown={onKeyDown}
            aria-label="Previous image"
            className="rounded-md px-3 py-1 text-slate-600 hover:bg-slate-100"
          >
            ‹
          </button>
          <div className="flex gap-2">
            {images.map((img, i) => (
              <button
                key={img.src}
                type="button"
                onClick={() => go(i)}
                onKeyDown={onKeyDown}
                aria-label={`Show image ${i + 1}`}
                aria-current={i === index}
                className={cn(
                  'h-2 w-2 rounded-full',
                  i === index ? 'bg-slate-900' : 'bg-slate-300',
                )}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={() => go(index + 1)}
            onKeyDown={onKeyDown}
            aria-label="Next image"
            className="rounded-md px-3 py-1 text-slate-600 hover:bg-slate-100"
          >
            ›
          </button>
        </div>
      )}
    </section>
  );
}
