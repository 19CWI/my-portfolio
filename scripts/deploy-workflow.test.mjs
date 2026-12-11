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

test('manual releases are main-only and call the reusable release build', () => {
  const source = workflow('deploy');
  const triggers = source.match(/^on:\r?\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual(
    [...triggers.matchAll(/^  (\w+):/gm)].map((match) => match[1]),
    ['workflow_dispatch'],
  );
  assert.deepEqual(jobIds(source), ['build']);
  const build = jobBlock(source, 'build');
  assert.match(build, /^ {4}if: github\.ref == 'refs\/heads\/main'\r?$/m);
  assert.match(build, /^ {4}uses: \.\/\.github\/workflows\/release-build\.yml\r?$/m);
  assert.match(build, /^ {6}target: \$\{\{ inputs\.target \}\}\r?$/m);
  assert.match(build, /^ {6}expire-messages: \$\{\{ inputs\.expire-messages \}\}\r?$/m);
  assert.match(build, /^ {6}retention-days: 7\r?$/m);
  assert.match(build, /^ {6}encrypt-for: owner\r?$/m);
  assert.match(build, /^ {4}permissions:\r?\n {6}contents: read\r?\n(?! {6})/m);
  // Decision 17: the secrets pass by name, never with inherit.
  assert.match(
    build,
    /^ {4}secrets:\r?\n {6}PORTFOLIO_AWS_ACCOUNT: \$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}\r?\n {6}PORTFOLIO_VALIDATION_AWS_ACCOUNT: \$\{\{ secrets\.PORTFOLIO_VALIDATION_AWS_ACCOUNT \}\}\r?$/m,
  );
  assert.doesNotMatch(source, /inherit|id-token:|configure-aws-credentials|environment:/);
});

test('the release build publishes the encrypted artifact and has no AWS access', () => {
  const source = workflow('release-build');
  const triggers = source.match(/^on:\r?\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual(
    [...triggers.matchAll(/^  (\w+):/gm)].map((match) => match[1]),
    ['workflow_call'],
  );
  for (const input of ['target', 'expire-messages', 'retention-days', 'encrypt-for']) {
    assert.match(triggers, new RegExp('^ {6}' + input + ':\\r?$', 'm'), input);
  }
  assert.match(
    triggers,
    /^ {4}secrets:\r?\n {6}PORTFOLIO_AWS_ACCOUNT:\r?\n {8}required: true\r?\n {6}PORTFOLIO_VALIDATION_AWS_ACCOUNT:\r?\n {8}required: false\r?$/m,
  );
  for (const output of [
    'artifact-name',
    'assembly-sha256',
    'frontend-digest',
    'artifact-sha256',
    'release-tar-sha256',
  ]) {
    assert.match(
      triggers,
      new RegExp(
        '^ {6}' +
          output +
          ':\\r?\\n(?: {8}description: .*\\r?\\n)? {8}value: \\$\\{\\{ jobs\\.build\\.outputs\\.' +
          output +
          ' \\}\\}\\r?$',
        'm',
      ),
      output,
    );
  }
  assert.deepEqual(jobIds(source), ['build']);
  const build = jobBlock(source, 'build');
  assert.match(build, /^ {6}artifact-name: portfolio-assembly-\$\{\{ github\.sha \}\}\r?$/m);
  assert.match(
    build,
    /^ {6}assembly-sha256: \$\{\{ steps\.package\.outputs\.assembly-sha256 \}\}\r?$/m,
  );
  assert.match(
    build,
    /^ {6}frontend-digest: \$\{\{ steps\.digest\.outputs\.frontend-digest \}\}\r?$/m,
  );
  assert.match(read('scripts/release-assembly.mjs'), /'assembly-sha256=' \+ values\.digest/);
  assert.ok(
    build.includes(
      `node -e "import('./scripts/build-digest.mjs').then((m) => console.log('frontend-digest=' + m.treeDigest('frontend/dist')))" >> "$GITHUB_OUTPUT"`,
    ),
  );
  assert.match(source, /actions\/upload-artifact@/);
  assert.match(build, /^ {10}retention-days: \$\{\{ inputs\.retention-days \}\}\r?$/m);
  assert.match(build, /^ {8}id: package\r?\n {8}run: node scripts\/release-assembly\.mjs create/m);
  assert.match(source, /^permissions:\r?\n {2}contents: read\r?\n(?! )/m);
  assert.match(build, /^ {4}permissions:\r?\n {6}contents: read\r?\n(?! {6})/m);
  assert.doesNotMatch(
    source,
    /id-token|configure-aws-credentials|\bcdk deploy\b|\bdeploy-aws\b|origin-stage|PORTFOLIO_ORIGIN_STAGE/,
  );
  // Its inputs come from prod-build alone; prod (which a deploy role trusts) never appears.
  assert.match(build, BUILD_ENVIRONMENT);
  assert.equal(source.match(/environment:/g).length, 1);
});

test('release builds read the account IDs from secrets, which logs mask, never from variables', () => {
  const source = workflow('release-build');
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
  const source = workflow('release-build');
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
  assert.match(encrypt, /^ {8}id: encrypt\r?$/m);
  assert.match(encrypt, /^ {10}ENCRYPT_FOR: \$\{\{ inputs\.encrypt-for \}\}\r?$/m);
  assert.match(
    encrypt,
    /^ {10}OWNER_RECIPIENT: \$\{\{ vars\.PORTFOLIO_RELEASE_AGE_RECIPIENT \}\}\r?$/m,
  );
  assert.match(
    encrypt,
    /^ {10}PIPELINE_RECIPIENT: \$\{\{ vars\.PORTFOLIO_PIPELINE_AGE_RECIPIENT \}\}\r?$/m,
  );
  const script = encrypt.slice(encrypt.indexOf('run: |'));
  assert.ok(script.startsWith('run: |'), 'the encrypt step runs a script');
  assert.doesNotMatch(script, /\$\{\{/, 'the recipients reach the script through env only');
  assert.match(script, /set -euo pipefail/);
  assert.match(script, /if \[\[ ! "\$OWNER_RECIPIENT" =~ \^age1\[0-9a-z\]\+\$ \]\]; then/);
  assert.match(script, /Set the PORTFOLIO_RELEASE_AGE_RECIPIENT variable/);
  // ICD-02: the pipeline key must exist and differ from the owner's, and nothing else is chosen.
  assert.ok(
    script.includes(
      'if [[ ! "$PIPELINE_RECIPIENT" =~ ^age1[0-9a-z]+$ || "$PIPELINE_RECIPIENT" == "$OWNER_RECIPIENT" ]]; then',
    ),
  );
  assert.match(script, /Set the PORTFOLIO_PIPELINE_AGE_RECIPIENT variable/);
  assert.match(script, /echo 'encrypt-for is owner or pipeline\.'\r?\n {12}exit 1/);
  assert.match(script, /exit 1/);
  assert.match(script, /printf '%s\\n' "\$recipient" > "\$recipient_file"/);
  // tar of "." carries hidden files, so the upload needs no include-hidden-files. ICD-04: both
  // digests go out as outputs, for the consumers to check before decrypting and extracting.
  inOrder(
    script,
    [
      'tar -C release -cf "$RUNNER_TEMP/release.tar" .',
      `echo "release-tar-sha256=$(sha256sum "$RUNNER_TEMP/release.tar" | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"`,
      'age -R "$recipient_file" -o release.tar.age "$RUNNER_TEMP/release.tar"',
      'rm "$RUNNER_TEMP/release.tar"',
      `echo "artifact-sha256=$(sha256sum release.tar.age | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"`,
    ],
    'encrypt',
  );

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

test('the README decrypts the release before prepare and names the stored credentials', () => {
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
  // J1: jobs exchange OIDC tokens for roles; the Cloudflare token is the only stored credential.
  assert.match(readme, /No environment holds an AWS credential/);
  assert.match(
    readme,
    /The only credential GitHub stores is the read-only Cloudflare API token, in the two Cloudflare\s+environments\./,
  );
  assert.match(
    readme,
    /^- \*\*`cloudflare-plan` and `cloudflare`:\*\* the secrets `CLOUDFLARE_API_TOKEN`,\s+`CLOUDFLARE_ACCOUNT_ID` and `PORTFOLIO_AWS_ACCOUNT`/m,
  );
  assert.match(
    readme,
    /^- \*\*`prod-plan`:\*\* the secrets `PORTFOLIO_AWS_ACCOUNT` and `PORTFOLIO_PIPELINE_AGE_IDENTITY`/m,
  );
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
    // A local reusable workflow (./.github/workflows/…) runs from the caller's own commit.
    const uses = (source.match(/^\s*(?:- )?uses: .*$/gm) ?? []).filter(
      (line) => !/uses: \.\/\.github\/workflows\/[\w-]+\.yml\r?$/.test(line),
    );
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
  assert.doesNotMatch(workflow('release-build'), originStage);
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
  const source = workflow('release-build');
  const check = source.indexOf('run: pnpm check');
  const synth = source.search(/run: pnpm synth\r?\n/);
  const pack = source.indexOf('release-assembly.mjs create infra/cdk.out');
  assert.ok(check >= 0 && check < synth && synth < pack, 'pnpm check, pnpm synth, then package');
  assert.doesNotMatch(source, /synth-fixture|synth:check|cdk\.check\.out/);
});

test('the analytics token reaches production builds only', () => {
  assert.doesNotMatch(workflow('deploy'), /VITE_CF_ANALYTICS_TOKEN/);
  const source = workflow('release-build');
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
  const source = workflow('release-build');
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
// The rows are cd-frontend (G3) and cd-backend (H3). cd-infra (I3) and terraform (K5) plan before
// they apply, so they have their own tests below.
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

test('chained deploy jobs check their OIDC claims before assuming a role (F-01)', () => {
  for (const component of ['frontend', 'backend']) {
    const file = 'cd-' + component;
    const deploy = jobBlock(workflow(file), 'deploy');
    const claims = workflowStep(deploy, 'Check the OIDC claims');
    assert.ok(claims, file + ': missing the claims step');
    assert.match(claims, /^ {10}CHAINED: \$\{\{ inputs\.chained \}\}\r?$/m);
    assert.ok(claims.includes(`node scripts/oidc-claims.mjs ${file}.yml chained`), file);
    assert.ok(claims.includes(`node scripts/oidc-claims.mjs ${file}.yml direct`), file);
    const at = (needle) => deploy.indexOf(needle);
    assert.ok(
      at('- name: Check the OIDC claims') > at('id: fresh') &&
        at('- name: Check the OIDC claims') < at('aws-actions/configure-aws-credentials@') &&
        at('aws-actions/configure-aws-credentials@') < at('- name: Show the assumed role'),
      file + ': freshness, claims, assume, then show the role',
    );
    assert.match(
      workflowStep(deploy, 'Show the assumed role'),
      /run: aws sts get-caller-identity --query Arn --output text\r?$/m,
    );
  }
});

/** The `needs.<job>` names a job's `if:`, `with:`, `env:` and `outputs:` lines reference. */
const referencedNeeds = (block) =>
  [...block.matchAll(/needs\.([\w-]+)\./g)].map((match) => match[1]);
const declaredNeeds = (block) => {
  const line = block.match(/^ {4}needs: (.+?)\r?$/m)?.[1];
  if (!line) return [];
  return line.startsWith('[')
    ? line
        .slice(1, -1)
        .split(',')
        .map((id) => id.trim())
    : [line.trim()];
};

test('every needs.<job> a job references is one of its own needs', () => {
  const directory = new URL('../.github/workflows/', import.meta.url);
  for (const name of readdirSync(directory).filter((file) => file.endsWith('.yml'))) {
    const source = readFileSync(new URL(name, directory), 'utf8');
    if (!/^jobs:/m.test(source)) continue;
    for (const id of jobIds(source)) {
      const block = jobBlock(source, id);
      const needs = declaredNeeds(block);
      for (const used of referencedNeeds(block)) {
        assert.ok(needs.includes(used), `${name}: job ${id} reads needs.${used}`);
      }
    }
  }
});

test('cd-infra triggers on infra pushes and dispatch, and builds through the release build', () => {
  const source = workflow('cd-infra');
  const triggers = source.match(/^on:\r?\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual(
    [...triggers.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]),
    ['push', 'workflow_dispatch'],
  );
  assert.match(
    triggers,
    /^ {2}push:\r?\n {4}branches: \[main\]\r?\n {4}paths:\r?\n {6}- 'infra\/\*\*'\r?\n {6}- '!infra\/bootstrap\/\*\*'\r?$/m,
  );
  assert.ok(booleanInput(triggers, 'allow-guarded-changes'));
  assert.match(source, /^permissions:\r?\n {2}contents: read\r?\n(?! )/m);
  assert.match(
    source,
    /^concurrency:\r?\n {2}group: cd-infra\r?\n {2}cancel-in-progress: false\r?$/m,
  );
  assert.deepEqual(jobIds(source), ['build', 'plan', 'execute', 'backend', 'frontend', 'complete']);

  const build = jobBlock(source, 'build');
  assert.match(build, /^ {4}uses: \.\/\.github\/workflows\/release-build\.yml\r?$/m);
  assert.match(build, /^ {6}target: production\r?$/m);
  assert.match(build, /^ {6}expire-messages: true\r?$/m);
  assert.match(build, /^ {6}retention-days: 1\r?$/m);
  assert.match(build, /^ {6}encrypt-for: pipeline\r?$/m);
  // ICD-01: the plan refuses a superseded commit first, since an empty plan chains from it.
  assert.match(
    workflowStep(jobBlock(source, 'plan'), 'Check that no newer commit supersedes this plan'),
    /run: node scripts\/cd-freshness\.mjs --refuse "\$GITHUB_SHA" infra\r?$/m,
  );
  assert.match(
    build,
    /^ {4}secrets:\r?\n {6}PORTFOLIO_AWS_ACCOUNT: \$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}\r?$/m,
  );

  // Decision 17: two secrets, passed by name; no freeze control, no toolkit, no analytics token.
  assert.deepEqual([...new Set(source.match(/secrets\.\w+/g))].toSorted(), [
    'secrets.PORTFOLIO_AWS_ACCOUNT',
    'secrets.PORTFOLIO_PIPELINE_AGE_IDENTITY',
  ]);
  assert.doesNotMatch(
    source,
    /inherit|requireFreeze|PortfolioToolkit|FreezeAssets=true|VITE_CF_ANALYTICS_TOKEN|aws-access-key-id|web-identity-token-file|continue-on-error/,
  );
  assert.doesNotMatch(source, /^ {6}FreezeAssets:/m, 'no freeze input');
  for (const line of source.match(/^ {10}mask-aws-account-id: .*$/gm)) {
    assert.match(line, /true\r?$/);
  }
  assert.equal(
    source.match(/configure-aws-credentials@/g).length,
    source.match(/mask-aws-account-id: true/g).length,
  );
  // Inputs, outputs and secrets reach scripts only through env.
  for (const id of ['plan', 'execute', 'complete']) {
    for (const step of jobSteps(jobBlock(source, id))) {
      if (step.includes('run:')) assert.doesNotMatch(step.slice(step.indexOf('run:')), /\$\{\{/);
    }
  }
  const checkouts = source.match(/uses: actions\/checkout@[^\n]*\n(?: {8}with:\n(?: {10}.*\n)+)?/g);
  assert.equal(checkouts.length, 3);
  for (const checkout of checkouts) {
    assert.match(checkout, /^ {10}persist-credentials: false$/m);
    assert.match(checkout, /^ {10}fetch-depth: 0$/m);
  }
});

const roleLine = (name) =>
  new RegExp(
    '^ {10}role-to-assume: arn:aws:iam::\\$\\{\\{ secrets\\.PORTFOLIO_AWS_ACCOUNT \\}\\}:role/portfolio-portfolio-' +
      name +
      '\\r?$',
    'm',
  );
const inOrder = (block, needles, message) => {
  const found = needles.map((needle) =>
    typeof needle === 'string' ? block.indexOf(needle) : block.search(needle),
  );
  assert.ok(
    found.every((index, i) => index >= 0 && (i === 0 || index > found[i - 1])),
    message + ': ' + needles.join(' | '),
  );
};

test('cd-infra plans with gh-infra-plan, chains to the prepare role and stops on the guard', () => {
  const plan = jobBlock(workflow('cd-infra'), 'plan');
  assert.match(plan, /^ {4}needs: build\r?$/m);
  assert.match(plan, /^ {4}environment: prod-plan\r?$/m);
  assert.match(
    plan,
    /^ {4}permissions:\r?\n {6}id-token: write\r?\n {6}contents: read\r?\n(?! {6})/m,
  );
  assert.doesNotMatch(plan, /concurrency:|pnpm|action-setup/);
  for (const output of [
    'has-changes',
    'change-set-ref',
    'guard',
    'lambda-changed',
    'site-edge-changed',
  ]) {
    assert.match(
      plan,
      new RegExp(
        '^ {6}' + output + ': \\$\\{\\{ steps\\.prepare\\.outputs\\.' + output + ' \\}\\}\\r?$',
        'm',
      ),
      output,
    );
  }
  for (const output of ['backend-pending', 'frontend-pending']) {
    assert.match(
      plan,
      new RegExp(
        '^ {6}' + output + ': \\$\\{\\{ steps\\.state\\.outputs\\.' + output + ' \\}\\}\\r?$',
        'm',
      ),
      output,
    );
  }
  assert.match(plan, roleLine('gh-infra-plan'));
  assert.match(
    plan,
    /^ {10}role-chaining: true\r?\n {10}role-skip-session-tagging: true\r?\n {10}role-to-assume: arn:aws:iam::\$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}:role\/portfolio-portfolio-prepare-us-east-1\r?$/m,
  );
  const state = workflowStep(plan, 'Read the deployment state');
  assert.match(
    state,
    /^ {10}FRONTEND_DIGEST: \$\{\{ needs\.build\.outputs\.frontend-digest \}\}\r?$/m,
  );
  assert.match(
    state,
    /run: node scripts\/deploy-state\.mjs "\$GITHUB_SHA" "\$FRONTEND_DIGEST"\r?$/m,
  );
  const prepare = workflowStep(plan, 'Prepare the change set');
  assert.match(prepare, /^ {10}PORTFOLIO_PIPELINE_PREPARE: 'true'\r?$/m);
  assert.match(
    prepare,
    /run: node scripts\/prepare-release\.mjs "\$RUNNER_TEMP\/release" "\$GITHUB_SHA" "\$GITHUB_RUN_ID" "\$ASSEMBLY_SHA256"\r?$/m,
  );
  assert.match(
    workflowStep(plan, 'Fetch the reviewed CDK CLI'),
    /cli=\$\(node scripts\/fetch-cdk-cli\.mjs "\$RUNNER_TEMP\/cdk-cli"\)\r?\n {10}echo "PORTFOLIO_CDK_CLI=\$cli" >> "\$GITHUB_ENV"/,
  );
  const guard = workflowStep(plan, 'Stop on a guarded change');
  assert.match(
    guard,
    /^ {8}if: steps\.prepare\.outputs\.guard == 'tripped' && !inputs\.allow-guarded-changes\r?$/m,
  );
  assert.match(guard, /exit 1\r?$/m);
  inOrder(
    plan,
    [
      '- name: Check that no newer commit supersedes this plan',
      roleLine('gh-infra-plan'),
      '- name: Read the deployment state',
      '- name: Decrypt the release',
      '- name: Fetch the reviewed CDK CLI',
      'role-chaining: true',
      '- name: Prepare the change set',
      '- name: Stop on a guarded change',
    ],
    'plan order',
  );
});

test('cd-infra executes only the verified change set, in prod-write, after the re-plan check', () => {
  const execute = jobBlock(workflow('cd-infra'), 'execute');
  assert.match(execute, /^ {4}needs: \[build, plan\]\r?$/m);
  assert.match(execute, /^ {4}if: needs\.plan\.outputs\.has-changes == 'true'\r?$/m);
  assert.match(execute, /^ {4}environment: prod\r?$/m);
  assert.match(
    execute,
    /^ {4}concurrency:\r?\n {6}group: prod-write\r?\n {6}cancel-in-progress: false\r?\n {6}queue: max\r?\n(?! {6})/m,
  );
  assert.match(
    execute,
    /^ {4}permissions:\r?\n {6}id-token: write\r?\n {6}contents: read\r?\n(?! {6})/m,
  );
  assert.match(execute, roleLine('gh-infra-execute'));
  assert.match(
    execute,
    /^ {10}role-chaining: true\r?\n {10}role-skip-session-tagging: true\r?\n {10}role-to-assume: arn:aws:iam::\$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}:role\/portfolio-portfolio-execute-us-east-1\r?$/m,
  );
  assert.match(
    workflowStep(execute, 'Check that no newer commit supersedes this plan'),
    /run: node scripts\/cd-freshness\.mjs --refuse "\$GITHUB_SHA" infra\r?$/m,
  );
  const required = workflowStep(execute, 'Require the planned change set');
  assert.match(
    required,
    /^ {10}CHANGE_SET_REF: \$\{\{ needs\.plan\.outputs\.change-set-ref \}\}\r?$/m,
  );
  assert.match(required, /if \[ -z "\$CHANGE_SET_REF" \]; then[\s\S]*exit 1/);
  const verify = workflowStep(execute, 'Verify the frozen release');
  assert.match(verify, /^ {8}id: verify\r?$/m);
  assert.match(
    verify,
    /run: node scripts\/verify-release-assets\.mjs "\$RUNNER_TEMP\/release" "\$GITHUB_SHA" "\$GITHUB_RUN_ID" "\$ASSEMBLY_SHA256" "\$CHANGE_SET_REF"\r?$/m,
  );
  assert.match(read('scripts/verify-release-assets.mjs'), /'change-set-arn=' \+ arn/);
  const run = workflowStep(execute, 'Execute the reviewed change set');
  assert.match(
    run,
    /^ {10}CHANGE_SET_ARN: \$\{\{ steps\.verify\.outputs\.change-set-arn \}\}\r?$/m,
  );
  inOrder(
    run,
    [
      'if [ -z "$CHANGE_SET_ARN" ]; then',
      'exit 1',
      'aws cloudformation execute-change-set --change-set-name "$CHANGE_SET_ARN"',
      'aws cloudformation wait stack-update-complete --stack-name PortfolioStack',
    ],
    'execute',
  );
  assert.equal(execute.match(/execute-change-set/g).length, 1);
  const reminder = workflowStep(execute, 'Remind to reopen publication');
  assert.match(reminder, /^ {8}if: always\(\)\r?$/m);
  assert.ok(
    reminder.includes(
      'Reopen publication: `FreezeAssets=false` through the toolkit review flow.\' >> "$GITHUB_STEP_SUMMARY"',
    ),
  );
  inOrder(
    execute,
    [
      '- name: Check that no newer commit supersedes this plan',
      '- name: Require the planned change set',
      '- name: Decrypt the release',
      roleLine('gh-infra-execute'),
      'role-chaining: true',
      '- name: Verify the frozen release',
      '- name: Execute the reviewed change set',
      '- name: Remind to reopen publication',
    ],
    'execute order',
  );
  assert.ok(jobSteps(execute).at(-1).startsWith('name: Remind to reopen publication'));
});

test('cd-infra checks, decrypts with its own key and checks again before extracting', () => {
  const source = workflow('cd-infra');
  for (const id of ['plan', 'execute']) {
    const block = jobBlock(source, id);
    assert.match(
      block,
      /^ {10}name: \$\{\{ needs\.build\.outputs\.artifact-name \}\}\r?\n {10}path: \$\{\{ runner\.temp \}\}\/artifact\r?$/m,
    );
    const decrypt = workflowStep(block, 'Decrypt the release');
    // ICD-02: the pipeline's own identity, never the owner's workstation key.
    assert.match(
      decrypt,
      /^ {10}AGE_IDENTITY: \$\{\{ secrets\.PORTFOLIO_PIPELINE_AGE_IDENTITY \}\}\r?$/m,
    );
    assert.match(
      decrypt,
      /^ {10}ARTIFACT_SHA256: \$\{\{ needs\.build\.outputs\.artifact-sha256 \}\}\r?$/m,
    );
    assert.match(
      decrypt,
      /^ {10}RELEASE_TAR_SHA256: \$\{\{ needs\.build\.outputs\.release-tar-sha256 \}\}\r?$/m,
    );
    // ICD-04: ciphertext digest, decrypt to a private file, then the archive script checks the
    // tar's digest and every entry before extracting into an empty directory.
    inOrder(
      decrypt,
      [
        'set -euo pipefail',
        'echo "$ARTIFACT_SHA256  $RUNNER_TEMP/artifact/release.tar.age" | sha256sum -c -',
        'umask 077',
        `trap 'rm -f "$identity"' EXIT`,
        `printf '%s\\n' "$AGE_IDENTITY" > "$identity"`,
        'age -d -i "$identity" -o "$RUNNER_TEMP/release.tar" "$RUNNER_TEMP/artifact/release.tar.age"',
        'echo "$RELEASE_TAR_SHA256  release.tar" > "$RUNNER_TEMP/RELEASE_SHA256SUMS"',
        'node scripts/artifact-archive.mjs --sha256sums "$RUNNER_TEMP/RELEASE_SHA256SUMS" "$RUNNER_TEMP/release.tar" "$RUNNER_TEMP/release"',
      ],
      id + ' decrypt',
    );
    assert.doesNotMatch(
      decrypt,
      /tar -x|\| tar/,
      id + ': no extraction outside the archive script',
    );
    // The plan assumes the prepare role only after the release and the CLI are checked.
    if (id === 'plan') {
      inOrder(
        block,
        [
          '- name: Decrypt the release',
          '- name: Fetch the reviewed CDK CLI',
          'role-chaining: true',
        ],
        'plan: check, then chain',
      );
    }
    assert.ok(
      workflowStep(block, 'Install age').includes(
        'echo "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd  $archive" | sha256sum -c -',
      ),
    );
  }
  assert.doesNotMatch(jobBlock(source, 'complete'), /AGE_IDENTITY|download-artifact/);
  assert.doesNotMatch(source, /upload-artifact/);
});

test('cd-infra chains both deploys after a successful or skipped execute', () => {
  const source = workflow('cd-infra');
  for (const [id, changed, pending] of [
    ['backend', 'lambda-changed', 'backend-pending'],
    ['frontend', 'site-edge-changed', 'frontend-pending'],
  ]) {
    const block = jobBlock(source, id);
    assert.match(block, /^ {4}needs: \[plan, execute\]\r?$/m, id);
    assert.ok(
      block.includes(
        `    if: always() && needs.plan.result == 'success' && (needs.execute.result == 'success' || needs.execute.result == 'skipped') && (needs.plan.outputs.${changed} == 'true' || needs.plan.outputs.${pending} == 'true')\n`,
      ),
      id + ' if',
    );
    assert.match(
      block,
      new RegExp('^ {4}uses: \\./\\.github/workflows/cd-' + id + '\\.yml\\r?$', 'm'),
    );
    assert.match(block, /^ {4}with:\r?\n {6}chained: true\r?$/m, id);
    // The called deploy job needs id-token and actions: read; a caller can't grant less.
    assert.match(
      block,
      /^ {4}permissions:\r?\n {6}contents: read\r?\n {6}id-token: write\r?\n {6}actions: read\r?\n(?! {6})/m,
      id,
    );
    assert.match(
      block,
      /^ {4}secrets:\r?\n {6}PORTFOLIO_AWS_ACCOUNT: \$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}\r?$/m,
    );
  }
});

test('cd-infra is complete only when the execute ran when needed and nothing is pending', () => {
  const complete = jobBlock(workflow('cd-infra'), 'complete');
  assert.match(complete, /^ {4}needs: \[build, plan, execute, backend, frontend\]\r?$/m);
  assert.match(complete, /^ {4}if: always\(\) && needs\.plan\.result == 'success'\r?$/m);
  assert.match(complete, /^ {4}environment: prod-plan\r?$/m);
  assert.match(
    complete,
    /^ {4}concurrency:\r?\n {6}group: prod-write\r?\n {6}cancel-in-progress: false\r?\n {6}queue: max\r?\n(?! {6})/m,
  );
  assert.match(complete, roleLine('gh-infra-plan'));
  assert.doesNotMatch(complete, /role-chaining/);
  const executed = workflowStep(complete, 'Require the execution when there were changes');
  assert.match(executed, /^ {10}HAS_CHANGES: \$\{\{ needs\.plan\.outputs\.has-changes \}\}\r?$/m);
  assert.match(executed, /^ {10}EXECUTE_RESULT: \$\{\{ needs\.execute\.result \}\}\r?$/m);
  assert.ok(
    executed.includes(`if [ "$HAS_CHANGES" = true ] && [ "$EXECUTE_RESULT" != success ]; then`),
  );
  assert.ok(
    executed.includes(
      "The change set wasn't executed ($EXECUTE_RESULT); the stack isn't at this commit. Re-plan from main.",
    ),
  );
  const none = workflowStep(complete, 'Require nothing pending');
  assert.match(
    none,
    /run: node scripts\/deploy-state\.mjs "\$GITHUB_SHA" "\$FRONTEND_DIGEST" --require-none\r?$/m,
  );
  inOrder(
    complete,
    [
      '- name: Require the execution when there were changes',
      roleLine('gh-infra-plan'),
      '- name: Require nothing pending',
    ],
    'complete order',
  );
});

// K5: terraform.yml has no build job and no deploy jobs, so it has its own tests rather than a
// CD_WORKFLOWS row.
const TERRAFORM_INIT =
  /^ {8}run: terraform -chdir=terraform init -input=false -lockfile=readonly -backend-config="bucket=\$STATE_BUCKET"\r?$/m;
const STATE_BUCKET =
  /^ {6}STATE_BUCKET: portfolio-portfolio-tfstate-\$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}-us-east-1\r?$/m;
const IMPORT_ONLY = '--import-only cloudflare_web_analytics_site.portfolio';
/** A summary step's guard flag lines. */
const summaryFlags = (step) => step.match(/^ {10}(?:flags=|if ).*$/gm);
const SUMMARIZE =
  'node scripts/terraform-plan.mjs summarize "$RUNNER_TEMP/plan.json" "${flags[@]}"';

test('terraform runs on main pushes and dispatch, one run at a time, with read-only defaults', () => {
  const source = workflow('terraform');
  const triggers = source.match(/^on:\r?\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual(
    [...triggers.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]),
    ['push', 'workflow_dispatch'],
  );
  assert.match(triggers, /^ {4}branches: \[main\]\r?$/m);
  assert.ok(booleanInput(triggers, 'allow-destroy'));
  assert.match(source, /^permissions:\r?\n {2}contents: read\r?\n(?! )/m);
  assert.match(
    source,
    /^concurrency:\r?\n {2}group: terraform\r?\n {2}cancel-in-progress: false\r?$/m,
  );
  assert.deepEqual(jobIds(source), ['plan', 'apply']);
  // Plans and plan JSON stay on the runner; logs are public.
  assert.doesNotMatch(source, /TF_LOG|upload-artifact|pull_request|inherit|continue-on-error/);
  assert.doesNotMatch(source, /vars\./, 'identifiers are secrets, so logs mask them');
  assert.deepEqual([...new Set(source.match(/secrets\.\w+/g))].toSorted(), [
    'secrets.CLOUDFLARE_ACCOUNT_ID',
    'secrets.CLOUDFLARE_API_TOKEN',
    'secrets.PORTFOLIO_AWS_ACCOUNT',
  ]);
  assert.equal(
    source.match(/configure-aws-credentials@/g).length,
    source.match(/^ {10}mask-aws-account-id: true\r?$/gm).length,
  );
  const checkouts = source.match(/uses: actions\/checkout@[^\n]*\n(?: {8}with:\n(?: {10}.*\n)+)?/g);
  assert.equal(checkouts.length, 2);
  for (const checkout of checkouts) assert.match(checkout, /^ {10}persist-credentials: false$/m);

  for (const id of ['plan', 'apply']) {
    const job = jobBlock(source, id);
    const at = (what) => `${id}: ${what}`;
    assert.match(
      job,
      /^ {4}permissions:\r?\n {6}id-token: write\r?\n {6}contents: read\r?$/m,
      at('id-token'),
    );
    assert.match(job, STATE_BUCKET, at('state bucket'));
    assert.match(job, TERRAFORM_INIT, at('init'));
    assert.match(job, /^ {10}terraform_wrapper: false\r?$/m, at('no wrapper'));
    assert.match(job, /^ {10}node-version-file: \.nvmrc\r?$/m, at('node'));
    assert.doesNotMatch(job, /pnpm/, at('no pnpm install'));
    // Inputs, outputs and secrets reach commands only through env.
    for (const step of jobSteps(job)) {
      if (step.includes('run:')) {
        assert.doesNotMatch(step.slice(step.indexOf('run:')), /\$\{\{/, at(step.split('\n')[0]));
      }
      // The token reaches only the steps that call Cloudflare.
      if (step.includes('CLOUDFLARE_API_TOKEN')) {
        assert.match(step, /run: terraform -chdir=terraform (plan|apply) /, at('token step'));
      }
      if (/run: terraform -chdir=terraform (plan|apply) /.test(step)) {
        assert.match(
          step,
          /^ {10}CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}\r?$/m,
        );
      }
      if (/run: terraform -chdir=terraform plan /.test(step)) {
        assert.match(
          step,
          /^ {10}TF_VAR_cloudflare_account_id: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}\r?$/m,
        );
        // K6 Step 6: the site tag only formed the import ID, so it left with the import block.
        assert.doesNotMatch(step, /TF_VAR_analytics_site_tag/);
      }
    }
    const jobEnv = job.match(/^ {4}env:\r?\n((?: {6}.*\r?\n)+)/m)?.[1] ?? '';
    assert.doesNotMatch(jobEnv, /CLOUDFLARE|TF_VAR_/, at('no job-level token or identifiers'));
    assert.match(job, /^ {6}ALLOW_DESTROY: \$\{\{ inputs\.allow-destroy \}\}\r?$/m, at('input'));
  }
});

test('terraform plans read-only in cloudflare-plan and fails on a tripped guard', () => {
  const plan = jobBlock(workflow('terraform'), 'plan');
  assert.match(plan, /^ {4}environment: cloudflare-plan\r?$/m);
  assert.match(plan, roleLine('gh-tf-plan'));
  assert.match(plan, /^ {6}digest: \$\{\{ steps\.summary\.outputs\.digest \}\}\r?$/m);
  assert.match(plan, /^ {6}changes: \$\{\{ steps\.summary\.outputs\.changes \}\}\r?$/m);
  assert.match(
    plan,
    /run: terraform -chdir=terraform plan -lock=false -input=false -no-color -out=tfplan\r?$/m,
  );
  const summary = workflowStep(plan, 'Summarize and guard the plan');
  assert.ok(summary, 'summary step');
  assert.match(summary, /^ {8}id: summary\r?$/m);
  inOrder(
    summary,
    [
      'set -euo pipefail',
      'terraform -chdir=terraform show -json tfplan > "$RUNNER_TEMP/plan.json"\n',
      SUMMARIZE,
      'rm "$RUNNER_TEMP/plan.json"',
    ],
    'plan summary',
  );
  // The guard's exit status fails the step: no `if:`, no continue-on-error, no tee.
  assert.doesNotMatch(summary, /^ {8}if:|tee|cat /m);
  inOrder(
    plan,
    [
      '- id: version',
      'setup-terraform@',
      'setup-node@',
      'configure-aws-credentials@',
      '- name: Initialize',
      '- name: Plan',
      '- name: Summarize',
    ],
    'plan order',
  );
});

test('terraform applies only the reviewed plan, re-planned with the lock in cloudflare', () => {
  const apply = jobBlock(workflow('terraform'), 'apply');
  assert.match(apply, /^ {4}needs: plan\r?$/m);
  assert.match(apply, /^ {4}if: needs\.plan\.outputs\.changes != '0'\r?$/m);
  assert.match(apply, /^ {4}environment: cloudflare\r?$/m);
  assert.match(apply, roleLine('gh-tf-apply'));
  assert.match(apply, /^ {6}PLANNED_DIGEST: \$\{\{ needs\.plan\.outputs\.digest \}\}\r?$/m);
  assert.match(apply, /^ {10}fetch-depth: 0\r?$/m);
  // TFCD-01: once after checkout, and again just before the state write.
  for (const name of [
    'Check that no newer commit supersedes this plan',
    'Check again that no newer commit supersedes this plan',
  ]) {
    assert.match(
      workflowStep(apply, name) ?? '',
      /run: node scripts\/cd-freshness\.mjs --refuse "\$GITHUB_SHA" terraform\r?$/m,
      name,
    );
  }
  assert.match(
    apply,
    /run: terraform -chdir=terraform plan -lock-timeout=60s -input=false -no-color -out=tfplan\r?$/m,
  );
  const summary = workflowStep(apply, 'Summarize, guard and compare the re-plan');
  assert.ok(summary, 're-plan summary step');
  assert.match(summary, /^ {8}id: summary\r?$/m);
  // The re-plan uses the plan job's flags.
  assert.deepEqual(
    summaryFlags(summary),
    summaryFlags(
      workflowStep(jobBlock(workflow('terraform'), 'plan'), 'Summarize and guard the plan'),
    ),
  );
  const require = workflowStep(apply, 'Require the reviewed plan');
  assert.match(require, /^ {10}DIGEST: \$\{\{ steps\.summary\.outputs\.digest \}\}\r?$/m);
  assert.match(require, /\[ -z "\$PLANNED_DIGEST" \] \|\| \[ "\$DIGEST" != "\$PLANNED_DIGEST" \]/);
  assert.match(require, /exit 1/);
  const applyStep = workflowStep(apply, 'Apply');
  assert.match(
    applyStep,
    /run: terraform -chdir=terraform apply -input=false -no-color tfplan\r?$/m,
  );
  assert.doesNotMatch(applyStep, /TF_VAR_|-auto-approve|-lock=false/);
  inOrder(
    apply,
    [
      'actions/checkout@',
      // TFCD-03: the checks run on the pinned Node.
      'setup-node@',
      '- name: Check that no newer commit supersedes this plan',
      'configure-aws-credentials@',
      '- name: Initialize',
      '- name: Re-plan with the lock',
      '- name: Summarize, guard and compare the re-plan',
      '- name: Require the reviewed plan',
      '- name: Check again that no newer commit supersedes this plan',
      '- name: Apply',
    ],
    'apply order',
  );
});

// K6 Step 6 removes the import block and the flag together: after the import, the import-only
// guard can't be satisfied.
test('the guard expects the import exactly while terraform/ has an import block', () => {
  const directory = new URL('../terraform/', import.meta.url);
  const hasImport = readdirSync(directory)
    .filter((name) => name.endsWith('.tf'))
    .some((name) => /^import\s*\{/m.test(readFileSync(new URL(name, directory), 'utf8')));
  const source = workflow('terraform');
  const count = source.split(IMPORT_ONLY).length - 1;
  assert.equal(count, hasImport ? 2 : 0, hasImport ? 'both summaries expect it' : 'none do');
  assert.equal(source.match(/--allow-destroy/g).length, 2);
  for (const line of source.match(/^ {10}if .*--allow-destroy.*$/gm)) {
    assert.match(
      line,
      /^ {10}if \[ "\$ALLOW_DESTROY" = true \]; then flags\+=\(--allow-destroy\); fi\r?$/,
    );
  }
});
