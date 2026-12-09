import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { archiveProblems, extractArchive } from './artifact-archive.mjs';

const CLI = fileURLToPath(new URL('./artifact-archive.mjs', import.meta.url));

/** One `tar -tvf` line in GNU tar's format. */
const entry = (mode, name, extra = '') =>
  `${mode} runner/runner   12 2026-12-09 10:00 ${name}${extra}`;
const listing = (rows) => ({
  verbose: rows.map(([mode, name, extra]) => entry(mode, name, extra)).join('\n') + '\n',
  names: rows.map(([, name]) => name).join('\n') + '\n',
});
const GOOD = [
  ['drwxr-xr-x', './'],
  ['-rw-r--r--', './index.html'],
  ['drwxr-xr-x', './about/'],
  ['-rw-r--r--', './about/index.html'],
  ['drwxr-xr-x', './static/'],
  ['-rw-r--r--', './static/app-1234.js'],
];

/** A stub `tar` that answers the listings and records every call. */
function stubTar(rows) {
  const { verbose, names } = listing(rows);
  const calls = [];
  const tar = (args) => {
    calls.push(args);
    if (args[0] === '-tvf') return verbose;
    if (args[0] === '-tf') return names;
    return '';
  };
  return { tar, calls };
}

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'artifact-archive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

describe('artifact-archive', () => {
  it('accepts only regular files and directories with relative, ..-free names', () => {
    const { verbose, names } = listing(GOOD);
    assert.deepEqual(archiveProblems(verbose, names), []);
    for (const [rows, message] of [
      [[...GOOD, ['lrwxrwxrwx', './evil', ' -> /etc/passwd']], /\.\/evil.*not a regular file/],
      [[...GOOD, ['hrw-r--r--', './copy', ' link to ./index.html']], /\.\/copy.*not a regular/],
      [[...GOOD, ['crw-r--r--', './dev']], /\.\/dev.*not a regular/],
      [[...GOOD, ['prw-r--r--', './fifo']], /\.\/fifo.*not a regular/],
      [[...GOOD, ['-rw-r--r--', '/etc/cron.d/x']], /\/etc\/cron\.d\/x.*absolute/],
      [[...GOOD, ['-rw-r--r--', '../outside']], /\.\.\/outside.*\.\./],
      [[...GOOD, ['-rw-r--r--', './static/../../outside']], /\.\..*\.\./],
      [[...GOOD, ['drwxr-xr-x', './a/..']], /\.\/a\/\.\..*\.\./],
    ]) {
      const { verbose: v, names: n } = listing(rows);
      const problems = archiveProblems(v, n);
      assert.equal(problems.length, 1, rows.at(-1).join(' '));
      assert.match(problems[0], message);
    }
    // A name that only contains dots is fine; a component that is exactly .. is not.
    const dotted = listing([...GOOD, ['-rw-r--r--', './a..b/..c']]);
    assert.deepEqual(archiveProblems(dotted.verbose, dotted.names), []);
  });

  it('refuses an empty archive or listings that disagree', () => {
    assert.match(archiveProblems('', '').join(), /empty/);
    const { verbose, names } = listing(GOOD);
    assert.match(archiveProblems(verbose, names + 'extra\n').join(), /listings disagree/);
  });

  it('lists, then extracts into a new empty directory only when every entry passes', (t) => {
    const root = scratch(t);
    const dest = join(root, 'frontend', 'dist');
    const { tar, calls } = stubTar(GOOD);
    extractArchive({ archive: 'site.tar', dest, tar });
    assert.deepEqual(calls, [
      ['-tvf', 'site.tar'],
      ['-tf', 'site.tar'],
      ['-xf', 'site.tar', '-C', dest],
    ]);
    assert.ok(existsSync(dest));
  });

  it('extracts nothing from an archive with a bad entry', (t) => {
    const root = scratch(t);
    const dest = join(root, 'dist');
    const { tar, calls } = stubTar([...GOOD, ['lrwxrwxrwx', './evil', ' -> /etc/passwd']]);
    assert.throws(() => extractArchive({ archive: 'site.tar', dest, tar }), /\.\/evil/);
    assert.ok(!calls.some((args) => args[0] === '-xf'));
    assert.ok(!existsSync(dest), 'no directory is created for a refused archive');
  });

  it('refuses a destination that already holds files', (t) => {
    const root = scratch(t);
    writeFileSync(join(root, 'stale.html'), 'old');
    const { tar, calls } = stubTar(GOOD);
    assert.throws(() => extractArchive({ archive: 'site.tar', dest: root, tar }), /not empty/);
    assert.ok(!calls.some((args) => args[0] === '-xf'));
    // An existing empty directory is fine.
    const empty = join(root, 'empty');
    mkdirSync(empty);
    extractArchive({ archive: 'site.tar', dest: empty, tar: stubTar(GOOD).tar });
  });

  // End to end with the platform's own tar (GNU tar on the runner): paths stay relative to the
  // working directory, so a Windows drive letter never reaches GNU tar.
  const tarVersion = spawnSync('tar', ['--version'], { encoding: 'utf8' });
  it(
    'checks and extracts a real archive, and refuses a real symbolic link',
    { skip: tarVersion.status !== 0 && 'no tar on PATH' },
    (t) => {
      const root = scratch(t);
      const run = (args) => spawnSync('tar', args, { cwd: root, encoding: 'utf8' });
      mkdirSync(join(root, 'dist', 'about'), { recursive: true });
      writeFileSync(join(root, 'dist', 'index.html'), '<p>home</p>');
      writeFileSync(join(root, 'dist', 'about', 'index.html'), '<p>about</p>');
      assert.equal(run(['-C', 'dist', '-cf', 'site.tar', '.']).status, 0);
      const ok = spawnSync(process.execPath, [CLI, 'site.tar', 'out'], {
        cwd: root,
        encoding: 'utf8',
      });
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(readFileSync(join(root, 'out', 'about', 'index.html'), 'utf8'), '<p>about</p>');

      let linked = true;
      try {
        symlinkSync('index.html', join(root, 'dist', 'evil'));
      } catch {
        linked = false;
      }
      if (!linked) return t.skip('this machine cannot create symbolic links');
      assert.equal(run(['-C', 'dist', '-cf', 'evil.tar', '.']).status, 0);
      const refused = spawnSync(process.execPath, [CLI, 'evil.tar', 'evil-out'], {
        cwd: root,
        encoding: 'utf8',
      });
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /evil.*not a regular file/);
      assert.ok(!existsSync(join(root, 'evil-out')));
    },
  );

  it('prints usage for anything but an archive and a destination', () => {
    for (const args of [[], ['site.tar'], ['site.tar', 'out', 'extra']]) {
      assert.equal(spawnSync(process.execPath, [CLI, ...args]).status, 2, args.join(' '));
    }
  });
});
