import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  checkMembers,
  fetchCdkCli,
  fileIntegrity,
  lockfileIntegrity,
  packedFile,
} from './fetch-cdk-cli.mjs';
import { CDK_CLI_VERSION } from './prepare-release.mjs';

const VERSION = '2.1149.0';
const sri = (fill) => 'sha512-' + fill.repeat(86) + '==';

const lock = (integrity, { quoted = false } = {}) => {
  const key = quoted ? `'aws-cdk@${VERSION}'` : `aws-cdk@${VERSION}`;
  return [
    'packages:',
    '',
    '  aws-cdk-lib@2.200.0:',
    `    resolution: {integrity: ${sri('B')}}`,
    '',
    '  aws-cdk@2.1148.0:',
    `    resolution: {integrity: ${sri('C')}}`,
    '',
    `  ${key}:`,
    `    resolution: {integrity: ${integrity}}`,
    "    engines: {node: '>= 18.0.0'}",
    '    hasBin: true',
    '',
    'snapshots:',
    '',
    `  ${key}: {}`,
    '',
  ].join('\n');
};

const scratch = mkdtempSync(join(tmpdir(), 'fetch-cdk-cli-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A real tarball shaped like the npm package, built with tar relative to its own directory. */
function tarball(name, { version = VERSION, extra } = {}) {
  const root = join(scratch, name);
  mkdirSync(join(root, 'package', 'bin'), { recursive: true });
  writeFileSync(
    join(root, 'package', 'package.json'),
    JSON.stringify({ name: 'aws-cdk', version }),
  );
  writeFileSync(join(root, 'package', 'bin', 'cdk'), '#!/usr/bin/env node\n');
  const members = ['package'];
  if (extra) {
    writeFileSync(join(root, extra), 'x');
    members.push(extra);
  }
  const file = `aws-cdk-${version}.tgz`;
  execFileSync('tar', ['-czf', file, ...members], { cwd: root });
  return join(root, file);
}

/** Stands in for `npm pack`: copies the tarball into the destination and reports it. */
const packing =
  (source, overrides = {}) =>
  (cwd) => {
    const filename = `aws-cdk-${VERSION}.tgz`;
    copyFileSync(source, join(cwd, filename));
    return JSON.stringify([
      {
        name: 'aws-cdk',
        version: VERSION,
        filename,
        integrity: fileIntegrity(source),
        ...overrides,
      },
    ]);
  };

describe('lockfileIntegrity', () => {
  it('reads the pinned package entry, ignoring other versions and the snapshot', () => {
    assert.equal(lockfileIntegrity(lock(sri('A')), VERSION), sri('A'));
    assert.equal(lockfileIntegrity(lock(sri('A'), { quoted: true }), VERSION), sri('A'));
    assert.equal(lockfileIntegrity(lock(sri('A')).replaceAll('\n', '\r\n'), VERSION), sri('A'));
  });

  it('refuses a missing, duplicated or non-sha512 entry', () => {
    assert.throws(() => lockfileIntegrity(lock(sri('A')), '2.1150.0'), /0 integrity entries/);
    const twice = lock(sri('A')).replace(
      'snapshots:',
      `  aws-cdk@${VERSION}:\n    resolution: {integrity: ${sri('D')}}\n\nsnapshots:`,
    );
    assert.throws(() => lockfileIntegrity(twice, VERSION), /2 integrity entries/);
    assert.throws(() => lockfileIntegrity(lock('sha1-abc='), VERSION), /not sha512/);
  });

  it('finds the pin in the real lockfile', () => {
    const real = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8');
    assert.match(lockfileIntegrity(real, CDK_CLI_VERSION), /^sha512-/);
  });
});

describe('packedFile and checkMembers', () => {
  it('accept one pinned tarball and refuse anything else', () => {
    const entry = { name: 'aws-cdk', version: VERSION, filename: 'aws-cdk-2.1149.0.tgz' };
    assert.equal(packedFile(JSON.stringify([entry]), VERSION).filename, entry.filename);
    assert.throws(() => packedFile('[]', VERSION), /exactly one/);
    assert.throws(() => packedFile(JSON.stringify([entry, entry]), VERSION), /exactly one/);
    assert.throws(
      () => packedFile(JSON.stringify([{ ...entry, name: 'aws-cdk-lib' }]), VERSION),
      /not aws-cdk@/,
    );
    assert.throws(
      () => packedFile(JSON.stringify([{ ...entry, version: '2.1148.0' }]), VERSION),
      /not aws-cdk@/,
    );
    assert.throws(
      () => packedFile(JSON.stringify([{ ...entry, filename: '../x.tgz' }]), VERSION),
      /unexpected filename/,
    );
  });

  it('refuse members outside package/', () => {
    checkMembers('package/\npackage/bin/cdk\n');
    assert.throws(() => checkMembers(''), /outside package/);
    assert.throws(() => checkMembers('package/bin/cdk\nevil\n'), /outside package/);
    assert.throws(() => checkMembers('package/../evil\n'), /outside package/);
  });
});

describe('fetchCdkCli', () => {
  it('extracts a tarball that matches the lockfile and returns bin/cdk', () => {
    const source = tarball('good');
    const dir = join(scratch, 'out-good');
    const cli = fetchCdkCli(dir, {
      version: VERSION,
      lockText: lock(fileIntegrity(source)),
      pack: packing(source),
    });
    assert.equal(cli, join(dir, 'package', 'bin', 'cdk'));
    assert.ok(existsSync(cli));
  });

  it('refuses a mismatching pack before extracting anything', () => {
    const source = tarball('mismatch');
    const dir = join(scratch, 'out-mismatch');
    assert.throws(
      () => fetchCdkCli(dir, { version: VERSION, lockText: lock(sri('A')), pack: packing(source) }),
      /does not match pnpm-lock.yaml/,
    );
    assert.equal(existsSync(join(dir, 'package')), false);
  });

  it('hashes the bytes on disk, not npm’s report of them', () => {
    const source = tarball('reported');
    const dir = join(scratch, 'out-reported');
    assert.throws(
      () =>
        fetchCdkCli(dir, {
          version: VERSION,
          lockText: lock(sri('A')),
          pack: packing(source, { integrity: sri('A') }),
        }),
      /does not match/,
    );
    assert.equal(existsSync(join(dir, 'package')), false);
  });

  it('refuses a matching tarball with members outside package/', () => {
    const source = tarball('extra', { extra: 'evil' });
    const dir = join(scratch, 'out-extra');
    assert.throws(
      () =>
        fetchCdkCli(dir, {
          version: VERSION,
          lockText: lock(fileIntegrity(source)),
          pack: packing(source),
        }),
      /outside package/,
    );
    assert.equal(existsSync(join(dir, 'package')), false);
  });

  it('refuses a non-empty directory', () => {
    const dir = join(scratch, 'out-busy');
    mkdirSync(dir);
    writeFileSync(join(dir, 'stale'), '');
    let packed = false;
    assert.throws(
      () =>
        fetchCdkCli(dir, {
          version: VERSION,
          lockText: lock(sri('A')),
          pack: () => {
            packed = true;
            return '[]';
          },
        }),
      /not empty/,
    );
    assert.equal(packed, false);
  });
});
