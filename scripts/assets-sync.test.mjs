import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { imageVariants } from '../frontend/src/lib/imageVariants.ts';
import { publishAssets } from './assets-sync.mjs';

// A real 3000 px PNG, so every variant width is exercised. Encoded once for the whole file.
const photoPng = await sharp({
  create: { width: 3000, height: 2000, channels: 3, background: '#0f766e' },
})
  .png()
  .toBuffer();

const variantNames = imageVariants('images/photo.png').map((variant) => basename(variant.path));

async function fixture(t, { inspect } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-assets-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assetsDir = join(root, 'assets');
  mkdirSync(join(assetsDir, 'images'), { recursive: true });
  writeFileSync(join(assetsDir, 'README.md'), 'Instructions');
  const file = join(assetsDir, 'images', 'photo.png');
  writeFileSync(file, photoPng);
  writeFileSync(join(assetsDir, 'private.txt'), 'unused');
  utimesSync(file, 0, 1_700_000_000);
  const manifest = (files) =>
    writeFileSync(join(assetsDir, 'publish.json'), JSON.stringify({ files }));
  manifest(['images/photo.png']);
  const calls = [];
  const aws = (args) => {
    calls.push(args);
    if (args[0] === 'cloudformation')
      return JSON.stringify([
        { OutputKey: 'SiteBucketName', OutputValue: 'fixture-bucket' },
        { OutputKey: 'DistributionId', OutputValue: 'fixture-dist' },
      ]);
    if (args[0] === 's3') {
      // Only listed files are staged: never the unlisted private.txt or README.md.
      const stagedRoot = readdirSync(args[2]);
      assert.ok(stagedRoot.includes('images'));
      assert.ok(!stagedRoot.includes('private.txt') && !stagedRoot.includes('README.md'));
      const staged = join(args[2], 'images', 'photo.png');
      assert.deepEqual(readFileSync(staged), readFileSync(file));
      assert.equal(statSync(staged).mtimeMs, statSync(file).mtimeMs);
      inspect?.(args[2]);
    }
  };
  const lines = [];
  return {
    root,
    assetsDir,
    file,
    manifest,
    calls,
    lines,
    options: { assetsDir, aws, log: (line) => lines.push(line) },
  };
}

const s3Calls = (calls) => calls.filter((call) => call[0] === 's3');

test('publishes only approved files and skips deletion by default', async (t) => {
  const { options, calls } = await fixture(t);
  await publishAssets(options);
  assert.equal(calls.length, 5);
  for (const call of s3Calls(calls)) {
    assert.ok(call.includes('--no-follow-symlinks'));
    assert.ok(!call.includes('--delete'));
  }
  assert.equal(calls.at(-1)[1], 'create-invalidation');
});

test('requires explicit pruning and skips invalidation during a dry run', async (t) => {
  const { options, calls } = await fixture(t);
  await publishAssets({ ...options, prune: true, dryRun: true });
  assert.equal(calls.length, 4);
  for (const call of s3Calls(calls)) {
    assert.ok(call.includes('--delete'));
    assert.ok(call.includes('--dryrun'));
  }
});

test('a fresh checkout and an empty manifest cannot prune any files', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  rmSync(join(assetsDir, 'publish.json'));
  await assert.rejects(publishAssets({ ...options, prune: true }), /publish.json/);
  manifest([]);
  await assert.rejects(publishAssets({ ...options, prune: true }), /empty/i);
  assert.equal(calls.length, 0);
});

test('rejects absolute paths, parent paths and internal control files before AWS', async (t) => {
  const { options, manifest, calls } = await fixture(t);
  for (const invalid of [
    '../private.txt',
    '/private.txt',
    'C:/private.txt',
    'README.md',
    'publish.json',
  ]) {
    manifest([invalid]);
    await assert.rejects(publishAssets(options), /invalid media path/i);
  }
  assert.equal(calls.length, 0);
});

test('does not follow directory links in the publication tree', async (t) => {
  const { options, root, assetsDir, manifest, calls } = await fixture(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'private.txt'), 'private');
  symlinkSync(
    outside,
    join(assetsDir, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  manifest(['linked/private.txt']);
  await assert.rejects(publishAssets(options), /symbolic link/i);
  assert.equal(calls.length, 0);
});

test('stages every variant of an approved image next to the original', async (t) => {
  let staged;
  // Read synchronously inside the first s3 call: the staging directory is removed afterwards.
  const { options, file } = await fixture(t, {
    inspect: (staging) => {
      if (staged) return;
      const images = join(staging, 'images');
      staged = {
        listing: readdirSync(images).toSorted(),
        widest: readFileSync(join(images, 'photo.w2400.avif')),
        fallback: readFileSync(join(images, 'photo.w960.png')),
        mtimes: variantNames.map((name) => statSync(join(images, name)).mtimeMs),
      };
    },
  });
  await publishAssets(options);
  assert.deepEqual(staged.listing, ['photo.png', ...variantNames].toSorted());
  const widest = await sharp(staged.widest).metadata();
  assert.equal(widest.width, 2400);
  assert.equal(widest.format, 'heif');
  assert.equal((await sharp(staged.fallback).metadata()).format, 'png');
  for (const mtime of staged.mtimes) assert.equal(mtime, statSync(file).mtimeMs);
});

test('uploads AVIF and WebP with explicit content types', async (t) => {
  const { options, calls } = await fixture(t);
  await publishAssets(options);
  const [first, avif, webp] = s3Calls(calls);
  const staging = first[2];
  const base = [
    's3',
    'sync',
    staging,
    's3://fixture-bucket/assets/',
    '--no-follow-symlinks',
    '--cache-control',
    'public,max-age=86400',
  ];
  assert.deepEqual(first, [...base, '--exclude', '*.avif', '--exclude', '*.webp']);
  assert.deepEqual(avif, [
    ...base,
    '--exclude',
    '*',
    '--include',
    '*.avif',
    '--content-type',
    'image/avif',
  ]);
  assert.deepEqual(webp, [
    ...base,
    '--exclude',
    '*',
    '--include',
    '*.webp',
    '--content-type',
    'image/webp',
  ]);
});

test('logs each generated variant with its size', async (t) => {
  const { options, lines } = await fixture(t);
  await publishAssets(options);
  for (const name of variantNames) {
    const pattern = new RegExp(
      '^Generated images/' + name.replaceAll('.', '\\.') + ' \\(\\d+(\\.\\d)? KiB\\)$',
    );
    assert.ok(
      lines.some((line) => pattern.test(line)),
      'missing log line for ' + name,
    );
  }
});

test('refuses images that carry EXIF, XMP or IPTC before AWS', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  await sharp({ create: { width: 40, height: 30, channels: 3, background: '#000' } })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'test' } })
    .toFile(join(assetsDir, 'images', 'photo.jpg'));
  manifest(['images/photo.jpg']);
  await assert.rejects(publishAssets(options), /metadata.*images\/photo\.jpg.*assets:prepare/i);
  assert.equal(calls.length, 0);
});

const tiny = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#000' } });

test('refuses AVIF originals that carry EXIF, although they get no variants', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  await tiny()
    .avif()
    .withExif({ IFD0: { Copyright: 'test' } })
    .toFile(join(assetsDir, 'images', 'trip.avif'));
  manifest(['images/photo.png', 'images/trip.avif']);
  await assert.rejects(publishAssets(options), /metadata \(exif\).*images\/trip\.avif/i);
  assert.equal(calls.length, 0);
});

test('refuses image formats it cannot check, such as HEIC and TIFF', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  for (const name of ['trip.heic', 'trip.HEIF', 'scan.tiff', 'scan.tif']) {
    writeFileSync(join(assetsDir, 'images', name), 'x');
    manifest(['images/' + name]);
    await assert.rejects(
      publishAssets(options),
      new RegExp('images/' + name.replace('.', '\\.') + '.*export it as JPEG or PNG', 'i'),
    );
  }
  assert.equal(calls.length, 0);
});

test('refuses EXIF-carrying JPEGs under other image extensions', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  const jpegWithExif = await tiny()
    .jpeg()
    .withExif({ IFD0: { Copyright: 'test' } })
    .toBuffer();
  for (const name of ['photo.jfif', 'photo.jpe', 'photo.avifs', 'photo.apng']) {
    writeFileSync(join(assetsDir, 'images', name), jpegWithExif);
    manifest(['images/' + name]);
    await assert.rejects(
      publishAssets(options),
      new RegExp('images/' + name.replace('.', '\\.') + '.*export it as JPEG or PNG', 'i'),
    );
  }
  assert.equal(calls.length, 0);
});

test('refuses file types that are not publishable', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  for (const name of ['notes.txt', 'page.html', 'no-extension']) {
    writeFileSync(join(assetsDir, name), 'text');
    manifest([name]);
    await assert.rejects(publishAssets(options), /not a publishable type.*jpg.*pdf/i);
  }
  assert.equal(calls.length, 0);
});

test('checks the content, not the name: refuses an EXIF-carrying JPEG saved as a PDF', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  await tiny()
    .jpeg()
    .withExif({ IFD0: { Copyright: 'test' } })
    .toFile(join(assetsDir, 'fake.pdf'));
  manifest(['fake.pdf']);
  await assert.rejects(publishAssets(options), /metadata \(exif\).*fake\.pdf/i);
  assert.equal(calls.length, 0);
});

test('checks SVGs by content too: refuses an EXIF-carrying JPEG saved as an SVG', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  await tiny()
    .jpeg()
    .withExif({ IFD0: { Copyright: 'test' } })
    .toFile(join(assetsDir, 'images', 'fake.svg'));
  manifest(['images/fake.svg']);
  await assert.rejects(publishAssets(options), /metadata \(exif\).*images\/fake\.svg/i);
  assert.equal(calls.length, 0);
});

test('publishes a real PDF and a clean SVG unchanged', async (t) => {
  const staged = [];
  const { options, assetsDir, manifest } = await fixture(t, {
    inspect: (staging) => staged.push(readdirSync(staging).toSorted()),
  });
  writeFileSync(
    join(assetsDir, 'resume.pdf'),
    '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
  );
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>';
  writeFileSync(join(assetsDir, 'images', 'logo.svg'), svg);
  const metadata = await sharp(Buffer.from(svg)).metadata();
  assert.equal(metadata.format, 'svg');
  assert.equal(metadata.exif, undefined);
  manifest(['images/photo.png', 'resume.pdf', 'images/logo.svg']);
  await publishAssets(options);
  assert.deepEqual(staged[0], ['images', 'resume.pdf']);
});

/** A PNG with one extra text chunk (tEXt, iTXt or zTXt) right after IHDR. */
async function pngWithTextChunk(type, data) {
  const png = await tiny().png().toBuffer();
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  const afterHeader = 8 + 25; // PNG signature + IHDR chunk
  return Buffer.concat([
    png.subarray(0, afterHeader),
    length,
    body,
    crc,
    png.subarray(afterHeader),
  ]);
}

test('refuses PNG text chunks such as an author, tool or file path', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  const chunks = [
    ['tEXt', Buffer.from('Author\0Jane Doe', 'latin1')],
    ['zTXt', Buffer.concat([Buffer.from('Software\0\0', 'latin1'), deflateSync('Snipping Tool')])],
    ['iTXt', Buffer.from('Comment\0\0\0\0\0C:/Users/jane/shot.png', 'utf8')],
  ];
  for (const [type, data] of chunks) {
    writeFileSync(join(assetsDir, 'images', 'shot.png'), await pngWithTextChunk(type, data));
    manifest(['images/shot.png']);
    await assert.rejects(publishAssets(options), /metadata \(comments\).*images\/shot\.png/i);
  }
  assert.equal(calls.length, 0);
});

test('publishes clean AVIF and GIF originals as they are', async (t) => {
  const staged = [];
  const { options, assetsDir, manifest } = await fixture(t, {
    inspect: (staging) => staged.push(readdirSync(join(staging, 'images')).toSorted()),
  });
  await tiny()
    .avif()
    .toFile(join(assetsDir, 'images', 'clean.avif'));
  await tiny()
    .gif()
    .toFile(join(assetsDir, 'images', 'clean.gif'));
  manifest(['images/photo.png', 'images/clean.avif', 'images/clean.gif']);
  await publishAssets(options);
  assert.ok(staged[0].includes('clean.avif'));
  assert.ok(staged[0].includes('clean.gif'));
  assert.ok(!staged[0].some((name) => name.startsWith('clean.w')));
});

test('rejects reserved variant names, colliding stems and upper-case image extensions', async (t) => {
  const { options, assetsDir, manifest, calls } = await fixture(t);
  writeFileSync(join(assetsDir, 'images', 'photo.w480.avif'), 'x');
  writeFileSync(join(assetsDir, 'images', 'photo.jpg'), 'x');
  writeFileSync(join(assetsDir, 'images', 'PHOTO2.JPG'), 'x');
  for (const files of [
    ['images/photo.w480.avif'],
    ['images/photo.png', 'images/photo.jpg'],
    ['images/PHOTO2.JPG'],
  ]) {
    manifest(files);
    await assert.rejects(publishAssets(options), /invalid media path|collides/i);
  }
  assert.equal(calls.length, 0);
});

test('reports an unreadable image before AWS', async (t) => {
  const { options, file, calls } = await fixture(t);
  writeFileSync(file, 'not an image');
  await assert.rejects(publishAssets(options), /^Error: images\/photo\.png: /);
  assert.equal(calls.length, 0);
});
