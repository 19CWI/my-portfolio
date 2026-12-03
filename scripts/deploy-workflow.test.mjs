import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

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

test('the origin stage must be chosen for every release build', () => {
  const source = workflow('deploy');
  const input = source.match(/^ {6}origin-stage:\r?\n([\s\S]*?)^ {6}\S/m)[1];
  assert.match(input, /default: choose/);
  assert.match(source, /PORTFOLIO_ORIGIN_STAGE" =~ \^\(legacy\|cutover\|signed\)\$/);
});
