import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { COMPONENT_PATHS, CONTROL_PATHS, SHARED_PATHS, supersededBy } from './cd-freshness.mjs';

const CLI = fileURLToPath(new URL('cd-freshness.mjs', import.meta.url));
const BASE_FILES = [
  'frontend/src/a.ts',
  'backend/src/a.ts',
  'infra/lib/a.ts',
  'infra/bootstrap/toolkit.mjs',
  'packages/shared/src/a.ts',
  'docs/a.md',
  'turbo.json',
  'tsconfig.base.json',
  'package.json',
];

/** git with a throwaway identity and no signing, in `cwd`. */
const run = (cwd, ...args) =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();

/** A bare origin and a clone at the base commit; `push(path)` lands a later commit on origin/main. */
function repos(t) {
  const root = mkdtempSync(join(tmpdir(), 'cd-freshness-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const author = join(root, 'author');
  const runner = join(root, 'runner');
  run(root, 'init', '-q', '--bare', '-b', 'main', origin);
  run(root, 'clone', '-q', origin, author);
  run(author, 'checkout', '-q', '-b', 'main');
  let counter = 0;
  const commit = (...paths) => {
    for (const path of paths) {
      mkdirSync(dirname(join(author, path)), { recursive: true });
      writeFileSync(join(author, path), String(++counter));
    }
    run(author, 'add', '-A');
    run(author, 'commit', '-q', '-m', 'change ' + paths.join(' '));
    run(author, 'push', '-q', 'origin', 'main');
    return run(author, 'rev-parse', 'HEAD');
  };
  const base = commit(...BASE_FILES);
  run(root, 'clone', '-q', origin, runner);
  const git = (args) => run(runner, ...args);
  /** Rewrites main: reset to the base and force-push a different commit. */
  const rewrite = () => {
    run(author, 'reset', '-q', '--hard', base);
    writeFileSync(join(author, 'docs', 'rewritten.md'), 'rewritten');
    run(author, 'add', '-A');
    run(author, 'commit', '-q', '-m', 'rewritten');
    run(author, 'push', '-q', '--force', 'origin', 'main');
  };
  /** A commit pushed only to a side branch, never to main. */
  const sideCommit = () => {
    run(author, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(author, 'frontend', 'src', 'side.ts'), 'side');
    run(author, 'add', '-A');
    run(author, 'commit', '-q', '-m', 'side');
    run(author, 'push', '-q', 'origin', 'side');
    const sha = run(author, 'rev-parse', 'HEAD');
    run(author, 'checkout', '-q', 'main');
    return sha;
  };
  return { base, commit, git, rewrite, sideCommit, runner, root };
}

function cli(cwd, args, root) {
  const output = join(root, 'output.txt');
  const summary = join(root, 'summary.md');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  });
  return {
    status: result.status,
    stderr: result.stderr,
    output: readFileSync(output, 'utf8'),
    summary: readFileSync(summary, 'utf8'),
  };
}

const failing = () => {
  throw new Error('git failed');
};

describe('cd-freshness', () => {
  it('lists the shared build inputs and each component’s paths', () => {
    assert.deepEqual(SHARED_PATHS, [
      'packages/shared/',
      'pnpm-lock.yaml',
      'package.json',
      'pnpm-workspace.yaml',
      'turbo.json',
      'tsconfig.base.json',
      '.nvmrc',
    ]);
    assert.deepEqual(CONTROL_PATHS.frontend, [
      '.github/workflows/cd-frontend.yml',
      'scripts/frontend-deploy.mjs',
      'scripts/csp-coverage.mjs',
      'scripts/build-digest.mjs',
      'scripts/artifact-archive.mjs',
      'scripts/cd-freshness.mjs',
    ]);
    assert.deepEqual(CONTROL_PATHS.backend, [
      '.github/workflows/cd-backend.yml',
      'scripts/cd-freshness.mjs',
    ]);
    assert.deepEqual(COMPONENT_PATHS.frontend, [
      'frontend/',
      ...SHARED_PATHS,
      ...CONTROL_PATHS.frontend,
    ]);
    assert.deepEqual(COMPONENT_PATHS.backend, [
      'backend/',
      ...SHARED_PATHS,
      ...CONTROL_PATHS.backend,
    ]);
    assert.deepEqual(
      COMPONENT_PATHS.infra.toSorted(),
      [
        ...new Set([
          'infra/',
          ':(exclude)infra/bootstrap/',
          'frontend/',
          'backend/',
          ...SHARED_PATHS,
          ...CONTROL_PATHS.frontend,
          ...CONTROL_PATHS.backend,
        ]),
      ].toSorted(),
    );
  });

  it('is superseded only by a later commit under the component’s paths', (t) => {
    const { base, commit, git } = repos(t);
    assert.equal(supersededBy({ sha: base, component: 'frontend', git }), null);
    commit('docs/b.md');
    commit('infra/lib/b.ts');
    assert.equal(supersededBy({ sha: base, component: 'frontend', git }), null);
    assert.equal(supersededBy({ sha: base, component: 'backend', git }), null);
    const later = commit('frontend/src/b.ts');
    const newest = commit('frontend/src/c.ts');
    assert.equal(supersededBy({ sha: base, component: 'frontend', git }), newest);
    assert.equal(supersededBy({ sha: later, component: 'frontend', git }), newest);
    assert.equal(supersededBy({ sha: newest, component: 'frontend', git }), null);
    assert.equal(supersededBy({ sha: base, component: 'backend', git }), null);
  });

  it('a shared build input supersedes both components', (t) => {
    for (const path of ['packages/shared/src/b.ts', 'turbo.json', 'tsconfig.base.json']) {
      const { base, commit, git } = repos(t);
      const sha = commit(path);
      for (const component of ['frontend', 'backend', 'infra']) {
        assert.equal(supersededBy({ sha: base, component, git }), sha, `${path} ${component}`);
      }
    }
  });

  it('a later frontend or backend commit supersedes infra, and a toolkit commit does not', (t) => {
    const { base, commit, git } = repos(t);
    commit('infra/bootstrap/toolkit.mjs');
    assert.equal(supersededBy({ sha: base, component: 'infra', git }), null);
    const backend = commit('backend/src/b.ts');
    assert.equal(supersededBy({ sha: base, component: 'infra', git }), backend);
    const frontend = commit('frontend/src/b.ts');
    assert.equal(supersededBy({ sha: base, component: 'infra', git }), frontend);
  });

  it('writes superseded= and a step summary, and refuses with --refuse', (t) => {
    const { base, commit, runner, root } = repos(t);
    const fresh = cli(runner, [base, 'frontend'], root);
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(fresh.output, 'superseded=\n');
    assert.equal(fresh.summary, '');
    assert.equal(cli(runner, ['--refuse', base, 'infra'], root).status, 0);

    const newer = commit('frontend/src/b.ts');
    const stale = cli(runner, [base, 'frontend'], root);
    assert.equal(stale.status, 0, stale.stderr);
    assert.equal(stale.output, `superseded=${newer}\n`);
    assert.equal(
      stale.summary.trim(),
      `Superseded by \`${newer}\`: its own cd-frontend run deploys it; re-run that run if it was cancelled or failed.`,
    );
    const refused = cli(runner, ['--refuse', base, 'frontend'], root);
    assert.equal(refused.status, 1);
    assert.match(
      refused.stderr,
      new RegExp(
        `Superseded by \`${newer}\`: re-plan from main \\(\`gh workflow run cd-infra\\.yml --ref main\`\\)`,
      ),
    );
    assert.equal(cli(runner, ['--refuse', base, 'infra'], root).status, 1);
  });

  it('a later deployment-control commit supersedes the deploys it controls', (t) => {
    const cases = [
      ['scripts/frontend-deploy.mjs', ['frontend', 'infra'], ['backend']],
      ['scripts/cd-freshness.mjs', ['frontend', 'backend', 'infra'], []],
      ['.github/workflows/cd-backend.yml', ['backend', 'infra'], ['frontend']],
    ];
    for (const [path, superseded, untouched] of cases) {
      const { base, commit, git } = repos(t);
      const sha = commit(path);
      for (const component of superseded) {
        assert.equal(supersededBy({ sha: base, component, git }), sha, `${path} ${component}`);
      }
      for (const component of untouched) {
        assert.equal(supersededBy({ sha: base, component, git }), null, `${path} ${component}`);
      }
    }
  });

  it('fails closed when the commit is no longer, or never was, on main', (t) => {
    {
      const { commit, git, rewrite, runner, root } = repos(t);
      const candidate = commit('frontend/src/b.ts');
      git(['fetch', '-q', 'origin']);
      rewrite();
      assert.throws(
        () => supersededBy({ sha: candidate, component: 'frontend', git }),
        new RegExp(`${candidate} is not on origin/main; nothing to deploy`),
      );
      for (const args of [
        [candidate, 'frontend'],
        ['--refuse', candidate, 'infra'],
      ]) {
        const result = cli(runner, args, root);
        assert.equal(result.status, 1, args.join(' '));
        assert.match(result.stderr, /is not on origin\/main; nothing to deploy/);
        assert.equal(result.output, '');
      }
    }
    {
      const { git, sideCommit, runner, root } = repos(t);
      const side = sideCommit();
      git(['fetch', '-q', 'origin', 'side']);
      const result = cli(runner, [side, 'frontend'], root);
      assert.equal(result.status, 1);
      assert.match(result.stderr, new RegExp(`${side} is not on origin/main; nothing to deploy`));
      assert.equal(result.output, '');
      // An unknown object is a git error, not "not an ancestor", and still fails.
      const unknown = cli(runner, ['f'.repeat(40), 'frontend'], root);
      assert.equal(unknown.status, 1);
      assert.match(unknown.stderr, /git failed/);
      assert.doesNotMatch(unknown.stderr, /nothing to deploy/);
    }
  });

  it('never answers when git fails', (t) => {
    const { base, root } = repos(t);
    // Not a git repository: the fetch fails, so the CLI exits 1 and writes no answer.
    const outside = join(root, 'not-a-repo');
    mkdirSync(outside);
    for (const args of [
      [base, 'frontend'],
      ['--refuse', base, 'infra'],
    ]) {
      const result = cli(outside, args, root);
      assert.equal(result.status, 1, args.join(' '));
      assert.equal(result.output, '');
    }
    assert.throws(
      () => supersededBy({ sha: base, component: 'frontend', git: failing }),
      /git failed/,
    );
  });

  it('rejects a bad SHA or component', (t) => {
    const { base, runner, root } = repos(t);
    for (const args of [
      ['abc', 'frontend'],
      [base, 'infra'],
      [base, 'terraform'],
      ['--refuse', base, 'terraform'],
      [base],
    ]) {
      assert.equal(cli(runner, args, root).status, 2, args.join(' '));
    }
  });

  // A superseded direct deploy skips on the assumption that the newer commit triggered its own run,
  // so each CD workflow's push paths must equal the freshness paths. Until G3 and H3 add push
  // triggers, a workflow without one (or a missing file) has nothing to compare.
  it('the CD push paths match the freshness paths', (t) => {
    let compared = 0;
    for (const component of ['frontend', 'backend']) {
      const file = new URL(`../.github/workflows/cd-${component}.yml`, import.meta.url);
      if (!existsSync(file)) continue;
      const source = readFileSync(file, 'utf8');
      const push = /^ {2}push:\r?\n((?: {4}.*\r?\n)+)/m.exec(source)?.[1];
      if (!push) continue;
      const paths = /^ {4}paths:\r?\n((?: {6}- .*\r?\n)+)/m.exec(push)?.[1];
      assert.ok(paths, `cd-${component}.yml: a push trigger needs paths`);
      const listed = [...paths.matchAll(/^ {6}- ['"]?([^'"\r\n]+)['"]?\r?$/gm)].map((match) =>
        match[1].replace(/\*\*$/, ''),
      );
      assert.deepEqual(listed.toSorted(), COMPONENT_PATHS[component].toSorted(), component);
      compared += 1;
    }
    if (compared === 0) t.skip('no CD workflow has a push trigger yet (G3, H3)');
  });
});
