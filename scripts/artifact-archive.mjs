// Checks a build artifact's tar before anything is extracted, then extracts it into an empty
// directory. The artifact's SHA256SUMS must be one line naming this archive, with the digest of
// the exact file that is then listed and extracted. Every entry must be a regular file or a
// directory with a relative name and no `..` component: no link, device or FIFO, and nothing that
// lands outside the destination. Node built-ins only: the deploy job doesn't run `pnpm install`.
//
//   node scripts/artifact-archive.mjs --sha256sums <SHA256SUMS> <archive.tar> <empty-or-new-dir>
//
// Exit 0 when extracted, 1 with one line per problem on stderr, 2 on a usage error.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const lines = (text) => text.split(/\r?\n/).filter((line) => line !== '');

/**
 * Problems in an archive, from its `tar -tvf` listing (the first character of each line is the
 * entry type) and its `tar -tf` listing (the names, in the same order). Empty means safe.
 */
export function archiveProblems(verbose, names) {
  const types = lines(verbose).map((line) => line[0]);
  const entries = lines(names);
  if (entries.length === 0) return ['The archive is empty.'];
  if (types.length !== entries.length) {
    return [`The tar listings disagree (${types.length} vs ${entries.length} entries).`];
  }
  const problems = [];
  entries.forEach((name, index) => {
    if (types[index] !== '-' && types[index] !== 'd') {
      problems.push(`"${name}" is not a regular file or directory (type ${types[index]}).`);
    } else if (name.startsWith('/')) {
      problems.push(`"${name}" is an absolute path.`);
    } else if (name.split('/').includes('..')) {
      problems.push(`"${name}" has a .. component.`);
    }
  });
  return problems;
}

/**
 * Throws unless `sha256sums` is exactly one `<sha256>  <name>` line (`*` binary marker allowed)
 * whose name is the archive's file name and whose digest is the archive's SHA-256.
 */
function verifyChecksum(archive, sha256sums) {
  const entries = lines(sha256sums);
  if (entries.length !== 1) {
    throw new Error(
      `SHA256SUMS must have exactly one line, for the archive; it has ${entries.length}.`,
    );
  }
  const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(entries[0]);
  if (!match) throw new Error(`"${entries[0]}" is not a SHA256SUMS line.`);
  const name = basename(archive);
  if (match[2] !== name) throw new Error(`SHA256SUMS names ${match[2]}, not ${name}.`);
  const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (actual !== match[1]) {
    throw new Error(`${name}'s SHA-256 ${actual} does not match SHA256SUMS (${match[1]}).`);
  }
}

/**
 * Verifies `archive` against `sha256sums`, lists and checks it, then extracts it into `dest`,
 * which must be new or empty.
 */
export function extractArchive({ archive, dest, tar, sha256sums }) {
  verifyChecksum(archive, sha256sums);
  const problems = archiveProblems(tar(['-tvf', archive]), tar(['-tf', archive]));
  if (problems.length > 0) throw new Error(problems.join('\n'));
  if (existsSync(dest) && readdirSync(dest).length > 0) {
    throw new Error(`${dest} is not empty; the build is extracted only into an empty directory.`);
  }
  mkdirSync(dest, { recursive: true });
  tar(['-xf', archive, '-C', dest]);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [flag, sumsFile, archive, dest, ...extra] = process.argv.slice(2);
  if (flag !== '--sha256sums' || !sumsFile || !archive || !dest || extra.length > 0) {
    console.error(
      'Usage: node scripts/artifact-archive.mjs --sha256sums <SHA256SUMS> <archive.tar> <empty-or-new-dir>',
    );
    process.exitCode = 2;
  } else {
    try {
      extractArchive({
        archive,
        dest,
        sha256sums: readFileSync(sumsFile, 'utf8'),
        tar: (args) =>
          execFileSync('tar', args, {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'inherit'],
          }),
      });
      console.log(`Verified, checked and extracted ${archive} into ${dest}.`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
