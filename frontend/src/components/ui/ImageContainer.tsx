import { useState } from 'react';
import { cn } from '../../lib/cn';
import { Picture } from './Picture';

interface ImageContainerProps {
  /** Path relative to `/assets/` (or an absolute URL). */
  src: string;
  alt: string;
  caption?: string;
  /** Frame shape: `square` (1:1) or `video` (16:9). Classes, not an inline style, because the CSP's
   *  `style-src` has no `'unsafe-inline'`. */
  aspect?: 'square' | 'video';
  fit?: 'cover' | 'contain';
  /** `sizes` for the responsive srcsets: the image's rendered width per breakpoint. */
  sizes?: string;
  /** Load eagerly (and preload) for above-the-fold images. */
  priority?: boolean;
  className?: string;
}

/** Fixed-aspect responsive image frame with lazy loading and a graceful placeholder when the file is missing. */
export function ImageContainer({
  src,
  alt,
  caption,
  aspect = 'video',
  fit = 'cover',
  sizes = '100vw',
  priority = false,
  className,
}: ImageContainerProps) {
  const [failed, setFailed] = useState(false);

  return (
    <figure className={cn('overflow-hidden rounded-xl bg-surface-muted', className)}>
      <div
        className={cn('relative w-full', aspect === 'square' ? 'aspect-square' : 'aspect-video')}
      >
        {failed ? (
          // Missing file: show the alt text itself (read by screen readers as plain text).
          <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-fg-muted">
            {alt}
          </div>
        ) : (
          <Picture
            src={src}
            alt={alt}
            sizes={sizes}
            priority={priority}
            onError={() => setFailed(true)}
            className={cn(
              'absolute inset-0 h-full w-full',
              fit === 'cover' ? 'object-cover' : 'object-contain',
            )}
          />
        )}
      </div>
      {caption && <figcaption className="px-3 py-2 text-sm text-fg-muted">{caption}</figcaption>}
    </figure>
  );
}
