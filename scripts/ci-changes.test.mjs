import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { componentsFor, summarize } from './ci-changes.mjs';

const CLI = fileURLToPath(new URL('./ci-changes.mjs', import.meta.url));
const NONE = { frontend: false, backend: false, infra: false, terraform: false };
const ALL = { frontend: true, backend: true, infra: true, terraform: true };
const APPS = { frontend: true, backend: true, infra: true, terraform: false };
const only = (...names) => ({ ...NONE, ...Object.fromEntries(names.map((name) => [name, true])) });

test('frontend changes run the frontend and infra jobs', () => {
  for (const path of ['frontend/src/x.tsx', 'frontend/package.json']) {
    assert.deepEqual(componentsFor([path]), only('frontend', 'infra'), path);
  }
});

test('backend changes run the backend and infra jobs', () => {
  assert.deepEqual(componentsFor(['backend/apps/contact/src/a.ts']), only('backend', 'infra'));
});

test('shared package changes run every app job', () => {
  assert.deepEqual(componentsFor(['packages/shared/src/index.ts']), APPS);
});

test('infra changes run only the infra job, and the toolkit runs none', () => {
  for (const path of [
    'infra/lib/portfolio-stack.ts',
    'infra/cdk.json',
    'scripts/csp-coverage.mjs',
  ]) {
    assert.deepEqual(componentsFor([path]), only('infra'), path);
  }
  // The always-on repo job runs test:tools, which includes infra/bootstrap/policy.test.mjs.
  assert.deepEqual(componentsFor(['infra/bootstrap/toolkit.mjs']), NONE);
});

test('terraform changes run only the terraform job', () => {
  for (const path of ['terraform/web-analytics.tf', 'terraform/.terraform.lock.hcl']) {
    assert.deepEqual(componentsFor([path]), only('terraform'), path);
  }
});

test('workspace files run every app job, and the CI definition runs everything', () => {
  for (const path of [
    'pnpm-lock.yaml',
    'package.json',
    'pnpm-workspace.yaml',
    'turbo.json',
    'tsconfig.base.json',
    '.nvmrc',
  ]) {
    assert.deepEqual(componentsFor([path]), APPS, path);
  }
  for (const path of ['.github/workflows/ci.yml', 'scripts/ci-changes.mjs']) {
    assert.deepEqual(componentsFor([path]), ALL, path);
  }
});

test('docs run no component job, and an unknown change set runs every job', () => {
  for (const path of ['README.md', 'docs/x.md']) {
    assert.deepEqual(componentsFor([path]), NONE, path);
  }
  assert.deepEqual(componentsFor(null), ALL);
  assert.deepEqual(componentsFor([]), NONE);
});

test('several paths combine their components', () => {
  assert.deepEqual(
    componentsFor(['docs/x.md', 'backend/apps/contact/src/a.ts', 'terraform/main.tf']),
    only('backend', 'infra', 'terraform'),
  );
});

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'ci-changes-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  git('init', '-q', '-b', 'main');
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { root, git };
}

function runChanges(root, base, head) {
  const output = join(root, '..', root.split(/[\\/]/).pop() + '-output.txt');
  writeFileSync(output, '');
  const result = spawnSync(process.execPath, [CLI, 'changes', base, head], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stderr);
  return Object.fromEntries(
    readFileSync(output, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  );
}

test('the changes CLI counts both sides of a move out of frontend/', () => {
  const { root, git } = repo({ 'frontend/src/a.ts': 'export const a = 1;\n' });
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(root, 'docs'));
  git('mv', 'frontend/src/a.ts', 'docs/a.ts');
  git('commit', '-q', '-m', 'move');
  const head = git('rev-parse', 'HEAD');
  assert.deepEqual(runChanges(root, base, head), {
    frontend: 'true',
    backend: 'false',
    infra: 'true',
    terraform: 'false',
  });
});

test('the changes CLI runs every job when git diff fails', () => {
  const { root } = repo({ 'README.md': 'x\n' });
  const missing = '0'.repeat(40);
  assert.deepEqual(runChanges(root, missing, missing), {
    frontend: 'true',
    backend: 'true',
    infra: 'true',
    terraform: 'true',
  });
});

test('summarize passes when every job succeeded or was skipped', () => {
  assert.deepEqual(
    summarize({
      changes: { result: 'success' },
      repo: { result: 'success' },
      frontend: { result: 'skipped' },
      infra: { result: 'success' },
    }),
    { ok: true, failed: [] },
  );
});

test('summarize fails on a failed or cancelled job, naming it', () => {
  assert.deepEqual(
    summarize({
      changes: { result: 'success' },
      repo: { result: 'success' },
      frontend: { result: 'failure' },
      backend: { result: 'cancelled' },
      infra: { result: 'skipped' },
    }),
    { ok: false, failed: ['frontend', 'backend'] },
  );
});

test('summarize fails when the changes or repo job was skipped', () => {
  for (const job of ['changes', 'repo']) {
    const needs = { changes: { result: 'success' }, repo: { result: 'success' } };
    needs[job] = { result: 'skipped' };
    assert.deepEqual(summarize(needs), { ok: false, failed: [job] }, job);
  }
});

const runSummary = (needs) =>
  spawnSync(process.execPath, [CLI, 'summary'], {
    encoding: 'utf8',
    env: { ...process.env, NEEDS: JSON.stringify(needs) },
  });

test('the summary CLI exits 1 and prints the failed jobs', () => {
  const passed = runSummary({ changes: { result: 'success' }, repo: { result: 'success' } });
  assert.equal(passed.status, 0, passed.stderr);
  const failed = runSummary({ changes: { result: 'success' }, repo: { result: 'failure' } });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout + failed.stderr, /repo/);
});

test('a path no rule knows runs every job, and repo-only files run none', () => {
  assert.deepEqual(componentsFor(['lighthouse/budget.json']), ALL);
  for (const path of [
    'ROADMAP.md',
    'assets/publish.json',
    'scripts/release-assembly.mjs',
    '.github/workflows/deploy.yml',
    '.github/workflows/cd-frontend.yml',
    '.github/workflows/oidc-probe.yml',
    '.prettierrc',
  ]) {
    assert.deepEqual(componentsFor([path]), NONE, path);
  }
});

test('the Lighthouse configuration runs the frontend jobs, which include lighthouse', () => {
  for (const path of ['lighthouserc.json', 'scripts/lighthouse-preview.mjs']) {
    assert.deepEqual(componentsFor([path]), only('frontend', 'infra'), path);
  }
});
