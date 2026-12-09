// The digest of a build tree, so a release record can say exactly which build is live (I1b).
// Node built-ins only: the deploy jobs don't run `pnpm install`.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Every regular file under `dir`, as `/`-separated relative paths. Throws on anything else
 * (a symbolic link or junction, a socket, a device), checked with lstat so a link is never
 * followed: what is digested is exactly what a no-follow upload sends.
 */
export function regularFiles(dir) {
  const files = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      const stats = lstatSync(path);
      if (stats.isDirectory()) walk(path);
      else if (stats.isFile()) files.push(relative(dir, path).replaceAll('\\', '/'));
      else {
        throw new Error(
          `${relative(dir, path).replaceAll('\\', '/')} is not a regular file or directory.`,
        );
      }
    }
  };
  walk(dir);
  return files.toSorted();
}

/**
 * SHA-256 over the sorted `<relative path>\0<sha256 of content>\n` lines of every file under
 * `dir`, with `/` separators, so the same tree gives the same digest on any machine.
 */
export function treeDigest(dir) {
  const lines = regularFiles(dir)
    .map((name) => `${name}\0${sha256(readFileSync(join(dir, name)))}\n`)
    .toSorted();
  return sha256(lines.join(''));
}
