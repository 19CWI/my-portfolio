import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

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

/** A stand-in archive on disk (the stub tar never reads it) and its one-line SHA256SUMS. */
function archiveFile(root, bytes = 'tar bytes') {
  const archive = join(root, 'site.tar');
  writeFileSync(archive, bytes);
  return { archive, sums: `${sha256(bytes)}  site.tar\n` };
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
    const { archive, sums } = archiveFile(root);
    const { tar, calls } = stubTar(GOOD);
    extractArchive({ archive, dest, tar, sha256sums: sums });
    assert.deepEqual(calls, [
      ['-tvf', archive],
      ['-tf', archive],
      ['-xf', archive, '-C', dest],
    ]);
    assert.ok(existsSync(dest));
  });

  // CD-03: the checksum is bound to the exact file that is then listed and extracted.
  it('refuses, before listing, unless SHA256SUMS is one line naming this archive with its digest', (t) => {
    const root = scratch(t);
    const { archive, sums } = archiveFile(root);
    const digest = sums.split(' ')[0];
    const other = sha256('other bytes');
    for (const [manifest, message] of [
      ['', /exactly one line/],
      [`${digest}  other.tar\n`, /names other\.tar, not site\.tar/],
      [`${digest}  site.tar\n${digest}  other.tar\n`, /exactly one line/],
      [`${other}  site.tar\n`, /does not match/],
      ['not a checksum line\n', /not a SHA256SUMS line/],
    ]) {
      const dest = join(root, 'dist');
      const { tar, calls } = stubTar(GOOD);
      assert.throws(
        () => extractArchive({ archive, dest, tar, sha256sums: manifest }),
        message,
        JSON.stringify(manifest),
      );
      assert.deepEqual(calls, [], 'nothing is listed or extracted');
      assert.ok(!existsSync(dest));
    }
    // The binary marker and CRLF line endings are accepted.
    for (const manifest of [`${digest} *site.tar\n`, `${digest}  site.tar\r\n`]) {
      const dest = join(root, 'ok-' + (manifest.includes('*') ? 'binary' : 'crlf'));
      extractArchive({ archive, dest, tar: stubTar(GOOD).tar, sha256sums: manifest });
    }
  });

  it('extracts nothing from an archive with a bad entry', (t) => {
    const root = scratch(t);
    const dest = join(root, 'dist');
    const { archive, sums } = archiveFile(root);
    const { tar, calls } = stubTar([...GOOD, ['lrwxrwxrwx', './evil', ' -> /etc/passwd']]);
    assert.throws(() => extractArchive({ archive, dest, tar, sha256sums: sums }), /\.\/evil/);
    assert.ok(!calls.some((args) => args[0] === '-xf'));
    assert.ok(!existsSync(dest), 'no directory is created for a refused archive');
  });

  it('refuses a destination that already holds files', (t) => {
    const root = scratch(t);
    const { archive, sums } = archiveFile(root);
    const full = join(root, 'full');
    mkdirSync(full);
    writeFileSync(join(full, 'stale.html'), 'old');
    const { tar, calls } = stubTar(GOOD);
    assert.throws(
      () => extractArchive({ archive, dest: full, tar, sha256sums: sums }),
      /not empty/,
    );
    assert.ok(!calls.some((args) => args[0] === '-xf'));
    // An existing empty directory is fine.
    const empty = join(root, 'empty');
    mkdirSync(empty);
    extractArchive({ archive, dest: empty, tar: stubTar(GOOD).tar, sha256sums: sums });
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
      const cli = (archive, dest) => {
        writeFileSync(
          join(root, 'SHA256SUMS'),
          `${sha256(readFileSync(join(root, archive)))}  ${archive}\n`,
        );
        return spawnSync(process.execPath, [CLI, '--sha256sums', 'SHA256SUMS', archive, dest], {
          cwd: root,
          encoding: 'utf8',
        });
      };
      mkdirSync(join(root, 'dist', 'about'), { recursive: true });
      writeFileSync(join(root, 'dist', 'index.html'), '<p>home</p>');
      writeFileSync(join(root, 'dist', 'about', 'index.html'), '<p>about</p>');
      assert.equal(run(['-C', 'dist', '-cf', 'site.tar', '.']).status, 0);
      const ok = cli('site.tar', 'out');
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
      const refused = cli('evil.tar', 'evil-out');
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /evil.*not a regular file/);
      assert.ok(!existsSync(join(root, 'evil-out')));
    },
  );

  it('prints usage unless given --sha256sums, an archive and a destination', () => {
    for (const args of [
      [],
      ['site.tar', 'out'],
      ['--sha256sums', 'SHA256SUMS', 'site.tar'],
      ['--sha256sums', 'SHA256SUMS', 'site.tar', 'out', 'extra'],
      ['site.tar', 'out', '--sha256sums'],
    ]) {
      assert.equal(spawnSync(process.execPath, [CLI, ...args]).status, 2, args.join(' '));
    }
  });
});
