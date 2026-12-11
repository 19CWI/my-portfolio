import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CHAINED_PATHS,
  COMPONENT_PATHS,
  CONTROL_PATHS,
  SHARED_PATHS,
  main,
  supersededBy,
} from './cd-freshness.mjs';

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
  return { base, commit, git, rewrite, sideCommit, runner, root, author };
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

/** The run ID the direct helper presents as the current run's. */
const CURRENT_RUN = '9000';

/**
 * A stub `gh` that lists runs as `<id> <head_sha>` lines and records every call. A run is a SHA
 * (given the ID 100 + its index) or an `[id, sha]` pair.
 */
function ghRuns(runs) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    return runs
      .map((runItem, index) =>
        Array.isArray(runItem) ? runItem.join(' ') : `${100 + index} ${runItem}`,
      )
      .map((line) => line + '\n')
      .join('');
  };
  return { gh, calls };
}

/** The CLI's direct form through `main`, with real git in `cwd` and the given `gh`. */
function direct(cwd, root, sha, gh, { component = 'frontend', refuse = false, env = {} } = {}) {
  const output = join(root, 'direct-output.txt');
  const summary = join(root, 'direct-summary.md');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  const errors = [];
  const status = main({
    args: [...(refuse ? ['--refuse'] : []), sha, component],
    env: {
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_RUN_ID: CURRENT_RUN,
      ...env,
    },
    git: (args) => run(cwd, ...args),
    gh,
    log: () => {},
    error: (message) => errors.push(message),
  });
  return {
    status,
    stderr: errors.join('\n'),
    output: readFileSync(output, 'utf8'),
    summary: readFileSync(summary, 'utf8'),
  };
}

// CD-02: push runs live on main's first-parent line, and a merge brings in topic commits that
// never had runs. Main gains its own commit D while a topic branch changes the frontend; merging
// the topic makes the merge commit M the superseding commit, so D's run (before M) doesn't count.
function divergentMerge(t) {
  const fixture = repos(t);
  const { author } = fixture;
  run(author, 'checkout', '-q', '-b', 'topic');
  mkdirSync(join(author, 'frontend', 'src'), { recursive: true });
  writeFileSync(join(author, 'frontend', 'src', 'topic.ts'), 'topic');
  run(author, 'add', '-A');
  run(author, 'commit', '-q', '-m', 'topic frontend change');
  const topic = run(author, 'rev-parse', 'HEAD');
  run(author, 'checkout', '-q', 'main');
  const mainSide = fixture.commit('docs/main-side.md');
  run(author, 'merge', '-q', '--no-ff', '-m', 'merge topic', 'topic');
  run(author, 'push', '-q', 'origin', 'main');
  const merge = run(author, 'rev-parse', 'HEAD');
  return { ...fixture, topic, mainSide, merge };
}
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
      'scripts/oidc-claims.mjs',
    ]);
    assert.deepEqual(CONTROL_PATHS.backend, [
      '.github/workflows/cd-backend.yml',
      'scripts/backend-deploy.mjs',
      'scripts/artifact-archive.mjs',
      'scripts/release-assembly.mjs',
      'scripts/cd-freshness.mjs',
      'scripts/oidc-claims.mjs',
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
          ...CONTROL_PATHS.infra,
        ]),
      ].toSorted(),
    );
  });

  // K5: an approved Terraform apply refuses once a later Terraform commit (or a fix to its controls)
  // is on main, so a re-run never re-applies an older configuration over a newer one.
  it('refuses a Terraform apply superseded by a later Terraform commit', (t) => {
    // TFCD-03: both summaries run on the pinned Node.
    assert.deepEqual(CONTROL_PATHS.terraform, [
      '.github/workflows/terraform.yml',
      'scripts/terraform-plan.mjs',
      'scripts/cd-freshness.mjs',
      '.nvmrc',
    ]);
    assert.deepEqual(COMPONENT_PATHS.terraform, ['terraform/', ...CONTROL_PATHS.terraform]);
    assert.deepEqual(CHAINED_PATHS.terraform, COMPONENT_PATHS.terraform);
    for (const component of ['frontend', 'backend', 'infra']) {
      assert.ok(!COMPONENT_PATHS[component].includes('terraform/'), component);
    }
    for (const path of ['terraform/web-analytics.tf', ...CONTROL_PATHS.terraform]) {
      const { base, commit, runner, root } = repos(t);
      assert.equal(cli(runner, ['--refuse', base, 'terraform'], root).status, 0, path);
      commit('infra/lib/b.ts');
      commit('frontend/src/b.ts');
      assert.equal(cli(runner, ['--refuse', base, 'terraform'], root).status, 0, path);
      const sha = commit(path);
      const refused = cli(runner, ['--refuse', base, 'terraform'], root);
      assert.equal(refused.status, 1, path);
      assert.match(
        refused.stderr,
        new RegExp(
          `Superseded by \`${sha}\`: re-plan from main \\(\`gh workflow run terraform\\.yml --ref main\`\\)`,
        ),
        path,
      );
    }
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
    const stale = direct(runner, root, base, ghRuns([newer]).gh);
    assert.equal(stale.status, 0, stale.stderr);
    assert.equal(stale.output, `superseded=${newer}\n`);
    assert.equal(
      stale.summary.trim(),
      `Superseded by \`${newer}\`: cd-frontend run 100 on \`${newer}\` deploys it; re-run that run if it was cancelled or failed.`,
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

  // ICD-01 follow-up: a control fix that lands after an empty plan's check must still stop the
  // chained deploy that plan decided on, at the deploy job itself (so a job-only re-run too).
  it('an infra-control commit refuses chained deploys but leaves direct ones alone', (t) => {
    for (const path of ['scripts/deploy-state.mjs', '.github/workflows/cd-infra.yml']) {
      const { base, commit, git, runner, root } = repos(t);
      const sha = commit(path);
      for (const component of ['frontend', 'backend']) {
        assert.equal(supersededBy({ sha: base, component, git }), null, `${path} ${component}`);
        assert.equal(
          supersededBy({ sha: base, component, git, chained: true }),
          sha,
          `${path} chained ${component}`,
        );
        const refused = cli(runner, ['--refuse', base, component], root);
        assert.equal(refused.status, 1, `${path} --refuse ${component}`);
        assert.match(refused.stderr, new RegExp('Superseded by `' + sha + '`: re-plan from main'));
      }
    }
    assert.deepEqual(CHAINED_PATHS.infra, COMPONENT_PATHS.infra);
    for (const component of ['frontend', 'backend']) {
      for (const path of [...COMPONENT_PATHS[component], ...CONTROL_PATHS.infra]) {
        assert.ok(CHAINED_PATHS[component].includes(path), `${component} chained: ${path}`);
      }
    }
  });

  it('a later deployment-control commit supersedes the deploys it controls', (t) => {
    const cases = [
      ['scripts/frontend-deploy.mjs', ['frontend', 'infra'], ['backend']],
      ['scripts/cd-freshness.mjs', ['frontend', 'backend', 'infra'], []],
      ['.github/workflows/cd-backend.yml', ['backend', 'infra'], ['frontend']],
      // H2-05: a fix to the backend publisher alone supersedes queued backend and infra deploys.
      ['scripts/backend-deploy.mjs', ['backend', 'infra'], ['frontend']],
      // H3: the backend deploy job unpacks with the archive script and zips with zipDirectory.
      ['scripts/artifact-archive.mjs', ['frontend', 'backend', 'infra'], []],
      ['scripts/release-assembly.mjs', ['backend', 'infra'], ['frontend']],
      // ICD-01: a fix to an infra control alone supersedes an older infra plan, and only that.
      ['.github/workflows/cd-infra.yml', ['infra'], ['frontend', 'backend']],
      ['.github/workflows/release-build.yml', ['infra'], ['frontend', 'backend']],
      ['scripts/prepare-release.mjs', ['infra'], ['frontend', 'backend']],
      ['scripts/verify-release-assets.mjs', ['infra'], ['frontend', 'backend']],
      ['scripts/fetch-cdk-cli.mjs', ['infra'], ['frontend', 'backend']],
      ['scripts/deploy-state.mjs', ['infra'], ['frontend', 'backend']],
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

  // R-02: git history is per commit, but a push triggers on its net diff. A push that changes a
  // frontend file and then restores it supersedes older runs without starting one of its own, so a
  // green skip must find a run for the superseding commit or a later one.
  const RUNS_QUERY = [
    'api',
    'repos/owner/repo/actions/workflows/cd-frontend.yml/runs?branch=main&per_page=100',
    '--jq',
    '.workflow_runs[] | "\\(.id) \\(.head_sha)"',
  ];

  it('skips when a run exists for the superseding commit, naming that run', (t) => {
    const { base, commit, runner, root } = repos(t);
    const newer = commit('frontend/src/b.ts');
    const { gh, calls } = ghRuns([
      ['555', newer],
      ['554', base],
    ]);
    const result = direct(runner, root, base, gh);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, `superseded=${newer}\n`);
    assert.deepEqual(calls, [RUNS_QUERY]);
    assert.match(result.summary, new RegExp(`run 555 on \`${newer}\``));
  });

  it('skips when a run exists only for a later commit on main', (t) => {
    const { base, commit, runner, root } = repos(t);
    const newer = commit('frontend/src/b.ts');
    const later = commit('docs/b.md');
    const result = direct(runner, root, base, ghRuns([later]).gh);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, `superseded=${newer}\n`);
  });

  it('fails with a dispatch hint when no run exists for the superseding commit or later', (t) => {
    const { base, commit, runner, root } = repos(t);
    const older = commit('docs/b.md');
    const newer = commit('frontend/src/b.ts');
    for (const runs of [[], [base, older], ['f'.repeat(40)]]) {
      const result = direct(runner, root, base, ghRuns(runs).gh);
      const message = `Superseded by \`${newer}\`, but no cd-frontend run exists for it or a later commit: dispatch \`gh workflow run cd-frontend.yml --ref main\``;
      assert.equal(result.status, 1, runs.join(','));
      assert.equal(result.stderr, message);
      assert.equal(result.summary.trim(), message);
      assert.equal(result.output, '', 'no answer, so the deploy never skips green');
    }
  });

  it('fails closed when gh fails or the repository is unknown', (t) => {
    const { base, commit, runner, root } = repos(t);
    commit('frontend/src/b.ts');
    const broken = direct(runner, root, base, () => {
      throw new Error('HTTP 403');
    });
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /gh failed.*HTTP 403/);
    assert.equal(broken.output, '');
    const { gh, calls } = ghRuns([]);
    const unknown = direct(runner, root, base, gh, { env: { GITHUB_REPOSITORY: '' } });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /GITHUB_REPOSITORY/);
    const noRunId = direct(runner, root, base, gh, { env: { GITHUB_RUN_ID: '' } });
    assert.equal(noRunId.status, 1);
    assert.match(noRunId.stderr, /GITHUB_RUN_ID/);
    assert.deepEqual(calls, []);
  });

  it('follows the first-parent line: the merge supersedes, not the topic commit', (t) => {
    const { base, topic, mainSide, merge, git, runner, root } = divergentMerge(t);
    // Path limiting applies to the merge's first-parent diff.
    assert.equal(supersededBy({ sha: base, component: 'frontend', git }), merge);
    assert.equal(supersededBy({ sha: base, component: 'infra', git }), merge);
    assert.equal(supersededBy({ sha: mainSide, component: 'frontend', git }), merge);
    // A run on the earlier main-side commit is no successor, nor is the topic commit.
    for (const runs of [[mainSide], [topic], [mainSide, topic]]) {
      const result = direct(runner, root, base, ghRuns(runs).gh);
      assert.equal(result.status, 1, runs.join(','));
      assert.match(result.stderr, new RegExp(`Superseded by \`${merge}\`, but no cd-frontend run`));
      assert.equal(result.output, '');
    }
    const refused = direct(runner, root, base, ghRuns([]).gh, { refuse: true });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, new RegExp(`Superseded by \`${merge}\``));
  });

  it('credits a run on the merge commit, but never the current run', (t) => {
    const { base, merge, runner, root } = divergentMerge(t);
    const credited = direct(runner, root, base, ghRuns([['777', merge]]).gh);
    assert.equal(credited.status, 0, credited.stderr);
    assert.equal(credited.output, `superseded=${merge}\n`);
    assert.match(credited.summary, new RegExp(`run 777 on \`${merge}\``));
    // A re-run of this very run on the newer commit can't vouch for itself.
    const self = direct(runner, root, base, ghRuns([[CURRENT_RUN, merge]]).gh);
    assert.equal(self.status, 1);
    assert.equal(self.output, '');
  });

  it('never asks gh when not superseded, or with --refuse', (t) => {
    const { base, commit, runner, root } = repos(t);
    const { gh, calls } = ghRuns([]);
    const fresh = direct(runner, root, base, gh);
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(fresh.output, 'superseded=\n');
    commit('frontend/src/b.ts');
    assert.equal(direct(runner, root, base, gh, { refuse: true }).status, 1);
    assert.equal(direct(runner, root, base, gh, { refuse: true, component: 'infra' }).status, 1);
    assert.deepEqual(calls, []);
  });

  it('rejects a bad SHA or component', (t) => {
    const { base, runner, root } = repos(t);
    for (const args of [
      ['abc', 'frontend'],
      [base, 'infra'],
      [base, 'terraform'],
      ['--refuse', base, 'cloudflare'],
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
    for (const [component, workflow] of [
      ['frontend', 'cd-frontend.yml'],
      ['backend', 'cd-backend.yml'],
      ['terraform', 'terraform.yml'],
    ]) {
      const file = new URL(`../.github/workflows/${workflow}`, import.meta.url);
      if (!existsSync(file)) continue;
      const source = readFileSync(file, 'utf8');
      const push = /^ {2}push:\r?\n((?: {4}.*\r?\n)+)/m.exec(source)?.[1];
      if (!push) continue;
      const paths = /^ {4}paths:\r?\n((?: {6}- .*\r?\n)+)/m.exec(push)?.[1];
      assert.ok(paths, `${workflow}: a push trigger needs paths`);
      const listed = [...paths.matchAll(/^ {6}- ['"]?([^'"\r\n]+)['"]?\r?$/gm)].map((match) =>
        match[1].replace(/\*\*$/, ''),
      );
      assert.deepEqual(listed.toSorted(), COMPONENT_PATHS[component].toSorted(), component);
      compared += 1;
    }
    if (compared === 0) t.skip('no CD workflow has a push trigger yet (G3, H3)');
  });
});
