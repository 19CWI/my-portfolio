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
import { join } from 'node:path';
import { test } from 'node:test';
import { publishAssets } from './assets-sync.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-assets-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assetsDir = join(root, 'assets');
  mkdirSync(join(assetsDir, 'images'), { recursive: true });
  writeFileSync(join(assetsDir, 'README.md'), 'Instructions');
  const file = join(assetsDir, 'images', 'photo.png');
  writeFileSync(file, 'approved');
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
      assert.deepEqual(readdirSync(args[2]), ['images']);
      const staged = join(args[2], 'images', 'photo.png');
      assert.equal(readFileSync(staged, 'utf8'), 'approved');
      assert.equal(statSync(staged).mtimeMs, statSync(file).mtimeMs);
    }
  };
  return { root, assetsDir, manifest, calls, options: { assetsDir, aws, log() {} } };
}

test('publishes only approved files and skips deletion by default', (t) => {
  const { options, calls } = fixture(t);
  publishAssets(options);
  assert.equal(calls.length, 3);
  assert.ok(calls[1].includes('--no-follow-symlinks'));
  assert.ok(!calls[1].includes('--delete'));
  assert.equal(calls[2][1], 'create-invalidation');
});

test('requires explicit pruning and skips invalidation during a dry run', (t) => {
  const { options, calls } = fixture(t);
  publishAssets({ ...options, prune: true, dryRun: true });
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('--delete'));
  assert.ok(calls[1].includes('--dryrun'));
});

test('a fresh checkout and an empty manifest cannot prune any files', (t) => {
  const { options, assetsDir, manifest, calls } = fixture(t);
  rmSync(join(assetsDir, 'publish.json'));
  assert.throws(() => publishAssets({ ...options, prune: true }), /publish.json/);
  manifest([]);
  assert.throws(() => publishAssets({ ...options, prune: true }), /empty/i);
  assert.equal(calls.length, 0);
});

test('rejects absolute paths, parent paths and internal control files before AWS', (t) => {
  const { options, manifest, calls } = fixture(t);
  for (const invalid of [
    '../private.txt',
    '/private.txt',
    'C:/private.txt',
    'README.md',
    'publish.json',
  ]) {
    manifest([invalid]);
    assert.throws(() => publishAssets(options), /invalid media path/i);
  }
  assert.equal(calls.length, 0);
});

test('does not follow directory links in the publication tree', (t) => {
  const { options, root, assetsDir, manifest, calls } = fixture(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'private.txt'), 'private');
  symlinkSync(
    outside,
    join(assetsDir, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  manifest(['linked/private.txt']);
  assert.throws(() => publishAssets(options), /symbolic link/i);
  assert.equal(calls.length, 0);
});
