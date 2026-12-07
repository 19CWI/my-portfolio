// Decides which CI component jobs a pull request needs, and turns the jobs' results into the one
// required check. The always-on `repo` job (lint, format, test:tools) covers everything else.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const COMPONENTS = ['frontend', 'backend', 'infra', 'terraform'];
const APPS = ['frontend', 'backend'];

// First match wins. A rule ending in "/" matches a directory prefix; any other rule matches one
// path exactly. A path that matches no rule runs every job, so a new top-level directory can't be
// skipped by accident.
const RULES = [
  // The CI definition itself: run everything.
  ['.github/workflows/ci.yml', COMPONENTS],
  ['scripts/ci-changes.mjs', COMPONENTS],
  // test:tools covers the toolkit (infra/bootstrap/policy.test.mjs); the infra package never
  // imports it.
  ['infra/bootstrap/', []],
  ['frontend/', ['frontend']],
  ['backend/', ['backend']],
  ['packages/', APPS],
  ['infra/', ['infra']],
  ['scripts/csp-coverage.mjs', ['infra']],
  // The lighthouse job runs with the frontend component.
  ['lighthouserc.json', ['frontend']],
  ['scripts/lighthouse-preview.mjs', ['frontend']],
  ['terraform/', ['terraform']],
  // Workspace files change every app build (the infra rule adds infra).
  ...[
    'pnpm-lock.yaml',
    'package.json',
    'pnpm-workspace.yaml',
    'turbo.json',
    'tsconfig.base.json',
    '.nvmrc',
  ].map((path) => [path, APPS]),
  // Covered by the repo job alone.
  ...['docs/', 'assets/', 'scripts/', '.github/', '.claude/'].map((path) => [path, []]),
  ...[
    '.editorconfig',
    '.env.example',
    '.gitattributes',
    '.gitignore',
    '.oxlintrc.json',
    '.prettierignore',
    '.prettierrc',
  ].map((path) => [path, []]),
];

function componentsOf(path) {
  if (!path.includes('/') && path.endsWith('.md')) return [];
  const match = RULES.find(([prefix]) =>
    prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix,
  );
  return match ? match[1] : COMPONENTS;
}

/** @param {string[] | null} paths changed paths, or null when they couldn't be listed */
export function componentsFor(paths) {
  const result = Object.fromEntries(COMPONENTS.map((name) => [name, paths === null]));
  for (const path of paths ?? []) for (const name of componentsOf(path)) result[name] = true;
  // @portfolio/infra#synth:check builds on both apps (routes, CSP hashes, Lambda code), so any
  // app change reruns infra (Decision 6).
  if (result.frontend || result.backend) result.infra = true;
  return result;
}

const ALWAYS_RUN = ['changes', 'repo'];

/** @param {Record<string, { result: string }>} needs the summary job's `needs` context */
export function summarize(needs) {
  const failed = Object.entries(needs)
    .filter(([job, { result }]) =>
      ALWAYS_RUN.includes(job) ? result !== 'success' : !['success', 'skipped'].includes(result),
    )
    .map(([job]) => job);
  return { ok: failed.length === 0, failed };
}

function changedPaths(base, head) {
  try {
    // --no-renames lists a move as a deletion plus an addition, so the source counts too.
    const output = execFileSync(
      'git',
      ['diff', '--name-only', '--no-renames', `${base}...${head}`],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    return output.split('\n').filter(Boolean);
  } catch (error) {
    console.error('git diff failed, so every component runs: ' + error.message.split('\n')[0]);
    return null;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, base, head] = process.argv.slice(2);
  if (command === 'changes' && base && head) {
    const components = componentsFor(changedPaths(base, head));
    const lines = Object.entries(components).map(([name, value]) => `${name}=${value}`);
    console.log(lines.join('\n'));
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  } else if (command === 'summary') {
    const { ok, failed } = summarize(JSON.parse(process.env.NEEDS ?? '{}'));
    if (ok) console.log('Every required job succeeded or was skipped.');
    else {
      console.error('Failed or missing jobs: ' + failed.join(', '));
      process.exitCode = 1;
    }
  } else {
    console.error(
      'Usage: node scripts/ci-changes.mjs changes <base-sha> <head-sha>\n' +
        '       NEEDS=<json> node scripts/ci-changes.mjs summary',
    );
    process.exitCode = 2;
  }
}
