/**
 * Responsive image variant names, shared by `scripts/assets-sync.mjs` (which generates the files at
 * publish time) and the frontend (which requests them). Keep this file import-free and limited to
 * erasable TypeScript: Node imports it directly by stripping the types.
 *
 * `images/headshot.jpg` → `images/headshot.w480.avif`, …, `images/headshot.w960.jpg`.
 */

export const IMAGE_WIDTHS = [480, 960, 1600, 2400] as const;
export const FALLBACK_WIDTH = 960 as const;
export type VariantFormat = 'avif' | 'webp' | 'jpg' | 'png';
export const MODERN_FORMATS = ['avif', 'webp'] as const;
/** Reserved: source files may not use these names. */
export const VARIANT_NAME = /\.w\d+\.(?:avif|webp|jpg|png)$/;

export interface ImageVariant {
  path: string;
  width: number;
  format: VariantFormat;
}

const FALLBACK_FORMATS: Record<string, VariantFormat> = {
  jpg: 'jpg',
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
};

const SOURCE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'] as const;

function splitExtension(path: string): [stem: string, extension: string] | undefined {
  const dot = path.lastIndexOf('.');
  if (dot <= path.lastIndexOf('/') + 1 || dot === path.length - 1) return undefined;
  return [path.slice(0, dot), path.slice(dot + 1)];
}

/** jpg|jpeg → 'jpg', png → 'png', webp → 'webp'; anything else (incl. upper case, URLs) → undefined */
export function fallbackFormat(path: string): VariantFormat | undefined {
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) return undefined;
  const parts = splitExtension(path);
  return parts && Object.hasOwn(FALLBACK_FORMATS, parts[1])
    ? FALLBACK_FORMATS[parts[1]]
    : undefined;
}

export function variantPath(path: string, width: number, format: VariantFormat): string {
  const parts = splitExtension(path);
  const stem = parts ? parts[0] : path;
  return `${stem}.w${width}.${format}`;
}

/**
 * 4 widths × MODERN_FORMATS, then the fallback at FALLBACK_WIDTH, unless the fallback format is
 * itself modern (WebP sources), where that variant is already listed; [] when fallbackFormat is
 * undefined.
 */
export function imageVariants(path: string): ImageVariant[] {
  const fallback = fallbackFormat(path);
  if (!fallback) return [];
  const variants: ImageVariant[] = [];
  for (const format of MODERN_FORMATS) {
    for (const width of IMAGE_WIDTHS) {
      variants.push({ path: variantPath(path, width, format), width, format });
    }
  }
  if (!(MODERN_FORMATS as readonly VariantFormat[]).includes(fallback)) {
    variants.push({
      path: variantPath(path, FALLBACK_WIDTH, fallback),
      width: FALLBACK_WIDTH,
      format: fallback,
    });
  }
  return variants;
}

/** For a variant path, the sources it may come from, in order .jpg, .jpeg, .png, .webp; [] otherwise */
export function variantSources(path: string): string[] {
  const match = VARIANT_NAME.exec(path);
  if (!match) return [];
  const stem = path.slice(0, match.index);
  if (!stem || stem.endsWith('/')) return [];
  return SOURCE_EXTENSIONS.map((extension) => `${stem}.${extension}`);
}
