import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { COMPONENT_PATHS } from './cd-freshness.mjs';
import { PROBE_PATH } from './frontend-deploy.mjs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const workflow = (name) =>
  readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');
/** Build jobs read their inputs from prod-build (main only, no reviewer) and record no deployment. */
const BUILD_ENVIRONMENT =
  /^ {4}environment:\r?\n {6}name: prod-build\r?\n {6}deployment: false\r?\n(?! {6})/m;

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
  assert.doesNotMatch(source, /id-token:|configure-aws-credentials|\bcdk deploy\b|\bdeploy-aws\b/);
  // Its inputs come from prod-build alone; prod (which a deploy role trusts) never appears.
  assert.match(jobBlock(source, 'build'), BUILD_ENVIRONMENT);
  assert.equal(source.match(/environment:/g).length, 1);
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
  assert.match(readme, /`PORTFOLIO_AWS_ACCOUNT` is the one secret in each environment/);
  assert.doesNotMatch(readme, /workflows use no secrets/);
});

test('CI runs only on pull requests targeting main', () => {
  const ci = workflow('ci');
  const triggers = ci.match(/^on:\r?\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual(
    [...triggers.matchAll(/^  (\w+):/gm)].map((match) => match[1]),
    ['pull_request'],
  );
  assert.match(triggers, /^    branches: \[main\]\s*$/m);
  assert.doesNotMatch(ci, /branches-ignore:|pull_request_target|secrets\.|id-token:/);
  assert.match(
    jobBlock(ci, 'repo'),
    /^ {6}- run: pnpm lint && pnpm format:check && pnpm test:tools\r?$/m,
  );
});

const jobIds = (source) =>
  [...source.slice(source.search(/^jobs:/m)).matchAll(/^ {2}([\w-]+):\r?$/gm)].map(
    (match) => match[1],
  );
function jobBlock(source, id) {
  const jobs = source.slice(source.search(/^jobs:/m));
  const block = jobs.match(new RegExp('^ {2}' + id + ':\\r?\\n((?:(?: {4}.*)?\\r?\\n)*)', 'm'));
  assert.ok(block, 'missing job ' + id);
  return block[1];
}

test('CI reports one always-run result that needs every other job', () => {
  const ci = workflow('ci');
  const summary = jobBlock(ci, 'summary');
  assert.match(summary, /^ {4}name: CI result\r?$/m);
  assert.match(summary, /^ {4}if: always\(\)\r?$/m);
  const needs = summary.match(/^ {4}needs: \[([^\]]*)\]\r?$/m);
  assert.ok(needs, 'summary needs a one-line needs list');
  assert.deepEqual(
    needs[1]
      .split(',')
      .map((id) => id.trim())
      .toSorted(),
    jobIds(ci)
      .filter((id) => id !== 'summary')
      .toSorted(),
  );
  assert.match(summary, /^ {10}NEEDS: \$\{\{ toJSON\(needs\) \}\}\r?$/m);
  assert.match(summary, /^ {8}run: node scripts\/ci-changes\.mjs summary\r?$/m);
});

test('component jobs run only when their component changed', () => {
  const ci = workflow('ci');
  const ids = jobIds(ci);
  for (const id of ['changes', 'repo', 'frontend', 'backend', 'infra', 'summary']) {
    assert.ok(ids.includes(id), 'missing job ' + id);
  }
  // terraform joins with Task K1/K2; whenever it exists it follows the same rule.
  for (const id of ['frontend', 'backend', 'infra', 'terraform'].filter((job) =>
    ids.includes(job),
  )) {
    const block = jobBlock(ci, id);
    assert.match(block, /^ {4}needs: changes\r?$/m, id);
    assert.match(
      block,
      new RegExp('^ {4}if: needs\\.changes\\.outputs\\.' + id + " == 'true'\\r?$", 'm'),
      id,
    );
  }
  assert.doesNotMatch(jobBlock(ci, 'repo'), /^ {4}if:/m);
  assert.doesNotMatch(ci, /^\s*paths(?:-ignore)?:/m);
  const changes = jobBlock(ci, 'changes');
  assert.match(
    changes,
    /run: node scripts\/ci-changes\.mjs changes "\$BASE_SHA" "\$HEAD_SHA"\r?$/m,
  );
  assert.match(changes, /^ {10}BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}\r?$/m);
  assert.match(changes, /^ {10}HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}\r?$/m);
  for (const id of ['frontend', 'backend', 'infra', 'terraform']) {
    assert.match(
      changes,
      new RegExp('^ {6}' + id + ': \\$\\{\\{ steps\\.\\w+\\.outputs\\.' + id + ' \\}\\}\\r?$', 'm'),
      id,
    );
  }
});

test('the lighthouse job runs on frontend changes and reports into CI result', () => {
  const ci = workflow('ci');
  const lighthouse = jobBlock(ci, 'lighthouse');
  assert.match(lighthouse, /^ {4}needs: changes\r?$/m);
  assert.match(lighthouse, /^ {4}if: needs\.changes\.outputs\.frontend == 'true'\r?$/m);
  assert.match(jobBlock(ci, 'summary'), /^ {4}needs: \[[^\]]*\blighthouse\b[^\]]*\]\r?$/m);
  // The enforcing preview serves the check-only synth's CSP, so build it first; no env, like infra.
  const build = lighthouse.search(
    /run: pnpm turbo run synth:check --filter=@portfolio\/infra\r?$/m,
  );
  const run = lighthouse.search(/run: pnpm lighthouse\r?$/m);
  assert.ok(build >= 0 && build < run, 'synth:check, then pnpm lighthouse');
  assert.doesNotMatch(lighthouse, /^ {4}env:|^ {8}env:/m);
  const upload = lighthouse.slice(lighthouse.indexOf('actions/upload-artifact@'));
  assert.match(upload, /^ {10}path: \.lighthouseci\/\r?$/m);
  assert.match(upload, /^ {10}retention-days: 1\r?$/m);
});

test('the terraform CI job needs no credentials', () => {
  const ci = workflow('ci');
  const terraform = jobBlock(ci, 'terraform');
  assert.match(terraform, /^ {4}needs: changes\r?$/m);
  assert.match(terraform, /^ {4}if: needs\.changes\.outputs\.terraform == 'true'\r?$/m);
  assert.match(jobBlock(ci, 'summary'), /^ {4}needs: \[[^\]]*\bterraform\b[^\]]*\]\r?$/m);
  // The CLI version comes from terraform/.terraform-version; no wrapper, so exit codes are plain.
  assert.match(terraform, /hashicorp\/setup-terraform@/);
  assert.match(terraform, /^ {10}terraform_version: \$\{\{ steps\.\w+\.outputs\.version \}\}\r?$/m);
  assert.match(terraform, /^ {10}terraform_wrapper: false\r?$/m);
  const steps = [
    /run: terraform -chdir=terraform fmt -check -recursive\r?$/m,
    /run: terraform -chdir=terraform init -backend=false -lockfile=readonly\r?$/m,
    /run: terraform -chdir=terraform validate\r?$/m,
    /run: tflint --chdir=terraform\r?$/m,
  ].map((step) => terraform.search(step));
  assert.ok(
    steps.every((index, i) => index >= 0 && (i === 0 || index > steps[i - 1])),
    'fmt, init without a backend, validate, then tflint',
  );
  assert.doesNotMatch(terraform, /environment:|id-token|secrets\.|^ {4}env:|^ {8}env:|plan|apply/m);
});

test('CI stays read-only', () => {
  const ci = workflow('ci');
  assert.match(ci, /^permissions:\r?\n {2}contents: read\r?\n(?! )/m);
  assert.doesNotMatch(ci, /id-token|secrets\.|pull_request_target|environment:/);
  const checkouts = ci.match(/uses: actions\/checkout@[^\n]*\n(?: {8}with:\n(?: {10}.*\n)+)?/g);
  assert.ok(checkouts.length >= jobIds(ci).length - 1, 'every job but summary checks out');
  for (const checkout of checkouts) assert.match(checkout, /^ {10}persist-credentials: false$/m);
  assert.match(jobBlock(ci, 'changes'), /^ {10}fetch-depth: 0\r?$/m);
});

test('the infra job runs the check-only synth and the CSP coverage check', () => {
  const infra = jobBlock(workflow('ci'), 'infra');
  const synth = infra.search(
    /run: pnpm turbo run typecheck test synth:check --filter=@portfolio\/infra\r?$/m,
  );
  const coverage = infra.search(/run: pnpm test:csp\r?$/m);
  assert.ok(synth >= 0 && synth < coverage, 'synth:check, then test:csp');
  // Decision 10: synth:check pins the fixture account and zone itself.
  assert.doesNotMatch(infra, /^\s+env:/m);
});

test('the app jobs build their package and its dependencies', () => {
  const ci = workflow('ci');
  for (const app of ['frontend', 'backend']) {
    assert.match(
      jobBlock(ci, app),
      new RegExp(
        'run: pnpm turbo run typecheck test build --filter=@portfolio/' + app + '\\.\\.\\.\\r?$',
        'm',
      ),
      app,
    );
  }
});

test('every workflow pins every action to a full commit SHA with its exact version', () => {
  const directory = new URL('../.github/workflows/', import.meta.url);
  const files = readdirSync(directory).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(files.length >= 2);
  for (const name of files) {
    const source = readFileSync(new URL(name, directory), 'utf8');
    const uses = source.match(/^\s*(?:- )?uses: .*$/gm) ?? [];
    for (const line of uses) {
      assert.match(
        line,
        /uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+\r?$/,
        name + ': ' + line.trim(),
      );
    }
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

  // cd-frontend always builds for production: the token sits on its build job's env line only,
  // next to the site URL, and no other CD workflow names it (release-build.yml, Part I, aside).
  const frontend = workflow('cd-frontend');
  const frontendEnv = frontend.match(
    /^  build:\r?\n[\s\S]*?^    env:\r?\n([\s\S]*?)^    steps:/m,
  )[1];
  assert.match(
    frontendEnv,
    /^      VITE_SITE_URL: \$\{\{ vars\.VITE_SITE_URL \}\}\r?\n      VITE_CF_ANALYTICS_TOKEN: \$\{\{ vars\.VITE_CF_ANALYTICS_TOKEN \}\}\r?$/m,
  );
  assert.equal(frontend.match(/VITE_CF_ANALYTICS_TOKEN/g).length, 2, 'only the build job env line');
  for (const name of ['cd-backend', 'cd-infra', 'terraform'].filter(cdWorkflowExists)) {
    assert.doesNotMatch(workflow(name), /VITE_CF_ANALYTICS_TOKEN/, name);
  }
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

// Part G onward: each CD workflow builds without AWS, then deploys from main through an environment.
// The rows join as their workflows land: cd-frontend (G3), cd-backend (H3); cd-infra and terraform
// add their own rows (a plan job in prod-plan) when they exist.
const CD_WORKFLOWS = [
  { file: 'cd-frontend', component: 'frontend', called: true, preflight: true },
  { file: 'cd-backend', component: 'backend', called: true, preflight: false },
];
const cdWorkflowExists = (file) =>
  existsSync(new URL('../.github/workflows/' + file + '.yml', import.meta.url));
/** The steps of a job, each as the text from its `- ` line to the next step. */
const jobSteps = (job) => job.split(/^ {6}- /m).slice(1);
const FRESH = "if: steps.fresh.outputs.superseded == ''";
/** Whether a trigger block declares `name` as a boolean input that defaults to false. */
const booleanInput = (block, name) =>
  new RegExp(
    '^ {6}' +
      name +
      ':\\r?\\n(?: {8}description: .*\\r?\\n)? {8}type: boolean\\r?\\n {8}default: false\\r?$',
    'm',
  ).test(block);

test('CD workflows build without AWS and deploy from main through prod', () => {
  // F4's untrusted-name probe was deleted after its denial; cd-frontend replaced F4's placeholder.
  assert.ok(!existsSync(new URL('../.github/workflows/oidc-probe.yml', import.meta.url)));
  const rows = CD_WORKFLOWS.filter(({ file }) => cdWorkflowExists(file));
  assert.ok(
    rows.some(({ file }) => file === 'cd-frontend'),
    'cd-frontend.yml exists',
  );
  for (const { file, component, called, preflight } of rows) {
    const source = workflow(file);
    const at = (what) => `${file}: ${what}`;

    // Triggers: push to main on the component's freshness paths, dispatch and (if called) call.
    const triggers = source.match(/^on:\r?\n([\s\S]*?)^permissions:/m)?.[1];
    assert.ok(triggers, at('on, then permissions'));
    assert.deepEqual(
      [...triggers.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]),
      ['push', 'workflow_dispatch', ...(called ? ['workflow_call'] : [])],
      at('triggers'),
    );
    assert.doesNotMatch(source, /pull_request/, at('no pull_request trigger'));
    const push = /^ {2}push:\r?\n((?: {4}.*\r?\n)+)/m.exec(triggers)[1];
    assert.match(push, /^ {4}branches: \[main\]\r?$/m, at('push branches'));
    const paths = [...push.matchAll(/^ {6}- ['"]?([^'"\r\n]+)['"]?\r?$/gm)].map((m) => m[1]);
    assert.deepEqual(
      paths,
      COMPONENT_PATHS[component].map((path) => (path.endsWith('/') ? path + '**' : path)),
      at('push paths are the freshness paths: directories with /**, files as-is'),
    );
    const callBlock = /^ {2}workflow_call:\r?\n((?: {4}.*\r?\n)+)/m.exec(triggers)?.[1] ?? '';
    const dispatchBlock = /^ {2}workflow_dispatch:\r?\n((?: {4}.*\r?\n)*)/m.exec(triggers)[1];
    if (called) assert.ok(booleanInput(callBlock, 'chained'), at('workflow_call input chained'));
    if (preflight) {
      assert.ok(booleanInput(dispatchBlock, 'first-publication'), at('dispatch first-publication'));
      assert.ok(booleanInput(callBlock, 'first-publication'), at('call first-publication'));
    }

    // Read-only by default; each job declares its own permissions, and id-token appears once.
    assert.match(source, /^permissions:\r?\n {2}contents: read\r?\n(?! )/m, at('permissions'));
    assert.deepEqual(jobIds(source), ['build', 'deploy'], at('jobs'));
    assert.equal(source.match(/id-token/g).length, 1, at('id-token once'));
    const build = jobBlock(source, 'build');
    const deploy = jobBlock(source, 'deploy');
    assert.match(build, /^ {4}permissions:\r?\n {6}contents: read\r?\n(?! {6})/m, at('build'));
    assert.match(
      deploy,
      /^ {4}permissions:\r?\n {6}id-token: write\r?\n {6}contents: read\r?\n {6}actions: read\r?\n(?! {6})/m,
      at('deploy permissions'),
    );
    // actions: read only for the freshness step's successor-run query (R-02).
    assert.equal(source.match(/actions: read/g).length, 1, at('actions: read once'));
    assert.doesNotMatch(build, /id-token|configure-aws-credentials|secrets\./);
    assert.match(build, BUILD_ENVIRONMENT, at('build environment'));

    // The deploy job: prod, after the build, in the one production write queue, no install.
    assert.match(deploy, /^ {4}needs: build\r?$/m, at('needs build'));
    assert.match(deploy, /^ {4}environment: prod\r?$/m, at('environment'));
    assert.match(
      deploy,
      /^ {4}concurrency:\r?\n {6}group: prod-write\r?\n {6}cancel-in-progress: false\r?\n {6}queue: max\r?\n(?! {6})/m,
      at('deploy concurrency'),
    );
    assert.doesNotMatch(source, /^concurrency:/m, at('no workflow-level concurrency'));
    assert.doesNotMatch(build, /concurrency:/, at('the build stays outside prod-write'));
    assert.doesNotMatch(deploy, /pnpm (?:install|i\b)|action-setup/, at('no pnpm in the OIDC job'));
    assert.doesNotMatch(deploy, /^ {4}if:/m, at('the prod environment branch policy decides'));

    // Every checkout keeps no credentials.
    const checkouts = source.match(
      /uses: actions\/checkout@[^\n]*\n(?: {8}with:\n(?: {10}.*\n)+)?/g,
    );
    assert.equal(checkouts.length, 2, at('one checkout per job'));
    for (const checkout of checkouts) assert.match(checkout, /^ {10}persist-credentials: false$/m);

    // First after checkout: freshness. A direct run skips when superseded; a chained run refuses.
    const steps = jobSteps(deploy);
    assert.match(steps[0], /^uses: actions\/checkout@/, at('checkout first'));
    assert.match(steps[0], /^ {10}fetch-depth: 0\r?$/m, at('full history for freshness'));
    const fresh = steps[1];
    assert.match(fresh, /^ {8}id: fresh\r?$/m, at('freshness step id'));
    assert.match(fresh, /^ {10}CHAINED: \$\{\{ inputs\.chained \}\}\r?$/m, at('chained via env'));
    // The direct form proves a successor run exists through gh, with the job's own token.
    assert.match(fresh, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}\r?$/m, at('gh token'));
    assert.equal(source.match(/GH_TOKEN/g).length, 1, at('GH_TOKEN only for freshness'));
    assert.match(
      fresh,
      new RegExp(
        '^ {10}if \\[ "\\$CHAINED" = true \\]; then\\r?\\n' +
          ' {12}node scripts/cd-freshness\\.mjs --refuse "\\$GITHUB_SHA" ' +
          component +
          '\\r?\\n {10}else\\r?\\n' +
          ' {12}node scripts/cd-freshness\\.mjs "\\$GITHUB_SHA" ' +
          component +
          '\\r?\\n {10}fi\\r?$',
        'm',
      ),
      at('freshness command'),
    );
    for (const step of steps.slice(2)) {
      assert.ok(step.includes('\n        ' + FRESH), at('gated: ' + step.split('\n')[0]));
    }
    // Inputs and secrets reach scripts only through env.
    for (const step of [...steps, ...jobSteps(build)]) {
      const script = step.slice(step.indexOf('run:'));
      if (step.includes('run:')) assert.doesNotMatch(script, /\$\{\{/, at('no ${{ in run'));
    }

    // Artifacts: one day, checksummed by the build and checked before use.
    const upload = build.slice(build.indexOf('actions/upload-artifact@'));
    assert.match(upload, /^ {10}retention-days: 1\r?$/m, at('retention'));
    assert.match(upload, /^ {10}if-no-files-found: error\r?$/m, at('upload must find files'));
    assert.match(build, /sha256sum \S+ > SHA256SUMS/, at('build writes SHA256SUMS'));
    const order = (...needles) => {
      const found = needles.map((needle) => deploy.indexOf(needle));
      assert.ok(
        found.every((index, i) => index >= 0 && (i === 0 || index > found[i - 1])),
        at('in order: ' + needles.join(' | ')),
      );
    };
    // The archive script checks SHA256SUMS against the exact file it then lists and extracts
    // (CD-03), so no separate sha256sum -c that could check a different file.
    order(
      'actions/download-artifact@',
      'node scripts/artifact-archive.mjs --sha256sums ',
      'aws-actions/configure-aws-credentials@',
    );
    assert.doesNotMatch(deploy, /sha256sum -c/, at('one checksum check, in the archive script'));

    // OIDC only, to the component's role.
    assert.match(
      deploy,
      new RegExp(
        '^ {10}role-to-assume: arn:aws:iam::\\$\\{\\{ secrets\\.PORTFOLIO_AWS_ACCOUNT \\}\\}:role/portfolio-portfolio-gh-' +
          component +
          '\\r?$',
        'm',
      ),
      at('role'),
    );
    assert.match(deploy, /^ {10}aws-region: us-east-1\r?$/m, at('region'));
    assert.match(deploy, /^ {10}mask-aws-account-id: true\r?$/m, at('mask'));
    assert.doesNotMatch(
      source,
      /aws-access-key-id|aws-secret-access-key|aws-session-token|web-identity-token-file|role-chaining|force-skip-oidc|continue-on-error/,
      at('OIDC only'),
    );
    assert.deepEqual(
      [...new Set(source.match(/secrets\.\w+/g))],
      ['secrets.PORTFOLIO_AWS_ACCOUNT'],
      at('the one secret'),
    );
  }
});

test('cd-frontend builds production pages, checks the live CSP, then deploys', () => {
  const source = workflow('cd-frontend');
  const build = jobBlock(source, 'build');
  const deploy = jobBlock(source, 'deploy');
  assert.match(build, /^ {6}VITE_SITE_URL: \$\{\{ vars\.VITE_SITE_URL \}\}\r?$/m);
  assert.match(build, /^ {8}run: pnpm install --frozen-lockfile\r?$/m);
  assert.match(build, /^ {8}run: pnpm turbo run build --filter=@portfolio\/frontend\.\.\.\r?$/m);
  assert.match(build, /tar -C frontend\/dist -cf site\.tar \.\r?$/m);
  assert.match(build, /sha256sum site\.tar > SHA256SUMS\r?$/m);
  assert.match(build, /^ {10}name: frontend-site-\$\{\{ github\.sha \}\}\r?$/m);
  assert.match(deploy, /^ {10}name: frontend-site-\$\{\{ github\.sha \}\}\r?$/m);

  // Credential-free preflight before AWS: the live /about headers must carry an enforcing CSP that
  // covers this build; first-publication also accepts a 403 or 404.
  const preflight = workflowStep(deploy, 'Check that the live CSP covers this build');
  assert.ok(preflight, 'missing the preflight step');
  assert.match(preflight, /^ {10}FIRST_PUBLICATION: \$\{\{ inputs\.first-publication \}\}\r?$/m);
  const curl = preflight.indexOf(
    `curl -sI https://iwamototech.ca${PROBE_PATH} > "$RUNNER_TEMP/live-headers.txt"`,
  );
  const check = preflight.indexOf(
    'node scripts/csp-coverage.mjs --require-enforcing frontend/dist - < "$RUNNER_TEMP/live-headers.txt"',
  );
  const first = preflight.indexOf(
    'node scripts/csp-coverage.mjs --require-enforcing --first-publication frontend/dist - < "$RUNNER_TEMP/live-headers.txt"',
  );
  assert.ok(curl >= 0 && check > curl && first > curl, 'capture, then check');
  assert.match(preflight, /dispatch cd-infra \(it chains cd-frontend\)/);
  assert.match(preflight, /set -euo pipefail/);
  assert.ok(
    deploy.indexOf('- name: Check that the live CSP covers this build') >
      deploy.indexOf('node scripts/artifact-archive.mjs ') &&
      deploy.indexOf('- name: Check that the live CSP covers this build') <
        deploy.indexOf('aws-actions/configure-aws-credentials@'),
    'unpack, preflight, then configure AWS',
  );
  assert.match(
    deploy,
    /^ {10}node scripts\/artifact-archive\.mjs --sha256sums "\$RUNNER_TEMP\/artifact\/SHA256SUMS" "\$RUNNER_TEMP\/artifact\/site\.tar" frontend\/dist\r?$/m,
  );

  // The publisher reads the same capture after AWS is configured.
  const publish = workflowStep(deploy, 'Deploy the site');
  assert.ok(publish, 'missing the publish step');
  assert.match(publish, /^ {10}FIRST_PUBLICATION: \$\{\{ inputs\.first-publication \}\}\r?$/m);
  assert.match(
    publish,
    /^ {12}node scripts\/frontend-deploy\.mjs frontend\/dist "\$RUNNER_TEMP\/live-headers\.txt"\r?$/m,
  );
  assert.match(
    publish,
    /^ {12}node scripts\/frontend-deploy\.mjs --first-publication frontend\/dist "\$RUNNER_TEMP\/live-headers\.txt"\r?$/m,
  );
  assert.ok(
    deploy.indexOf('aws-actions/configure-aws-credentials@') <
      deploy.indexOf('- name: Deploy the site'),
  );
  assert.deepEqual(
    (deploy.match(/uses: [\w./-]+@/g) ?? []).map((uses) => uses.slice(6, -1)),
    [
      'actions/checkout',
      'actions/setup-node',
      'actions/download-artifact',
      'aws-actions/configure-aws-credentials',
    ],
  );
});

test('the README documents frontend CD and its two operator steps', () => {
  const readme = read('README.md');
  const section = readme.match(/^### Frontend CD\r?\n([\s\S]*?)^### /m)?.[1];
  assert.ok(section, 'README › AWS releases › Frontend CD');
  assert.match(section, /`prod`/);
  assert.match(section, /dispatch cd-infra \(it chains cd-frontend\)/);
  assert.match(section, /never prunes the bucket root/);
  assert.match(section, /--paths "\/\$route" "\/\$route\/index\.html"/);
  assert.match(
    section,
    /aws s3 rm "s3:\/\/\$\(out SiteBucketName\)\/\$route\/index\.html" --profile admin/,
  );
  assert.ok(
    section.includes('gh workflow run cd-frontend.yml --ref main -f first-publication=true'),
  );
  // CD-01: the sentinel is the probed page, not the root index.html.
  assert.ok(
    section
      .replace(/\s+/g, ' ')
      .includes('holds `about/index.html` (the probed page) or `_release/frontend.json`'),
  );
  // Since G1 the stack no longer uploads the site.
  assert.doesNotMatch(readme, /site directories already zipped|Lambda and site assets/);

  // R-01: a recovery that replaced the bucket or distribution re-points the toolkit, reads both
  // role policies back and confirms DNS reaches the new distribution, all before the dispatch.
  const dispatch = section.indexOf(
    'gh workflow run cd-frontend.yml --ref main -f first-publication',
  );
  const steps = [
    '--parameter-overrides SiteBucketName=',
    'DistributionId=',
    'aws iam get-role-policy --role-name portfolio-portfolio-gh-frontend',
    'aws iam get-role-policy --role-name portfolio-portfolio-gh-infra-plan',
    "sed -E 's/[0-9]{12}/<account>/g'",
    'aws cloudfront get-distribution --id',
    'aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID"',
  ].map((needle) => [needle, section.indexOf(needle)]);
  for (const [needle, index] of steps) {
    assert.ok(index >= 0 && index < dispatch, 'before the dispatch: ' + needle);
  }
  const bootstrap = read('infra/bootstrap/README.md');
  const replacing = bootstrap.match(
    /^### Replacing a CloudFront or ACM resource\r?\n([\s\S]*?)^#/m,
  )?.[1];
  assert.match(
    replacing.replace(/\s+/g, ' '),
    /replaced site bucket or distribution also needs `SiteBucketName` or `DistributionId` updated before frontend CD can publish/,
  );
});

test('cd-backend builds the CDK contact bundle, then deploys or rolls back through the alias', () => {
  const source = workflow('cd-backend');
  const build = jobBlock(source, 'build');
  const deploy = jobBlock(source, 'deploy');

  // The bundle CloudFormation also packages: the same directory infra/bin/app.ts hands to CDK.
  assert.match(read('infra/bin/app.ts'), /resolve\(repoRoot, 'backend\/dist\/apps\/contact'\)/);
  assert.match(build, /^ {8}run: pnpm install --frozen-lockfile\r?$/m);
  assert.match(build, /^ {8}run: pnpm turbo run build --filter=@portfolio\/backend\.\.\.\r?$/m);
  assert.match(build, /tar -C backend\/dist\/apps\/contact -cf contact\.tar \.\r?$/m);
  assert.match(build, /sha256sum contact\.tar > SHA256SUMS\r?$/m);
  assert.doesNotMatch(build, /vars\./, 'the backend build reads no variables');
  assert.match(build, /^ {10}name: backend-contact-\$\{\{ github\.sha \}\}\r?$/m);
  assert.match(deploy, /^ {10}name: backend-contact-\$\{\{ github\.sha \}\}\r?$/m);

  // Dispatch takes an optional rollback target; a push or a chained call always deploys.
  const dispatch = /^ {2}workflow_dispatch:\r?\n((?: {4}.*\r?\n)*)/m.exec(source)[1];
  assert.match(
    dispatch,
    /^ {6}rollback-to:\r?\n {8}description: .*\r?\n {8}type: string\r?\n {8}default: ''\r?$/m,
  );

  // Verify and unpack with the archive script, zip deterministically, then assume the role.
  const unpack = workflowStep(deploy, 'Verify, unpack and zip the bundle');
  assert.ok(unpack, 'missing the unpack step');
  assert.match(unpack, /set -euo pipefail/);
  const archive = unpack.indexOf(
    'node scripts/artifact-archive.mjs --sha256sums "$RUNNER_TEMP/artifact/SHA256SUMS" "$RUNNER_TEMP/artifact/contact.tar" "$RUNNER_TEMP/contact"',
  );
  const zip = unpack.indexOf(
    `node -e "import('./scripts/release-assembly.mjs').then((m) => require('node:fs').writeFileSync(process.argv[2], m.zipDirectory(process.argv[1])))" "$RUNNER_TEMP/contact" "$RUNNER_TEMP/contact.zip"`,
  );
  assert.ok(archive >= 0 && zip > archive, 'unpack, then zip');

  const publish = workflowStep(deploy, 'Deploy or roll back the contact function');
  assert.ok(publish, 'missing the deploy step');
  assert.match(publish, /^ {10}ROLLBACK_TO: \$\{\{ inputs\.rollback-to \}\}\r?$/m);
  assert.match(
    publish,
    /^ {10}if \[ -n "\$ROLLBACK_TO" \]; then\r?\n {12}node scripts\/backend-deploy\.mjs rollback "\$ROLLBACK_TO"\r?\n {10}else\r?\n {12}node scripts\/backend-deploy\.mjs deploy "\$RUNNER_TEMP\/contact\.zip"\r?\n {10}fi\r?$/m,
  );
  assert.ok(
    deploy.indexOf('- name: Verify, unpack and zip the bundle') <
      deploy.indexOf('aws-actions/configure-aws-credentials@') &&
      deploy.indexOf('aws-actions/configure-aws-credentials@') <
        deploy.indexOf('- name: Deploy or roll back the contact function'),
    'unpack and zip, configure AWS, then deploy',
  );
  assert.deepEqual(
    (deploy.match(/uses: [\w./-]+@/g) ?? []).map((uses) => uses.slice(6, -1)),
    [
      'actions/checkout',
      'actions/setup-node',
      'actions/download-artifact',
      'aws-actions/configure-aws-credentials',
    ],
  );
});

test('the README documents backend CD, its rollback and its preconditions', () => {
  const section = read('README.md').match(/^### Backend CD\r?\n([\s\S]*?)^### /m)?.[1];
  assert.ok(section, 'README › AWS releases › Backend CD');
  const text = section.replace(/\s+/g, ' ');
  assert.match(text, /`prod`/);
  assert.ok(text.includes('gh workflow run cd-backend.yml --ref main -f rollback-to='));
  assert.ok(text.includes('cloudfront:GetDistribution'));
  assert.ok(text.includes('lambda:GetFunctionUrlConfig'));
  assert.ok(text.includes('#contact-origin'));
});
