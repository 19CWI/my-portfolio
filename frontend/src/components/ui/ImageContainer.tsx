import { useState } from 'react';
import { assetUrl } from '../../lib/assetUrl';
import { cn } from '../../lib/cn';

interface ImageContainerProps {
  /** Path relative to `/assets/` (or an absolute URL). */
  src: string;
  alt: string;
  caption?: string;
  /** CSS aspect-ratio, e.g. "16 / 9" or "1". */
  aspectRatio?: string;
  fit?: 'cover' | 'contain';
  /** Load eagerly for above-the-fold images. */
  priority?: boolean;
  className?: string;
}

/** Fixed-aspect image frame with lazy loading and a graceful placeholder when the file is missing. */
export function ImageContainer({
  src,
  alt,
  caption,
  aspectRatio = '16 / 9',
  fit = 'cover',
  priority = false,
  className,
}: ImageContainerProps) {
  const [failed, setFailed] = useState(false);

  return (
    <figure className={cn('overflow-hidden rounded-xl bg-surface-muted', className)}>
      <div style={{ aspectRatio }} className="relative w-full">
        {failed ? (
          // Missing file: show the alt text itself (read by screen readers as plain text).
          <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-fg-muted">
            {alt}
          </div>
        ) : (
          <img
            src={assetUrl(src)}
            alt={alt}
            loading={priority ? 'eager' : 'lazy'}
            decoding="async"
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
