// Prepare a photo or screenshot for assets/: apply the EXIF orientation, cap the long edge at
// 2400 px, strip all metadata (EXIF/GPS, XMP, IPTC) and encode by the output extension.
import { existsSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

// No libvips operation cache: it keeps input files open, which locks them on Windows.
sharp.cache(false);

const MAX_EDGE = 2400;
const ENCODERS = {
  '.jpg': (image) => image.jpeg({ quality: 90, mozjpeg: true }),
  '.jpeg': (image) => image.jpeg({ quality: 90, mozjpeg: true }),
  '.png': (image) => image.png({ compressionLevel: 9 }),
  '.webp': (image) => image.webp({ quality: 90 }),
};

/** Auto-orients, caps at 2400 px, strips metadata, encodes by output extension. Never overwrites. */
export async function prepareImage(input, output) {
  const encode = ENCODERS[extname(output).toLowerCase()];
  if (!encode) throw new Error('The output must end in .jpg, jpeg, png or webp: ' + output);
  if (existsSync(output)) throw new Error('Output already exists: ' + output);

  const image = sharp(input)
    .autoOrient()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true });
  const { data, info } = await encode(image).toBuffer({ resolveWithObject: true });
  // 'wx' fails if the file appeared in the meantime, so an existing file is never replaced.
  writeFileSync(output, data, { flag: 'wx' });
  return { width: info.width, height: info.height, bytes: data.length };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error('Usage: pnpm assets:prepare <input> <output>');
    process.exitCode = 1;
  } else {
    try {
      const [input, output] = args;
      const { width, height, bytes } = await prepareImage(input, output);
      console.log(`Prepared ${output} (${width}×${height}, ${(bytes / 1024).toFixed(1)} KiB)`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
