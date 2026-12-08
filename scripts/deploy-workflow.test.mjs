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

// F4: two direct-dispatch probes with one identical job. cd-frontend.yml is the name gh-frontend
// trusts (a placeholder until G3); oidc-probe.yml is a name it doesn't trust.
test('the OIDC probes read only the token claims and the caller identity of gh-frontend', () => {
  const jobs = [];
  for (const name of ['cd-frontend', 'oidc-probe']) {
    const source = workflow(name);
    const triggers = source.match(/^on:\r?\n([\s\S]*?)^permissions:/m)?.[1];
    assert.ok(triggers, name + ': on, then permissions');
    assert.deepEqual(
      [...triggers.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]),
      ['workflow_dispatch'],
      name,
    );
    assert.doesNotMatch(triggers, /inputs:/, name);
    assert.match(source, /^permissions:\r?\n {2}contents: read\r?\n(?! )/m, name);

    assert.deepEqual(jobIds(source), ['probe'], name);
    const job = jobBlock(source, 'probe');
    jobs.push(job);
    // No `if: github.ref == …`: the prod environment's branch policy must be what rejects another
    // branch (Step 5).
    assert.doesNotMatch(job, /^ {4}if:/m, name);
    assert.match(job, /^ {4}environment: prod\r?$/m, name);
    assert.match(
      job,
      /^ {4}permissions:\r?\n {6}id-token: write\r?\n {6}contents: read\r?\n(?! {6})/m,
    );
    // id-token appears once: at job level, never at workflow level.
    assert.equal(source.match(/id-token/g).length, 1, name);

    assert.deepEqual(
      (source.match(/uses: [\w./-]+@/g) ?? []).map((uses) => uses.slice(6, -1)),
      ['actions/github-script', 'aws-actions/configure-aws-credentials'],
      name,
    );
    assert.match(
      job,
      /^ {10}role-to-assume: arn:aws:iam::\$\{\{ secrets\.PORTFOLIO_AWS_ACCOUNT \}\}:role\/portfolio-portfolio-gh-frontend\r?$/m,
      name,
    );
    assert.match(job, /^ {10}aws-region: us-east-1\r?$/m, name);
    assert.match(job, /^ {10}mask-aws-account-id: true\r?$/m, name);
    // OIDC only: nothing that would let the action use other credentials or hide a denial.
    assert.doesNotMatch(
      source,
      /aws-access-key-id|aws-secret-access-key|aws-session-token|web-identity-token-file|role-chaining|force-skip-oidc|continue-on-error|vars\.|AWS_[A-Z_]+:/,
      name,
    );

    // The only command: the caller ARN, with any 12-digit number replaced even if unmasked.
    const runs = [...job.matchAll(/^ {8}run: (.*)$/gm)].map((match) => match[1].trim());
    assert.deepEqual(
      runs,
      ["aws sts get-caller-identity --query Arn --output text | sed -E 's/[0-9]{12}/<account>/'"],
      name,
    );
    // bash with pipefail, so a failed sts call can't hide behind sed.
    assert.match(job, /^ {8}shell: bash\r?$/m, name);

    // The script keeps only the token's payload segment, decodes it and prints six named claims; the
    // token itself is never held in a variable, printed, saved or exported.
    const script = job.match(/^ {10}script: \|\r?\n((?: {12}.*\r?\n|\r?\n)+)/m)?.[1];
    assert.ok(script, name + ': inline script');
    assert.equal(script.match(/getIDToken/g).length, 1, name);
    assert.match(
      script,
      /= \(await core\.getIDToken\('sts\.amazonaws\.com'\)\)\.split\('\.'\)\[1\];\r?\n.*Buffer\.from\(\w+, 'base64url'\)/,
      name,
    );
    assert.doesNotMatch(
      script,
      /setOutput|exportVariable|saveState|setSecret|console\.|process\.stdout|GITHUB_(OUTPUT|ENV|STATE|STEP_SUMMARY)|summary|token\s*=|JSON\.stringify\(claims\)/,
      name,
    );
    const printed = script.match(/\[((?:\s*'\w+',?)+)\s*\]/)?.[1].match(/\w+/g);
    assert.deepEqual(
      printed,
      ['sub', 'job_workflow_ref', 'workflow_ref', 'ref', 'event_name', 'environment'],
      name,
    );
  }
  assert.equal(jobs[0], jobs[1], 'both probes run the same job');
});
