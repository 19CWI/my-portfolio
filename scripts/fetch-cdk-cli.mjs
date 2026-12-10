// Fetches the reviewed CDK CLI (I3): the aws-cdk tarball pinned by CDK_CLI_VERSION, accepted only
// when its sha512 equals the pnpm-lock.yaml entry, then extracted outside the workspace. It
// automates README one-time setup step 3, and cd-infra's plan job runs it before
// prepare-release.mjs. Node built-ins, npm and tar only; no install scripts run.
//
//   node scripts/fetch-cdk-cli.mjs <dir>
//
// <dir> must be missing or empty. Prints the absolute path of package/bin/cdk, the value for
// PORTFOLIO_CDK_CLI.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CDK_CLI_VERSION } from './prepare-release.mjs';

const PACKAGE = 'aws-cdk';
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** The sha512 integrity of the `aws-cdk@<version>` package entry in pnpm-lock.yaml text. */
export function lockfileIntegrity(lockText, version) {
  const key = PACKAGE + '@' + version;
  const lines = lockText.split(/\r?\n/);
  const found = [];
  lines.forEach((line, index) => {
    const name = line.match(/^ {2}(['"]?)([^'"\s]+)\1:\s*$/)?.[2];
    if (name !== key) return;
    // The entry's own lines are indented deeper; the snapshots section repeats the key as `{}`.
    for (let next = index + 1; /^ {4}\S/.test(lines[next] ?? ''); next += 1) {
      const integrity = lines[next].match(/^ {4}resolution: \{integrity: (\S+?)\}\s*$/)?.[1];
      if (integrity) found.push(integrity);
    }
  });
  if (found.length !== 1) {
    throw new Error(`pnpm-lock.yaml has ${found.length} integrity entries for ${key}; expected 1.`);
  }
  if (!INTEGRITY.test(found[0])) throw new Error(`The ${key} lockfile integrity is not sha512.`);
  return found[0];
}

export const fileIntegrity = (path) =>
  'sha512-' + createHash('sha512').update(readFileSync(path)).digest('base64');

/** The one tarball `npm pack --json` reported, checked against the pinned name and version. */
export function packedFile(packJson, version) {
  const entries = JSON.parse(packJson);
  if (!Array.isArray(entries) || entries.length !== 1) {
    throw new Error('npm pack must report exactly one tarball.');
  }
  const [entry] = entries;
  if (entry.name !== PACKAGE || entry.version !== version) {
    throw new Error(`npm pack returned ${entry.name}@${entry.version}, not ${PACKAGE}@${version}.`);
  }
  if (typeof entry.filename !== 'string' || !/^[\w.-]+\.tgz$/.test(entry.filename)) {
    throw new Error('npm pack reported an unexpected filename.');
  }
  return entry;
}

/** Every archive member must sit under package/ without climbing out of it. */
export function checkMembers(listing) {
  const members = listing.split(/\r?\n/).filter(Boolean);
  const unsafe = members.filter(
    (member) => !member.startsWith('package/') || member.split('/').includes('..'),
  );
  if (members.length === 0 || unsafe.length > 0) {
    throw new Error('The CDK CLI tarball has members outside package/.');
  }
}

const npm = (args, cwd) => {
  const options = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] };
  // npm is npm.cmd on Windows, which needs a shell. Every argument is a constant, so the one
  // command string carries no outside input.
  return process.platform === 'win32'
    ? execFileSync(['npm', ...args].join(' '), { ...options, shell: true })
    : execFileSync('npm', args, options);
};
const tar = (args, cwd) =>
  execFileSync('tar', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/**
 * Packs, checks and extracts the CLI into `dir`. `pack(dir)` returns `npm pack --json` output;
 * `extract` and `list` take the tarball's name relative to `dir`, so tar never parses a drive path.
 */
export function fetchCdkCli(
  dir,
  {
    version = CDK_CLI_VERSION,
    lockText = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8'),
    pack = (cwd) =>
      npm(
        ['pack', PACKAGE + '@' + version, '--ignore-scripts', '--json', '--pack-destination', '.'],
        cwd,
      ),
    list = (file, cwd) => tar(['-tzf', file], cwd),
    extract = (file, cwd) => tar(['-xzf', file], cwd),
  } = {},
) {
  const expected = lockfileIntegrity(lockText, version);
  const target = resolve(dir);
  if (existsSync(target) && readdirSync(target).length > 0) {
    throw new Error(`${target} is not empty; give the CDK CLI a new or empty directory.`);
  }
  mkdirSync(target, { recursive: true });
  const entry = packedFile(pack(target), version);
  // Hash the bytes on disk rather than trusting npm's report of them.
  const actual = fileIntegrity(join(target, entry.filename));
  if (actual !== expected || entry.integrity !== expected) {
    throw new Error(
      `${PACKAGE}@${version} integrity ${actual} does not match pnpm-lock.yaml ${expected}.`,
    );
  }
  checkMembers(list(entry.filename, target));
  extract(entry.filename, target);
  const manifest = JSON.parse(readFileSync(join(target, 'package', 'package.json'), 'utf8'));
  if (manifest.name !== PACKAGE || manifest.version !== version) {
    throw new Error('The extracted package is not ' + PACKAGE + '@' + version + '.');
  }
  const cli = join(target, 'package', 'bin', 'cdk');
  if (!existsSync(cli)) throw new Error('The extracted package has no bin/cdk.');
  return cli;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [dir, ...rest] = process.argv.slice(2);
    if (!dir || rest.length > 0) throw new Error('Usage: node scripts/fetch-cdk-cli.mjs <dir>');
    console.log(fetchCdkCli(dir));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
