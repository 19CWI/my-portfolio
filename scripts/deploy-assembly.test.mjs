import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRelease, SYNTH_FIXTURE_HOSTED_ZONE_ID, verifyRelease } from './release-assembly.mjs';
import {
  releaseParameters,
  inspectChangeSet,
  requirePrepareSession,
  stageAssembly,
} from './prepare-release.mjs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const identity = { repository: 'example/portfolio', commit: 'a'.repeat(40), run: '123' };
const target = { stack: 'PortfolioStack', account: '123456789012', region: 'us-east-1' };

function fixture(t, { assetPath = 'asset.123', stack = target.stack, executable = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-assembly-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const release = join(root, 'release');
  mkdirSync(source);
  const json = (name, value) => writeFileSync(join(source, name), JSON.stringify(value));
  json('manifest.json', {
    artifacts: {
      [stack]: {
        type: 'aws:cloudformation:stack',
        environment: 'aws://123456789012/us-east-1',
        dependencies: ['assets'],
        properties: { templateFile: 'stack.template.json' },
      },
      assets: { type: 'cdk:asset-manifest', properties: { file: 'stack.assets.json' } },
    },
  });
  json('stack.template.json', { Resources: {} });
  json('stack.assets.json', {
    files: {
      sample: {
        source: {
          path: assetPath,
          packaging: 'file',
          ...(executable ? { executable: ['sample'] } : {}),
        },
        destinations: {},
      },
    },
  });
  writeFileSync(join(source, 'asset.123'), 'release asset');
  return { source, release };
}

test('verifies run, commit, target and the whole assembly digest', (t) => {
  const { source, release } = fixture(t);
  const metadata = createRelease(source, release, identity);
  const expected = { ...identity, ...target, digest: metadata.digest };
  assert.equal(verifyRelease(release, expected).metadata.commit, identity.commit);
  assert.throws(() => verifyRelease(release, { ...expected, run: '999' }), /run/i);
  assert.throws(() => verifyRelease(release, { ...expected, account: '999999999999' }), /target/i);
  writeFileSync(join(release, 'assembly', 'asset.123'), 'changed');
  assert.throws(() => verifyRelease(release, expected), /digest/i);
});

test('refuses assemblies synthesized by the check-only fixture target', (t) => {
  for (const template of [
    { Metadata: { PortfolioSynthFixture: true }, Resources: {} },
    {
      Resources: {
        R: {
          Type: 'AWS::Route53::RecordSet',
          Properties: { HostedZoneId: SYNTH_FIXTURE_HOSTED_ZONE_ID },
        },
      },
    },
  ]) {
    const { source, release } = fixture(t);
    writeFileSync(join(source, 'stack.template.json'), JSON.stringify(template));
    const metadata = createRelease(source, release, identity);
    const expected = { ...identity, ...target, digest: metadata.digest };
    assert.throws(() => verifyRelease(release, expected), /check-only fixture/);
  }
});

test('release guards refuse exactly the check-only synth fixture values', () => {
  const config = read('infra/lib/config.ts');
  const constant = (name) =>
    config.match(new RegExp('export const ' + name + " = '([^']+)';"))?.[1];
  // infra/lib/config.ts is the source of truth for the fixture values.
  assert.equal(SYNTH_FIXTURE_HOSTED_ZONE_ID, constant('SYNTH_FIXTURE_HOSTED_ZONE_ID'));
  const account = constant('SYNTH_FIXTURE_ACCOUNT');
  assert.match(account, /^[0-9]{12}$/);
  assert.ok(read('scripts/prepare-release.mjs').includes("target.account === '" + account + "'"));
  assert.ok(
    read('.github/workflows/release-build.yml').includes('"$target_account" == ' + account + ' ]]'),
  );
});

test('CDK runs on a verified copy so the downloaded release stays verifiable', (t) => {
  const { source, release } = fixture(t);
  const metadata = createRelease(source, release, identity);
  const expected = { ...identity, ...target, digest: metadata.digest };
  const staged = stageAssembly(release, expected);
  assert.notEqual(staged.path, join(release, 'assembly'));
  // CDK zips directory assets into <assembly>/.cache while publishing.
  mkdirSync(join(staged.path, '.cache'));
  writeFileSync(join(staged.path, '.cache', 'asset.zip'), 'zipped');
  staged.cleanup();
  assert.equal(existsSync(staged.path), false);
  assert.equal(verifyRelease(release, expected).metadata.digest, metadata.digest);

  writeFileSync(join(release, 'assembly', 'asset.123'), 'tampered');
  assert.throws(() => stageAssembly(release, expected), /digest/i);
});

test('validates the role and asset destination in a real CDK manifest format', (t) => {
  const { source, release } = fixture(t);
  const qualifier = 'portfolio';
  const suffix = target.account + '-' + target.region;
  const iam = 'arn:${AWS::Partition}:iam::' + target.account + ':role/';
  const artifacts = {
    [target.stack]: {
      type: 'aws:cloudformation:stack',
      environment: 'aws://' + target.account + '/' + target.region,
      properties: {
        templateFile: 'stack.template.json',
        assumeRoleArn: iam + 'portfolio-' + qualifier + '-prepare-' + target.region,
        cloudFormationExecutionRoleArn: iam + 'cdk-' + qualifier + '-cfn-exec-role-' + suffix,
      },
    },
    assets: { type: 'cdk:asset-manifest', properties: { file: 'stack.assets.json' } },
  };
  writeFileSync(join(source, 'manifest.json'), JSON.stringify({ artifacts }));
  writeFileSync(
    join(source, 'stack.assets.json'),
    JSON.stringify({
      files: {
        sample: {
          source: { path: 'asset.123', packaging: 'file' },
          destinations: {
            intended: {
              bucketName: 'cdk-' + qualifier + '-assets-' + suffix,
              assumeRoleArn: iam + 'cdk-' + qualifier + '-file-publishing-role-' + suffix,
            },
          },
        },
      },
    }),
  );
  const { digest } = createRelease(source, release, identity);
  assert.equal(
    verifyRelease(release, { ...identity, ...target, qualifier, digest }).metadata.digest,
    digest,
  );
  assert.throws(
    () => verifyRelease(release, { ...identity, ...target, qualifier: 'other', digest }),
    /roles/i,
  );
});

test('rejects escaping sources and executable assets', (t) => {
  for (const options of [{ assetPath: '../outside' }, { executable: true }]) {
    const { source, release } = fixture(t, options);
    const { digest } = createRelease(source, release, identity);
    assert.throws(
      () => verifyRelease(release, { ...identity, ...target, digest }),
      /asset path|executable/i,
    );
  }
});

test('rejects symlinked asset trees and unexpected stacks', (t) => {
  const linked = fixture(t);
  symlinkSync(
    linked.release,
    join(linked.source, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(() => createRelease(linked.source, linked.release, identity), /symbolic link/i);
  const other = fixture(t, { stack: 'OtherStack' });
  const { digest } = createRelease(other.source, other.release, identity);
  assert.throws(() => verifyRelease(other.release, { ...identity, ...target, digest }), /target/i);
});

test('both private email parameters and both SES decisions are explicit', () => {
  const settings = {
    OWNER_EMAIL: 'owner@example.test',
    SENDER_EMAIL: 'sender@example.test',
    CREATE_OWNER_SES_IDENTITY: 'true',
    CREATE_SENDER_SES_IDENTITY: 'false',
  };
  assert.throws(() => releaseParameters({ ...settings, OWNER_EMAIL: '' }), /OWNER_EMAIL/);
  assert.throws(() => releaseParameters({ ...settings, SENDER_EMAIL: ' ' }), /SENDER_EMAIL/);
  assert.throws(
    () => releaseParameters({ ...settings, CREATE_OWNER_SES_IDENTITY: '' }),
    /CREATE_OWNER_SES_IDENTITY/,
  );
  const shared = { ...settings, SENDER_EMAIL: 'Owner@Example.test' };
  assert.throws(
    () => releaseParameters({ ...shared, CREATE_SENDER_SES_IDENTITY: 'true' }),
    /same address/,
  );
  assert.equal(releaseParameters(shared).CreateSenderSesIdentity, 'false');
  assert.deepEqual(releaseParameters(settings), {
    OwnerEmail: settings.OWNER_EMAIL,
    SenderEmail: settings.SENDER_EMAIL,
    CreateOwnerSesIdentity: 'true',
    CreateSenderSesIdentity: 'false',
  });
});

test('rejects an operator session outside the dedicated prepare role', () => {
  const scope = { ...target, qualifier: 'portfolio' };
  const prefix = 'arn:aws:sts::' + scope.account + ':assumed-role/';
  assert.doesNotThrow(() =>
    requirePrepareSession(
      { Account: scope.account, Arn: prefix + 'portfolio-portfolio-prepare-us-east-1/session' },
      scope,
    ),
  );
  for (const role of ['AdministratorAccess', 'portfolio-portfolio-execute-us-east-1']) {
    assert.throws(
      () =>
        requirePrepareSession({ Account: scope.account, Arn: prefix + role + '/session' }, scope),
      /dedicated portfolio prepare role/,
    );
  }
});

const describeIdentity = (Action, Replacement) => ({
  Changes: [
    {
      ResourceChange: {
        ResourceType: 'AWS::SES::EmailIdentity',
        LogicalResourceId: 'ManagedSender',
        Action,
        Replacement,
      },
    },
  ],
});

test('flags identity removal and possible replacement without exposing parameters', () => {
  assert.deepEqual(inspectChangeSet(describeIdentity('Remove')), ['ManagedSender']);
  assert.deepEqual(inspectChangeSet(describeIdentity('Modify', 'Conditional')), ['ManagedSender']);
  assert.deepEqual(inspectChangeSet(describeIdentity('Modify', 'False')), []);
});
