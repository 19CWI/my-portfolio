import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { createRelease, fingerprint, verifyRelease } from './release-assembly.mjs';

const identity = { repository: 'example/portfolio', commit: 'a'.repeat(40), run: '123' };
const target = { stack: 'PortfolioStack', account: '123456789012', region: 'us-east-1' };
const bucket = 'cdk-portfolio-assets-123456789012-us-east-1';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const cdkKey = 'b'.repeat(64) + '.zip';
const templateKey = 'c'.repeat(64) + '.json';

/** A CDK-shaped assembly with one directory asset that the stack's Lambda reads. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-packaging-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  mkdirSync(join(source, 'asset.code', 'lib'), { recursive: true });
  const json = (name, value) => writeFileSync(join(source, name), JSON.stringify(value));
  json('manifest.json', {
    artifacts: {
      [target.stack]: {
        type: 'aws:cloudformation:stack',
        environment: 'aws://' + target.account + '/' + target.region,
        properties: {
          templateFile: 'stack.template.json',
          stackTemplateAssetObjectUrl: 's3://' + bucket + '/' + templateKey,
        },
      },
      assets: { type: 'cdk:asset-manifest', properties: { file: 'stack.assets.json' } },
    },
  });
  json('stack.template.json', {
    Resources: {
      Fn: {
        Type: 'AWS::Lambda::Function',
        Properties: { Code: { S3Bucket: bucket, S3Key: cdkKey } },
        Metadata: { 'aws:asset:path': 'asset.code' },
      },
    },
  });
  const destination = (objectKey) => ({ d: { bucketName: bucket, objectKey } });
  json('stack.assets.json', {
    files: {
      code: { source: { path: 'asset.code', packaging: 'zip' }, destinations: destination(cdkKey) },
      template: {
        source: { path: 'stack.template.json', packaging: 'file' },
        destinations: destination(templateKey),
      },
    },
  });
  writeFileSync(join(source, 'asset.code', 'main.js'), 'exports.handler = 1;');
  writeFileSync(join(source, 'asset.code', 'lib', 'util.js'), 'module.exports = 2;');
  return { root, source };
}

/** Central directory records of a zip: name, method, CRC, sizes, attributes and local data. */
function zipEntries(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const entries = [];
  let at = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < buffer.readUInt16LE(end + 10); index++) {
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const compressed = buffer.readUInt32LE(at + 20);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    entries.push({
      name: buffer.toString('utf8', at + 46, at + 46 + nameLength),
      madeBy: buffer.readUInt16LE(at + 4) >> 8,
      method: buffer.readUInt16LE(at + 10),
      crc: buffer.readUInt32LE(at + 16),
      size: buffer.readUInt32LE(at + 24),
      mode: buffer.readUInt32LE(at + 38) >>> 16,
      data: inflateRawSync(buffer.subarray(start, start + compressed)),
      localCrc: buffer.readUInt32LE(local + 14),
    });
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return entries;
}

const read = (release, name) => JSON.parse(readFileSync(join(release, 'assembly', name), 'utf8'));

test('packages directory assets in the build and fingerprints the archives', (t) => {
  const { root, source } = fixture(t);
  const release = join(root, 'release');
  const { digest } = createRelease(source, release, identity);

  const { files } = read(release, 'stack.assets.json');
  const { path, packaging } = files.code.source;
  assert.equal(packaging, 'file');
  assert.equal(existsSync(join(release, 'assembly', 'asset.code')), false);
  const archive = readFileSync(join(release, 'assembly', path));

  // The object key names the archive's own digest, so an object already in the bucket under that
  // key is the same archive and cdk-assets may skip uploading it.
  const key = sha256(archive) + '.zip';
  assert.equal(files.code.destinations.d.objectKey, key);
  const template = read(release, 'stack.template.json');
  assert.equal(template.Resources.Fn.Properties.Code.S3Key, key);
  assert.doesNotMatch(JSON.stringify(template), new RegExp(cdkKey));

  const templateBytes = readFileSync(join(release, 'assembly', 'stack.template.json'));
  const newTemplateKey = sha256(templateBytes) + '.json';
  assert.equal(files.template.destinations.d.objectKey, newTemplateKey);
  assert.equal(
    read(release, 'manifest.json').artifacts[target.stack].properties.stackTemplateAssetObjectUrl,
    's3://' + bucket + '/' + newTemplateKey,
  );

  // Readable, Unix-attributed, CRC-correct entries with the source contents.
  assert.deepEqual(
    zipEntries(archive).map(({ name, madeBy, method, mode, data, crc, localCrc, size }) => {
      assert.equal(crc, crc32(data));
      assert.equal(localCrc, crc);
      assert.equal(size, data.length);
      return { name, madeBy, method, mode: mode.toString(8), text: data.toString() };
    }),
    [
      { name: 'lib/util.js', madeBy: 3, method: 8, mode: '100644', text: 'module.exports = 2;' },
      { name: 'main.js', madeBy: 3, method: 8, mode: '100644', text: 'exports.handler = 1;' },
    ],
  );

  assert.equal(verifyRelease(release, { ...identity, ...target, digest }).metadata.digest, digest);
  const again = createRelease(source, join(root, 'again'), identity);
  assert.equal(again.digest, digest, 'packaging is deterministic');
});

test('rejects a release that leaves directory assets for the publisher to package', (t) => {
  const { root, source } = fixture(t);
  const release = join(root, 'release');
  mkdirSync(release);
  const assembly = join(release, 'assembly');
  // A hand-made release that skipped build-time packaging, with a correct digest.
  createRelease(source, join(root, 'packaged'), identity);
  rmSync(join(root, 'packaged'), { recursive: true });
  mkdirSync(assembly);
  for (const name of ['manifest.json', 'stack.template.json', 'stack.assets.json']) {
    writeFileSync(join(assembly, name), readFileSync(join(source, name)));
  }
  mkdirSync(join(assembly, 'asset.code'));
  writeFileSync(join(assembly, 'asset.code', 'main.js'), 'exports.handler = 1;');
  const digest = fingerprint(assembly);
  writeFileSync(join(release, 'release.json'), JSON.stringify({ ...identity, digest }));
  assert.throws(
    () => verifyRelease(release, { ...identity, ...target, digest }),
    /packaged when the release is built/i,
  );
});
