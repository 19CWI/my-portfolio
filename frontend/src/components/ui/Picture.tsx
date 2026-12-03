import { preload } from 'react-dom';
import { assetUrl } from '../../lib/assetUrl';
import { FALLBACK_WIDTH, variantPath } from '../../lib/imageVariants';
import { responsiveImage } from '../../lib/responsiveImage';

export interface PictureProps {
  /** Path relative to `/assets/` (or an absolute URL). */
  src: string;
  alt: string;
  /** `sizes` for the srcsets, e.g. `(min-width: 1024px) 36rem, 100vw`. */
  sizes: string;
  className?: string;
  /** Above the fold: eager, high fetch priority, and an AVIF preload emitted during render (SSR too). */
  priority?: boolean;
  onError?: () => void;
}

/**
 * Responsive image: AVIF and WebP srcsets with a fallback-format `<img>`, from the variants that
 * `assets:sync` generates. Media without variants (SVG, GIF, absolute URLs) renders a plain `<img>`.
 * `<picture>` is `display: contents`, so the img's positioning classes keep their containing block.
 */
export function Picture({ src, alt, sizes, className, priority = false, onError }: PictureProps) {
  const responsive = responsiveImage(src);
  const imgProps = {
    className,
    onError,
    loading: priority ? ('eager' as const) : ('lazy' as const),
    decoding: 'async' as const,
    ...(priority ? { fetchPriority: 'high' as const } : {}),
  };

  if (!responsive) {
    // React preloads an eager plain <img> by itself.
    return <img src={assetUrl(src)} alt={alt} {...imgProps} />;
  }

  if (priority) {
    // React can't preload an <img> inside <picture> (it can't pick the format), so preload the
    // AVIF set explicitly. Browsers without AVIF skip a typed preload.
    const avif = responsive.sources[0];
    // href is for browsers without imagesrcset support; it matches the preload's type.
    preload(assetUrl(variantPath(src, FALLBACK_WIDTH, 'avif')), {
      as: 'image',
      imageSrcSet: avif.srcSet,
      imageSizes: sizes,
      type: avif.type,
      fetchPriority: 'high',
    });
  }

  return (
    <picture className="contents">
      {responsive.sources.map((source) => (
        <source key={source.type} type={source.type} srcSet={source.srcSet} sizes={sizes} />
      ))}
      <img src={responsive.src} alt={alt} {...imgProps} />
    </picture>
  );
}
