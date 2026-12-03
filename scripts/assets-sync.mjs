// Publish the files listed in assets/publish.json to the deployed site's public media prefix.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { imageVariants, VARIANT_NAME } from '../frontend/src/lib/imageVariants.ts';

// No libvips operation cache: it keeps input files open, which locks them on Windows.
sharp.cache(false);

// Variant encoders. Output strips metadata by default (no keepMetadata/withMetadata).
const ENCODERS = {
  avif: (image) => image.avif({ quality: 55 }),
  webp: (image) => image.webp({ quality: 80 }),
  jpg: (image) => image.jpeg({ quality: 82, mozjpeg: true }),
  png: (image) => image.png({ compressionLevel: 9 }),
};
const IMAGE_EXTENSION = /\.(jpe?g|png|webp|avif|gif)$/i;
// The only file types that may be published (lower-case extensions).
const PUBLISHABLE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'svg', 'pdf'];
const PUBLISHABLE = new RegExp('\\.(' + PUBLISHABLE_EXTENSIONS.join('|') + ')$');
// Other image extensions, refused with a hint: aliases of allowed formats (jfif, jpe, avifs, apng),
// formats sharp's prebuilt binaries can't decode (HEIC), TIFF (its tags aren't reported by
// metadata()), and camera RAW and the rest, which are unsuitable for the web.
const OTHER_IMAGE_EXTENSION =
  /\.(jfif|jfi|jpe|jif|pjpeg|pjp|avifs|apng|heic|heics|heif|heifs|hif|tiff?|bmp|dib|jxl|jp2|j2k|jpx|psd|dng|raw|cr2|cr3|nef|arw|orf|rw2|ico|cur|svgz)$/i;

function listMedia(assetsDir) {
  if (!lstatSync(assetsDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('The assets directory must be a real directory.');
  }
  const root = realpathSync(assetsDir);
  const manifestPath = join(root, 'publish.json');
  if (!lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Create assets/publish.json with a list of explicitly approved files.');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest?.files))
    throw new Error('assets/publish.json must contain a files array.');

  const seen = new Set();
  return manifest.files.map((name) => {
    const segments = typeof name === 'string' ? name.split('/') : [];
    const key = typeof name === 'string' ? name.toLowerCase() : '';
    if (
      segments.length === 0 ||
      segments.some(
        (segment) =>
          !segment ||
          segment.startsWith('.') ||
          /[<>:"\\|?*]/u.test(segment) ||
          Array.from(segment).some((character) => character.charCodeAt(0) < 32) ||
          /[. ]$/.test(segment),
      ) ||
      key === 'readme.md' ||
      key === 'publish.json' ||
      seen.has(key) ||
      VARIANT_NAME.test(key) ||
      (IMAGE_EXTENSION.test(name) &&
        IMAGE_EXTENSION.exec(name)[0] !== IMAGE_EXTENSION.exec(name)[0].toLowerCase())
    ) {
      throw new Error('Invalid media path in assets/publish.json: ' + JSON.stringify(name));
    }
    seen.add(key);

    let source = root;
    let info;
    for (const [index, segment] of segments.entries()) {
      source = join(source, segment);
      info = lstatSync(source);
      if (info.isSymbolicLink())
        throw new Error('Symbolic links are forbidden in published assets: ' + name);
      if (index < segments.length - 1 && !info.isDirectory()) {
        throw new Error('Invalid media path: ' + name);
      }
    }
    if (!info.isFile()) throw new Error('Only regular files may be published: ' + name);
    if (!PUBLISHABLE.test(name)) {
      if (OTHER_IMAGE_EXTENSION.test(name)) {
        throw new Error(
          'Unsupported image format for ' +
            name +
            ': export it as JPEG or PNG, then run pnpm assets:prepare <input> <output>',
        );
      }
      throw new Error(
        name + ' is not a publishable type. Allowed: ' + PUBLISHABLE_EXTENSIONS.join(', '),
      );
    }
    return { name, source, info };
  });
}

/** Two sources whose variants would share names (`a.jpg` and `a.png`) can't both be published. */
function checkVariantCollisions(files) {
  const owners = new Map();
  for (const { name } of files) {
    const variant = imageVariants(name)[0];
    if (!variant) continue;
    const key = variant.path.toLowerCase();
    if (owners.has(key)) {
      throw new Error('Image variant collides: ' + owners.get(key) + ' and ' + name);
    }
    owners.set(key, name);
  }
}

/**
 * Originals are published byte-for-byte, so no image may carry EXIF, XMP or IPTC metadata, or PNG
 * text chunks. The check follows the content, not the name: every file sharp can read as an image
 * is checked, so a photo renamed to `.pdf` is caught too. SVG is text and isn't checked.
 */
async function checkImageMetadata(files) {
  for (const { name, source } of files) {
    if (name.endsWith('.svg')) continue;
    let metadata;
    try {
      metadata = await sharp(source).metadata();
    } catch (error) {
      // sharp's prebuilt binaries can't decode PDFs, so a read failure means "not an image".
      if (name.endsWith('.pdf')) continue;
      throw new Error(name + ': ' + error.message, { cause: error });
    }
    // `comments` holds PNG tEXt/iTXt/zTXt chunks (author, tool, file path). sharp doesn't report
    // JPEG COM or GIF comment blocks; assets:prepare strips those.
    const present = ['exif', 'xmp', 'iptc', 'comments'].filter((key) =>
      Array.isArray(metadata[key]) ? metadata[key].length > 0 : metadata[key],
    );
    if (present.length) {
      throw new Error(
        'Remove metadata (' +
          present.join(', ') +
          ') from ' +
          name +
          ' before publishing: pnpm assets:prepare <input> <output>',
      );
    }
  }
}

/** Writes every variant of one source into stagingDir; each file gets mtime = source mtime (seconds). */
export async function generateVariants({ source, name, stagingDir, mtime }) {
  const generated = [];
  for (const variant of imageVariants(name)) {
    const target = join(stagingDir, variant.path);
    mkdirSync(dirname(target), { recursive: true });
    let info;
    try {
      const image = sharp(source)
        .autoOrient()
        .resize({ width: variant.width, withoutEnlargement: true });
      info = await ENCODERS[variant.format](image).toFile(target);
    } catch (error) {
      throw new Error(name + ': ' + error.message, { cause: error });
    }
    utimesSync(target, mtime, mtime);
    generated.push({ name: variant.path, width: variant.width, bytes: info.size });
  }
  return generated;
}

export async function publishAssets({
  assetsDir,
  aws,
  stack = 'PortfolioStack',
  prune = false,
  dryRun = false,
  log = console.log,
}) {
  const files = listMedia(assetsDir);
  if (!files.length) {
    if (prune) throw new Error('Cannot prune from an empty media manifest.');
    log('No approved media files to publish.');
    return;
  }
  checkVariantCollisions(files);
  await checkImageMetadata(files);

  const staging = mkdtempSync(join(tmpdir(), 'portfolio-media-'));
  try {
    for (const { name, source, info } of files) {
      const target = join(staging, name);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      utimesSync(target, info.atimeMs / 1000, info.mtimeMs / 1000);
      const variants = await generateVariants({
        source,
        name,
        stagingDir: staging,
        mtime: info.mtimeMs / 1000,
      });
      for (const variant of variants) {
        log('Generated ' + variant.name + ' (' + (variant.bytes / 1024).toFixed(1) + ' KiB)');
      }
    }

    const outputs = JSON.parse(
      aws([
        'cloudformation',
        'describe-stacks',
        '--stack-name',
        stack,
        '--query',
        'Stacks[0].Outputs',
        '--output',
        'json',
      ]),
    );
    const output = (key) => {
      const value = outputs?.find((item) => item.OutputKey === key)?.OutputValue;
      if (!value) throw new Error('Stack output ' + key + ' not found on ' + stack);
      return value;
    };
    const bucket = output('SiteBucketName');
    const distributionId = output('DistributionId');
    log('Publishing approved media to s3://' + bucket + '/assets/');
    // The AWS CLI guesses Content-Type from its bundled mimetypes table, which isn't reliable for
    // AVIF/WebP, so those upload in their own passes. With --delete, each pass prunes only within
    // its own filter, so together they still cover every file.
    const passes = [
      ['--exclude', '*.avif', '--exclude', '*.webp'],
      ['--exclude', '*', '--include', '*.avif', '--content-type', 'image/avif'],
      ['--exclude', '*', '--include', '*.webp', '--content-type', 'image/webp'],
    ];
    for (const filters of passes) {
      aws(
        [
          's3',
          'sync',
          staging,
          's3://' + bucket + '/assets/',
          '--no-follow-symlinks',
          '--cache-control',
          'public,max-age=86400',
          ...filters,
          ...(prune ? ['--delete'] : []),
          ...(dryRun ? ['--dryrun'] : []),
        ],
        { show: true },
      );
    }
    if (!dryRun) {
      aws([
        'cloudfront',
        'create-invalidation',
        '--distribution-id',
        distributionId,
        '--paths',
        '/assets/*',
      ]);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const envFile = fileURLToPath(new URL('../.env', import.meta.url));
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== '--dry-run' && arg !== '--prune')) {
      throw new Error('Usage: pnpm assets:sync [--dry-run] [--prune]');
    }
    const cdkJson = JSON.parse(readFileSync(new URL('../infra/cdk.json', import.meta.url), 'utf8'));
    const region =
      cdkJson.context?.portfolio?.region || process.env.CDK_DEFAULT_REGION || 'us-east-1';
    await publishAssets({
      assetsDir: fileURLToPath(new URL('../assets', import.meta.url)),
      stack: process.env.PORTFOLIO_STACK || 'PortfolioStack',
      dryRun: args.includes('--dry-run'),
      prune: args.includes('--prune'),
      aws: (command, { show = false } = {}) =>
        execFileSync('aws', [...command, '--region', region], {
          encoding: 'utf8',
          stdio: ['ignore', show ? 'inherit' : 'pipe', 'inherit'],
        }),
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
