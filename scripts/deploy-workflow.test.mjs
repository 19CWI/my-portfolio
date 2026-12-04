import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const workflow = (name) =>
  readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');

test('manual releases are main-only, publish artifacts and have no AWS access', () => {
  const source = workflow('deploy');
  const triggers = source.match(/^on:\r?\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual(
    [...triggers.matchAll(/^  (\w+):/gm)].map((match) => match[1]),
    ['workflow_dispatch'],
  );
  assert.match(source, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(source, /actions\/upload-artifact@/);
  assert.match(source, /node scripts\/release-assembly\.mjs create/);
  assert.match(source, /contents: read/);
  assert.doesNotMatch(
    source,
    /id-token:|secrets\.|configure-aws-credentials|\bcdk deploy\b|\bdeploy-aws\b|\benvironment:/,
  );
});

test('CI runs only on pull requests targeting main and both workflows use full action commit SHAs', () => {
  const ci = workflow('ci');
  const triggers = ci.match(/^on:\r?\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual(
    [...triggers.matchAll(/^  (\w+):/gm)].map((match) => match[1]),
    ['pull_request'],
  );
  assert.match(triggers, /^    branches: \[main\]\s*$/m);
  assert.doesNotMatch(ci, /branches-ignore:|pull_request_target|secrets\.|id-token:/);
  assert.match(ci, /run: pnpm check/);
  for (const source of [ci, workflow('deploy')]) {
    const actions = source.match(/uses: [^\s]+/g);
    assert.ok(actions.length >= 3);
    for (const action of actions) assert.match(action, /@[0-9a-f]{40}$/);
  }
});

test('CI also runs the frontend tests with a site URL, as the production release build does', () => {
  // The release build sets VITE_SITE_URL (deploy.yml) and runs pnpm check, so a test that only
  // passes without it must fail in the pull request, not in the release.
  const ci = workflow('ci');
  const step = ci.match(
    /^ {6}- name: Test the frontend with a site URL\r?\n([\s\S]*?)(?=^ {6}- |(?![\s\S]))/m,
  );
  assert.ok(step, 'missing the "Test the frontend with a site URL" step');
  assert.match(step[1], /^ {8}run: pnpm --filter @portfolio\/frontend test\s*$/m);
  assert.match(step[1], /^ {10}VITE_SITE_URL: https:\/\/example\.com\s*$/m);
});

test('release builds have no contact origin stage', () => {
  const originStage = /origin-stage|PORTFOLIO_ORIGIN_STAGE/;
  assert.doesNotMatch(workflow('deploy'), originStage);
  assert.doesNotMatch(read('.env.example'), originStage);
  const { tasks } = JSON.parse(read('turbo.json'));
  for (const task of ['@portfolio/infra#synth', '@portfolio/infra#synth:check']) {
    assert.ok(!tasks[task].env.includes('PORTFOLIO_ORIGIN_STAGE'), task);
  }
});

test('pnpm check synthesizes only the check-only target, and CI needs no synth settings', () => {
  const root = JSON.parse(read('package.json'));
  assert.match(root.scripts.check, /\bsynth:check\b/);
  assert.doesNotMatch(root.scripts.check, /\bsynth(?!:)\b/);
  const infra = JSON.parse(read('infra/package.json'));
  assert.match(infra.scripts['synth:check'], /--context portfolio-synth-fixture=true/);
  assert.match(infra.scripts['synth:check'], /--output cdk\.check\.out/);
  assert.doesNotMatch(infra.scripts.synth, /fixture/);
  assert.doesNotMatch(workflow('ci'), /HOSTED_ZONE_ID|CDK_DEFAULT_ACCOUNT/);
  // Check-only synth pins the account, so the variable must not split its Turbo cache; strict
  // synth still depends on it.
  const { tasks } = JSON.parse(read('turbo.json'));
  assert.ok(!tasks['@portfolio/infra#synth:check'].env.includes('CDK_DEFAULT_ACCOUNT'));
  assert.ok(tasks['@portfolio/infra#synth:check'].env.includes('HOSTED_ZONE_ID'));
  assert.ok(tasks['@portfolio/infra#synth'].env.includes('CDK_DEFAULT_ACCOUNT'));
});

test('release builds package a strict synth, never check-only output', () => {
  const source = workflow('deploy');
  const check = source.indexOf('run: pnpm check');
  const synth = source.search(/run: pnpm synth\r?\n/);
  const pack = source.indexOf('release-assembly.mjs create infra/cdk.out');
  assert.ok(check >= 0 && check < synth && synth < pack, 'pnpm check, pnpm synth, then package');
  assert.doesNotMatch(source, /synth-fixture|synth:check|cdk\.check\.out/);
});

test('the analytics token reaches production builds only', () => {
  const source = workflow('deploy');
  const env = source.match(/^  build:\r?\n[\s\S]*?^    env:\r?\n([\s\S]*?)^    steps:/m)[1];
  assert.match(
    env,
    /^      VITE_CF_ANALYTICS_TOKEN: \$\{\{ inputs\.target == 'production' && vars\.VITE_CF_ANALYTICS_TOKEN \|\| '' \}\}$/m,
  );
  assert.equal(source.match(/VITE_CF_ANALYTICS_TOKEN/g).length, 2, 'only the build job env line');
});

test('release builds check the strict synth CSP against the built pages', () => {
  const source = workflow('deploy');
  const synth = source.search(/run: pnpm synth\r?\n/);
  const coverage = source.indexOf('run: node scripts/csp-coverage.mjs frontend/dist infra/cdk.out');
  const pack = source.indexOf('release-assembly.mjs create infra/cdk.out');
  assert.ok(
    synth >= 0 && synth < coverage && coverage < pack,
    'pnpm synth, coverage, then package',
  );
});

test('pnpm check ends with the CSP coverage check over the check-only synth', () => {
  const { scripts } = JSON.parse(read('package.json'));
  assert.match(scripts.check, / && pnpm test:csp$/);
  assert.equal(
    scripts['test:csp'],
    'node scripts/csp-coverage.mjs frontend/dist infra/cdk.check.out',
  );
});
