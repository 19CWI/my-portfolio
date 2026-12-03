import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { prepareImage } from './assets-prepare.mjs';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'portfolio-prepare-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const solid = (width, height) =>
  sharp({ create: { width, height, channels: 3, background: '#0f766e' } });

test('strips metadata and applies the EXIF orientation', async (t) => {
  const dir = scratch(t);
  const input = join(dir, 'in.jpg');
  await solid(300, 200)
    .jpeg()
    .withExif({ IFD0: { Copyright: 'test' } })
    .withMetadata({ orientation: 6 })
    .toFile(input);
  const output = join(dir, 'out.jpg');
  const result = await prepareImage(input, output);
  const metadata = await sharp(readFileSync(output)).metadata();
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.xmp, undefined);
  assert.equal(metadata.iptc, undefined);
  assert.equal(metadata.width, 200);
  assert.equal(metadata.height, 300);
  assert.equal(result.width, 200);
  assert.equal(result.height, 300);
  assert.ok(result.bytes > 0);
});

test('caps the long edge at 2400 pixels without enlarging', async (t) => {
  const dir = scratch(t);
  await solid(4000, 6000).png().toFile(join(dir, 'tall.png'));
  await solid(800, 600).png().toFile(join(dir, 'small.png'));
  const tall = await prepareImage(join(dir, 'tall.png'), join(dir, 'tall.jpg'));
  assert.deepEqual([tall.width, tall.height], [1600, 2400]);
  const small = await prepareImage(join(dir, 'small.png'), join(dir, 'small.jpg'));
  assert.deepEqual([small.width, small.height], [800, 600]);
});

test('encodes by the output extension', async (t) => {
  const dir = scratch(t);
  const input = join(dir, 'in.png');
  await solid(50, 40).png().toFile(input);
  for (const [extension, format] of [
    ['png', 'png'],
    ['webp', 'webp'],
    ['jpg', 'jpeg'],
  ]) {
    const output = join(dir, 'out.' + extension);
    await prepareImage(input, output);
    assert.equal((await sharp(readFileSync(output)).metadata()).format, format);
  }
  await assert.rejects(prepareImage(input, join(dir, 'out.gif')), /jpg, jpeg, png or webp/);
});

test('never overwrites an existing file', async (t) => {
  const dir = scratch(t);
  const input = join(dir, 'in.png');
  await solid(50, 40).png().toFile(input);
  const output = join(dir, 'out.jpg');
  writeFileSync(output, 'keep me');
  await assert.rejects(prepareImage(input, output), /exists/);
  assert.equal(readFileSync(output, 'utf8'), 'keep me');
});
