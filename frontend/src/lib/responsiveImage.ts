import { assetUrl } from './assetUrl';
import {
  FALLBACK_WIDTH,
  IMAGE_WIDTHS,
  MODERN_FORMATS,
  fallbackFormat,
  variantPath,
} from './imageVariants';

export interface ResponsiveImage {
  /** fallback URL, e.g. /assets/images/a.w960.jpg */
  src: string;
  sources: Array<{ type: 'image/avif' | 'image/webp'; srcSet: string }>;
}

/** URLs of the variants `assets:sync` publishes for a media path; undefined for media without them. */
export function responsiveImage(path: string): ResponsiveImage | undefined {
  const fallback = fallbackFormat(path);
  if (!fallback) return undefined;
  return {
    src: assetUrl(variantPath(path, FALLBACK_WIDTH, fallback)),
    sources: MODERN_FORMATS.map((format) => ({
      type: `image/${format}` as const,
      srcSet: IMAGE_WIDTHS.map(
        (width) => `${assetUrl(variantPath(path, width, format))} ${width}w`,
      ).join(', '),
    })),
  };
}
