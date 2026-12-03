import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { preload } from 'react-dom';
import type { ImageAsset } from '../../content/types';
import { assetUrl } from '../../lib/assetUrl';
import { cn } from '../../lib/cn';
import { FALLBACK_WIDTH, variantPath } from '../../lib/imageVariants';
import { responsiveImage } from '../../lib/responsiveImage';
import { useSwipe } from '../../lib/useSwipe';
import { ImageContainer } from './ImageContainer';
import { Picture } from './Picture';

interface CarouselProps {
  images: ImageAsset[];
  /** Accessible name, e.g. "Company A screenshots". */
  label: string;
  aspectRatio?: string;
  /** Show image thumbnails instead of dot indicators. */
  thumbnails?: boolean;
  /** Offer a fullscreen viewer (native `<dialog>`). */
  lightbox?: boolean;
  className?: string;
}

/** Rendered slide width: full width on small screens, the content column (~36rem) from `lg`. */
const CAROUSEL_SIZES = '(min-width: 1024px) 36rem, 100vw';

/** Hint the browser to fetch an image ahead of display, as responsive AVIF when variants exist. */
function preloadImage(src: string, sizes: string) {
  const responsive = responsiveImage(src);
  if (!responsive) {
    preload(assetUrl(src), { as: 'image' });
    return;
  }
  const avif = responsive.sources[0];
  preload(assetUrl(variantPath(src, FALLBACK_WIDTH, 'avif')), {
    as: 'image',
    imageSrcSet: avif.srcSet,
    imageSizes: sizes,
    type: avif.type,
  });
}

const iconProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

const Icon = {
  prev: (
    <svg {...iconProps}>
      <path d="M15 18l-6-6 6-6" />
    </svg>
  ),
  next: (
    <svg {...iconProps}>
      <path d="M9 18l6-6-6-6" />
    </svg>
  ),
  expand: (
    <svg {...iconProps}>
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  ),
  close: (
    <svg {...iconProps}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  ),
};

function IconButton({
  label,
  onClick,
  onKeyDown,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className={cn('grid size-9 place-items-center rounded-full transition-colors', className)}
    >
      {children}
    </button>
  );
}

/**
 * Image carousel: prev/next buttons, dots or thumbnails, left/right arrow keys, pointer/touch
 * swipe, adjacent-image preloading and an optional fullscreen lightbox (Escape / close button,
 * arrow keys, swipe).
 */
export function Carousel({
  images,
  label,
  aspectRatio = '16 / 9',
  thumbnails = false,
  lightbox = true,
  className,
}: CarouselProps) {
  const [index, setIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const count = images.length;
  const current = Math.min(index, Math.max(count - 1, 0));
  const go = (next: number) => setIndex((next + count) % count);
  const swipe = useSwipe(
    () => go(current + 1),
    () => go(current - 1),
  );

  // Preload the neighbours so prev/next and swipes show the image immediately (client only).
  useEffect(() => {
    if (count < 2) return;
    for (const offset of [1, -1]) {
      preloadImage(images[(current + offset + count) % count].src, CAROUSEL_SIZES);
    }
  }, [images, current, count]);

  if (count === 0) return null;
  const image = images[current];
  const multiple = count > 1;

  // Attached to the (interactive) controls rather than the region, so arrow keys work
  // whenever a carousel control has focus.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!multiple) return;
    if (e.key === 'ArrowRight') go(current + 1);
    if (e.key === 'ArrowLeft') go(current - 1);
  };

  const openLightbox = () => {
    setLightboxOpen(true);
    dialogRef.current?.showModal();
  };
  // Escape is handled natively by <dialog>; `onClose` keeps state in sync either way.
  const closeLightbox = () => dialogRef.current?.close();

  return (
    <section
      aria-roledescription="carousel"
      aria-label={label}
      className={cn('relative', className)}
    >
      <div
        // WAI-ARIA APG carousel pattern: each slide is a labelled group (no fitting HTML tag).
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
        role="group"
        aria-roledescription="slide"
        aria-label={`${current + 1} of ${count}`}
        aria-live="polite"
        className="relative"
      >
        <div
          className={cn(multiple && 'touch-pan-y select-none')}
          onDragStart={(e) => e.preventDefault()}
          {...(multiple ? swipe : {})}
        >
          <ImageContainer
            key={image.src}
            src={image.src}
            alt={image.alt}
            caption={image.caption}
            aspectRatio={aspectRatio}
            sizes={CAROUSEL_SIZES}
          />
        </div>
        {lightbox && (
          <IconButton
            label="View fullscreen"
            onClick={openLightbox}
            onKeyDown={onKeyDown}
            className="absolute top-2 right-2 bg-slate-950/60 text-white backdrop-blur hover:bg-slate-950/80"
          >
            {Icon.expand}
          </IconButton>
        )}
      </div>

      {multiple && (
        <div className="mt-3 flex items-center justify-between gap-3">
          <IconButton
            label="Previous image"
            onClick={() => go(current - 1)}
            onKeyDown={onKeyDown}
            className="text-fg-muted hover:bg-surface-muted hover:text-fg"
          >
            {Icon.prev}
          </IconButton>
          <div className={cn('flex min-w-0 gap-2', thumbnails && 'overflow-x-auto p-1')}>
            {images.map((img, i) => (
              <button
                key={img.src}
                type="button"
                onClick={() => go(i)}
                onKeyDown={onKeyDown}
                aria-label={`Show image ${i + 1}`}
                aria-current={i === current}
                className={
                  thumbnails
                    ? cn(
                        'h-12 w-16 shrink-0 overflow-hidden rounded-md bg-surface-muted ring-2 transition',
                        i === current
                          ? 'ring-accent'
                          : 'opacity-70 ring-transparent hover:opacity-100',
                      )
                    : cn(
                        // 24px hit area around an 8px dot.
                        'grid size-6 place-items-center rounded-full after:size-2 after:rounded-full after:transition-colors',
                        i === current
                          ? 'after:bg-accent'
                          : 'after:bg-line-strong hover:after:bg-fg-muted',
                      )
                }
              >
                {thumbnails && (
                  <Picture src={img.src} alt="" sizes="4rem" className="size-full object-cover" />
                )}
              </button>
            ))}
          </div>
          <IconButton
            label="Next image"
            onClick={() => go(current + 1)}
            onKeyDown={onKeyDown}
            className="text-fg-muted hover:bg-surface-muted hover:text-fg"
          >
            {Icon.next}
          </IconButton>
        </div>
      )}

      {lightbox && (
        <dialog
          ref={dialogRef}
          aria-label={`${label} (fullscreen)`}
          onClose={() => setLightboxOpen(false)}
          onKeyDown={onKeyDown}
          className="m-0 h-dvh max-h-none w-screen max-w-none bg-slate-950/95 p-0 text-slate-100 backdrop:bg-black/60"
        >
          {lightboxOpen && (
            <div className="flex h-full flex-col">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <p className="truncate text-sm text-slate-300">
                  {label} · {current + 1} of {count}
                </p>
                <IconButton
                  label="Close fullscreen"
                  onClick={closeLightbox}
                  className="text-slate-100 hover:bg-white/10"
                >
                  {Icon.close}
                </IconButton>
              </div>
              <div
                className="relative flex min-h-0 flex-1 touch-pan-y items-center justify-center px-4 select-none"
                onDragStart={(e) => e.preventDefault()}
                {...(multiple ? swipe : {})}
              >
                <Picture
                  src={image.src}
                  alt={image.alt}
                  sizes="100vw"
                  className="max-h-full max-w-full rounded-md object-contain"
                />
                {multiple && (
                  <>
                    <IconButton
                      label="Previous image"
                      onClick={() => go(current - 1)}
                      className="absolute top-1/2 left-3 -translate-y-1/2 bg-white/10 text-white hover:bg-white/20"
                    >
                      {Icon.prev}
                    </IconButton>
                    <IconButton
                      label="Next image"
                      onClick={() => go(current + 1)}
                      className="absolute top-1/2 right-3 -translate-y-1/2 bg-white/10 text-white hover:bg-white/20"
                    >
                      {Icon.next}
                    </IconButton>
                  </>
                )}
              </div>
              <p className="min-h-12 px-4 py-3 text-center text-sm text-slate-300">
                {image.caption}
              </p>
            </div>
          )}
        </dialog>
      )}
    </section>
  );
}
