import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CDK_CLI_VERSION } from './prepare-release.mjs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

/** The `- package-ecosystem: "<name>"` entry of dependabot.yml, up to the next entry. */
function ecosystem(source, name) {
  const entries = source.split(/^(?= {2}- package-ecosystem: )/m).slice(1);
  const entry = entries.find((text) => text.startsWith(`  - package-ecosystem: "${name}"`));
  assert.ok(entry, 'missing package-ecosystem ' + name);
  return entry;
}

describe('dependency pins', () => {
  it('the reviewed CDK CLI version matches infra and the README', () => {
    assert.match(CDK_CLI_VERSION, /^\d+\.\d+\.\d+$/);
    const infra = JSON.parse(read('infra/package.json'));
    assert.equal(infra.devDependencies['aws-cdk'], CDK_CLI_VERSION);
    const readme = read('README.md');
    const cited = [...readme.matchAll(/aws-cdk(?:@|-)(\d+\.\d+\.\d+)(?:\.tgz)?/g)].map(
      (match) => match[1],
    );
    assert.ok(cited.length >= 2, 'README cites the CDK CLI version');
    for (const version of cited) assert.equal(version, CDK_CLI_VERSION);
  });

  it('Dependabot watches npm, actions and Terraform weekly with a cooldown', () => {
    // Prettier writes single quotes; compare with double quotes.
    const source = read('.github/dependabot.yml').replaceAll("'", '"');
    assert.match(source, /^version: 2\r?$/m);
    // pnpm's minimumReleaseAge (minutes); unset means pnpm 11's default of 1440, non-strict.
    const workspace = read('pnpm-workspace.yaml');
    const minutes = Number(workspace.match(/^minimumReleaseAge: (\d+)\r?$/m)?.[1] ?? 1440);
    const minimumDays = Math.ceil(minutes / 1440);

    const directories = { npm: '/', 'github-actions': '/', terraform: '/terraform' };
    for (const [name, directory] of Object.entries(directories)) {
      const entry = ecosystem(source, name);
      assert.ok(entry.includes(`\n    directory: "${directory}"\n`), name + ' directory');
      assert.match(entry, /^ {6}interval: "weekly"\r?$/m, name);
      const days = Number(entry.match(/^ {4}cooldown:\r?\n {6}default-days: (\d+)\r?$/m)?.[1]);
      assert.ok(days >= minimumDays && days <= 90, name + ' cooldown.default-days');
    }

    const npm = ecosystem(source, 'npm');
    assert.match(
      npm,
      /^ {6}npm-minor-patch:\r?\n {8}patterns:\r?\n {10}- "\*"\r?\n {8}update-types:\r?\n {10}- "minor"\r?\n {10}- "patch"\r?$/m,
    );
    // The TS 6/7 alias pair changes only by hand (README › Notes & decisions).
    for (const name of ['typescript', '@typescript/native']) {
      assert.match(
        npm,
        new RegExp(
          `^ {6}- dependency-name: "${name.replace('/', '\\/')}"\\r?\\n {8}update-types: \\["version-update:semver-major"\\]\\r?$`,
          'm',
        ),
        name,
      );
    }

    const actions = ecosystem(source, 'github-actions');
    assert.match(actions, /^ {6}github-actions:\r?\n {8}patterns:\r?\n {10}- "\*"\r?$/m);
    // Decision 3: Dependabot's docs list Terraform support up to 1.15.x; if its first run errors,
    // drop the terraform entry and bump the provider by hand.
    assert.deepEqual(
      [...source.matchAll(/^ {2}- package-ecosystem: "([\w-]+)"/gm)].map((match) => match[1]),
      ['npm', 'github-actions', 'terraform'],
    );
  });
});
