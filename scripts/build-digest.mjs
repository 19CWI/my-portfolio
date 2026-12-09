// The digest of a build tree, so a release record can say exactly which build is live (I1b).
// Node built-ins only: the deploy jobs don't run `pnpm install`.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * SHA-256 over the sorted `<relative path>\0<sha256 of content>\n` lines of every file under
 * `dir`, with `/` separators, so the same tree gives the same digest on any machine.
 */
export function treeDigest(dir) {
  const lines = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const name = relative(dir, path).replaceAll('\\', '/');
      return `${name}\0${sha256(readFileSync(path))}\n`;
    })
    .toSorted();
  return sha256(lines.join(''));
}
