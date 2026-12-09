import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { treeDigest } from './build-digest.mjs';

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'build-digest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return root;
}

const FILES = { 'index.html': 'a', 'about/index.html': 'b', 'static/app.js': 'c' };

describe('treeDigest', () => {
  it('is equal for the same tree in any file order', (t) => {
    const reversed = Object.fromEntries(Object.entries(FILES).toReversed());
    assert.equal(treeDigest(tree(t, FILES)), treeDigest(tree(t, reversed)));
    assert.match(treeDigest(tree(t, FILES)), /^[0-9a-f]{64}$/);
  });

  it('differs on one changed byte, a renamed file or an added file', (t) => {
    const base = treeDigest(tree(t, FILES));
    assert.notEqual(base, treeDigest(tree(t, { ...FILES, 'static/app.js': 'd' })));
    const { 'about/index.html': about, ...rest } = FILES;
    assert.notEqual(base, treeDigest(tree(t, { ...rest, 'about/home.html': about })));
    assert.notEqual(base, treeDigest(tree(t, { ...FILES, 'robots.txt': '' })));
  });

  it('hashes sorted "<relative path>\\0<sha256>\\n" lines with forward slashes', async (t) => {
    const { createHash } = await import('node:crypto');
    const sha = (text) => createHash('sha256').update(text).digest('hex');
    const lines = Object.entries(FILES)
      .map(([path, contents]) => `${path}\0${sha(contents)}\n`)
      .toSorted()
      .join('');
    assert.equal(treeDigest(tree(t, FILES)), sha(lines));
  });
});
