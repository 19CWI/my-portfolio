import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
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
    /id-token:|configure-aws-credentials|\bcdk deploy\b|\bdeploy-aws\b|\benvironment:/,
  );
});

test('release builds read the account IDs from secrets, which logs mask, never from variables', () => {
  const source = workflow('deploy');
  assert.deepEqual([...new Set(source.match(/secrets\.\w+/g))].toSorted(), [
    'secrets.PORTFOLIO_AWS_ACCOUNT',
    'secrets.PORTFOLIO_VALIDATION_AWS_ACCOUNT',
  ]);
  assert.match(
    source,
    /^ {6}PRODUCTION_AWS_ACCOUNT: \$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}\r?$/m,
  );
  assert.match(
    source,
    /^ {6}VALIDATION_AWS_ACCOUNT: \$\{\{ secrets\.PORTFOLIO_VALIDATION_AWS_ACCOUNT \}\}\r?$/m,
  );
  assert.match(source, /Set the PORTFOLIO_AWS_ACCOUNT or PORTFOLIO_VALIDATION_AWS_ACCOUNT secret/);
  for (const name of readdirSync(new URL('../.github/workflows/', import.meta.url))) {
    const text = readFileSync(new URL('../.github/workflows/' + name, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /vars\.PORTFOLIO_(?:VALIDATION_)?AWS_ACCOUNT\b/, name);
  }
});

const workflowStep = (source, name) =>
  source.match(
    new RegExp('^ {6}- name: ' + name + '\\r?\\n([\\s\\S]*?)(?=^ {6}- |(?![\\s\\S]))', 'm'),
  )?.[1];

test('release builds upload only the age-encrypted release, never the plaintext assembly', () => {
  const source = workflow('deploy');
  const install = workflowStep(source, 'Install age');
  assert.ok(install, 'missing the "Install age" step');
  // The age v1.4.0 release tarball, pinned by the SHA-256 of the GitHub release asset. Release
  // assets don't change, whereas Ubuntu's pockets drop superseded builds.
  const url =
    'https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz';
  const sha256 = '63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd';
  const download = install.indexOf('curl -fsSL --retry 3 -o "$archive" ' + url);
  const check = install.indexOf('echo "' + sha256 + '  $archive" | sha256sum -c -');
  const extract = install.indexOf('tar -xzf "$archive" -C "$RUNNER_TEMP"');
  assert.match(install, /set -euo pipefail/);
  assert.match(install, /^ {10}archive="\$RUNNER_TEMP\/age-v1\.4\.0-linux-amd64\.tar\.gz"\r?$/m);
  assert.ok(
    download >= 0 && download < check && check < extract,
    'download, check the SHA-256, then extract',
  );
  assert.match(install, /echo "\$RUNNER_TEMP\/age" >> "\$GITHUB_PATH"/);
  assert.doesNotMatch(source, /apt-get|sudo /);

  const encrypt = workflowStep(source, 'Encrypt the release');
  assert.ok(encrypt, 'missing the "Encrypt the release" step');
  assert.match(
    encrypt,
    /^ {10}AGE_RECIPIENT: \$\{\{ vars\.PORTFOLIO_RELEASE_AGE_RECIPIENT \}\}\r?$/m,
  );
  const script = encrypt.slice(encrypt.indexOf('run: |'));
  assert.ok(script.startsWith('run: |'), 'the encrypt step runs a script');
  assert.doesNotMatch(script, /\$\{\{/, 'the recipient reaches the script through env only');
  assert.match(script, /set -euo pipefail/);
  assert.match(script, /if \[\[ ! "\$AGE_RECIPIENT" =~ \^age1\[0-9a-z\]\+\$ \]\]; then/);
  assert.match(script, /Set the PORTFOLIO_RELEASE_AGE_RECIPIENT variable/);
  assert.match(script, /exit 1/);
  assert.match(script, /printf '%s\\n' "\$AGE_RECIPIENT" > "\$recipient_file"/);
  // tar of "." carries hidden files, so the upload needs no include-hidden-files.
  assert.match(script, /tar -C release -cf - \. \| age -R "\$recipient_file" -o release\.tar\.age/);

  const pack = source.indexOf('release-assembly.mjs create infra/cdk.out release');
  const installAt = source.indexOf('- name: Install age');
  const encryptAt = source.indexOf('- name: Encrypt the release');
  const upload = source.indexOf('actions/upload-artifact@');
  assert.ok(
    pack >= 0 && pack < installAt && installAt < encryptAt && encryptAt < upload,
    'package, install age, encrypt, then upload',
  );
  assert.deepEqual(source.match(/^ {10}path: .*$/gm), ['          path: release.tar.age']);
  assert.doesNotMatch(source, /include-hidden-files/);
  // The plaintext assembly's digest is still logged for release:prepare to check.
  assert.match(read('scripts/release-assembly.mjs'), /Assembly SHA-256: /);
});

test('the README decrypts the release before prepare and names the account ID as the one secret', () => {
  const readme = read('README.md');
  const commands = [
    'gh run download "$run_id" -n "portfolio-assembly-$commit" -D "$release_dir"',
    'age -d -i ~/portfolio-releases/release-age-identity.txt -o "$release_dir.tar" "$release_dir/release.tar.age"',
    'rm "$release_dir/release.tar.age"',
    'tar -xf "$release_dir.tar" -C "$release_dir"',
    'rm "$release_dir.tar"',
  ];
  let at = 0;
  for (const command of commands) {
    const next = readme.indexOf(command, at);
    assert.ok(next >= at, 'README Releasing step 1 is missing, or misorders: ' + command);
    at = next + command.length;
  }
  assert.ok(at < readme.indexOf('pnpm release:prepare "$release_dir"'), 'decrypt before prepare');
  assert.match(readme, /`PORTFOLIO_RELEASE_AGE_RECIPIENT`/);
  assert.match(readme, /`PORTFOLIO_AWS_ACCOUNT` is the one repository secret/);
  assert.doesNotMatch(readme, /workflows use no secrets/);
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
