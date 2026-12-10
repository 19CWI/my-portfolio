import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRelease } from './release-assembly.mjs';
import {
  allowedParameterChanges,
  checkParameters,
  resolveChangeSet,
  verifyFrozenRelease,
} from './verify-release-assets.mjs';

const identity = { repository: 'example/portfolio', commit: 'a'.repeat(40), run: '123' };
const target = {
  ...identity,
  stack: 'PortfolioStack',
  account: '123456789012',
  region: 'us-east-1',
  qualifier: 'portfolio',
};
const suffix = target.account + '-' + target.region;
const bucket = 'cdk-portfolio-assets-' + suffix;
const iam = 'arn:${AWS::Partition}:iam::' + target.account + ':role/';
const key = (c, ext = 'zip') => c.repeat(64) + '.' + ext;
const code = key('a');
const layer = key('b');
const site = key('c');
const templateKey = key('d', 'json');

const codeFiles = { 'main.js': 'exports.handler = 1;', 'lib/util.js': 'module.exports = 2;' };
const siteFiles = { 'index.html': '<h1>Portfolio</h1>' };

function fixture(t, { resources } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-verify-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const write = (name, value) => {
    mkdirSync(join(source, name, '..'), { recursive: true });
    writeFileSync(join(source, name), value);
  };
  const defaults = {
    Fn: {
      Type: 'AWS::Lambda::Function',
      Properties: { Code: { S3Bucket: bucket, S3Key: code } },
    },
    Layer: {
      Type: 'AWS::Lambda::LayerVersion',
      Properties: { Content: { S3Bucket: bucket, S3Key: layer } },
    },
    Deploy: {
      Type: 'Custom::CDKBucketDeployment',
      Properties: { SourceBucketNames: [bucket], SourceObjectKeys: [site] },
    },
    // Bucket ARNs in IAM policies are permissions, not asset references.
    Policy: {
      Type: 'AWS::IAM::Policy',
      Properties: { Resource: 'arn:aws:s3:::' + bucket + '/*' },
    },
  };
  const template = {
    Parameters: {
      OwnerEmail: { Type: 'String', NoEcho: true },
      CreateOwnerSesIdentity: { Type: 'String', AllowedValues: ['true', 'false'] },
      BootstrapVersion: { Type: 'AWS::SSM::Parameter::Value<String>' },
    },
    Resources: {
      // An unconditional resource that uses the hidden email, so an email change would show.
      Alarm: { Type: 'AWS::SNS::Subscription', Properties: { Endpoint: { Ref: 'OwnerEmail' } } },
      ...(resources ?? defaults),
    },
  };
  const destination = (objectKey) => ({
    d: {
      bucketName: bucket,
      objectKey,
      assumeRoleArn: iam + 'cdk-portfolio-file-publishing-role-' + suffix,
    },
  });
  write(
    'manifest.json',
    JSON.stringify({
      artifacts: {
        [target.stack]: {
          type: 'aws:cloudformation:stack',
          environment: 'aws://' + suffix.replace('-', '/'),
          properties: {
            templateFile: 'stack.template.json',
            assumeRoleArn: iam + 'portfolio-portfolio-prepare-' + target.region,
            cloudFormationExecutionRoleArn: iam + 'cdk-portfolio-cfn-exec-role-' + suffix,
          },
        },
        assets: { type: 'cdk:asset-manifest', properties: { file: 'stack.assets.json' } },
      },
    }),
  );
  write('stack.template.json', JSON.stringify(template));
  write(
    'stack.assets.json',
    JSON.stringify({
      files: {
        code: { source: { path: 'asset.code', packaging: 'zip' }, destinations: destination(code) },
        layer: {
          source: { path: 'asset.layer.zip', packaging: 'file' },
          destinations: destination(layer),
        },
        site: { source: { path: 'asset.site', packaging: 'zip' }, destinations: destination(site) },
        template: {
          source: { path: 'stack.template.json', packaging: 'file' },
          destinations: destination(templateKey),
        },
      },
    }),
  );
  for (const [name, text] of Object.entries(codeFiles)) write('asset.code/' + name, text);
  for (const [name, text] of Object.entries(siteFiles)) write('asset.site/' + name, text);
  write('asset.layer.zip', 'layer bytes');

  const directory = join(root, 'release');
  const { digest } = createRelease(source, directory, identity);
  // The build packages directory assets and renames their keys; the bucket holds exactly the
  // release's files under the release's keys.
  const assembly = join(directory, 'assembly');
  const { files } = JSON.parse(readFileSync(join(assembly, 'stack.assets.json'), 'utf8'));
  const keys = Object.fromEntries(
    Object.entries(files).map(([id, asset]) => [id, asset.destinations.d.objectKey]),
  );
  const objects = new Map(
    Object.values(files).map(({ source: { path }, destinations }) => [
      destinations.d.objectKey,
      readFileSync(join(assembly, path)),
    ]),
  );
  const released = JSON.parse(readFileSync(join(assembly, 'stack.template.json'), 'utf8'));
  const freeze = {
    Effect: 'Deny',
    Principal: '*',
    Action: ['s3:PutObject*', 's3:DeleteObject*', 's3:AbortMultipartUpload', 's3:RestoreObject'],
    Resource: 'arn:aws:s3:::' + bucket + '/*',
  };
  const aws = {
    bucketPolicy: () => ({ Statement: [freeze] }),
    changeSetTemplate: () => structuredClone(released),
    deployedTemplate: () => structuredClone(released),
    changeSet: () => ({ StackName: target.stack, Parameters: parameters(), Changes: [] }),
    liveParameters: () => parameters(),
    download: (objectKey, path) => {
      if (!objects.has(objectKey)) throw new Error('NoSuchKey');
      writeFileSync(path, objects.get(objectKey));
    },
  };
  return { directory, expected: { ...target, digest }, aws, objects, freeze, keys, released };
}

/** The shape DescribeChangeSet and DescribeStacks return: NoEcho values read back as ****. */
function parameters(overrides = {}) {
  const values = {
    OwnerEmail: '****',
    CreateOwnerSesIdentity: 'false',
    BootstrapVersion: '/cdk-bootstrap/portfolio/version',
    ...overrides,
  };
  return Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue }));
}

const run = ({ directory, expected, aws, allowed }) =>
  verifyFrozenRelease({ directory, target: expected, aws, allowed });

test('accepts a frozen release whose change set and objects match the assembly', (t) => {
  const release = fixture(t);
  // Three template references (code, layer, site); the template object itself is a fourth asset.
  assert.deepEqual(run(release), {
    bucket,
    references: 3,
    objects: 4,
    parameters: [
      'OwnerEmail unchanged (hidden, shown by Alarm.Properties.Endpoint)',
      'CreateOwnerSesIdentity unchanged',
      'BootstrapVersion unchanged',
    ],
  });
});

test('rejects a matching template and frozen assets with one unexpected parameter change', (t) => {
  const release = fixture(t);
  const flagFlipped = {
    ...release.aws,
    changeSet: () => ({
      StackName: target.stack,
      Parameters: parameters({ CreateOwnerSesIdentity: 'true' }),
      Changes: [],
    }),
  };
  assert.throws(
    () => run({ ...release, aws: flagFlipped }),
    /Unexpected parameter changes: CreateOwnerSesIdentity changed/,
  );
  // A reviewed operator release that names the change passes and reports it.
  const result = run({ ...release, aws: flagFlipped, allowed: ['CreateOwnerSesIdentity'] });
  assert.ok(result.parameters.includes('CreateOwnerSesIdentity changed'));
});

test('detects a hidden email change from its parameter-driven resource change, without values', (t) => {
  const release = fixture(t);
  const emailChanged = {
    ...release.aws,
    changeSet: () => ({
      StackName: target.stack,
      Parameters: parameters(),
      Changes: [
        {
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            ResourceType: 'AWS::Lambda::Function',
            LogicalResourceId: 'Fn',
            Details: [
              {
                Target: { Attribute: 'Properties', Name: 'Environment' },
                Evaluation: 'Static',
                ChangeSource: 'ParameterReference',
                CausingEntity: 'OwnerEmail',
              },
            ],
          },
        },
      ],
    }),
  };
  assert.throws(
    () => run({ ...release, aws: emailChanged }),
    (error) => {
      assert.match(error.message, /Unexpected parameter changes: OwnerEmail changed/);
      assert.doesNotMatch(error.message, /@|\*\*\*\*/);
      return true;
    },
  );
});

test('rejects parameters that do not match the reviewed template, and a change set for another stack', (t) => {
  const release = fixture(t);
  const withParameters = (Parameters, StackName = target.stack) => ({
    ...release.aws,
    changeSet: () => ({ StackName, Parameters, Changes: [] }),
  });
  assert.throws(
    () => run({ ...release, aws: withParameters(parameters({ OwnerEmail: undefined })) }),
    /missing OwnerEmail/,
  );
  assert.throws(
    () => run({ ...release, aws: withParameters(parameters({ Extra: 'x' })) }),
    /undeclared Extra/,
  );
  assert.throws(
    () => run({ ...release, aws: withParameters(parameters(), 'OtherStack') }),
    /not for PortfolioStack/,
  );
  // A parameter the live stack lacks is an addition, which must be named like any other change.
  const newParameter = {
    ...release.aws,
    liveParameters: () => parameters({ OwnerEmail: undefined }),
  };
  assert.throws(() => run({ ...release, aws: newParameter }), /OwnerEmail added/);
});

test('allows parameter changes only from an operator session', () => {
  assert.deepEqual(
    allowedParameterChanges({ PORTFOLIO_PARAMETER_CHANGES: 'OwnerEmail, CreateOwnerSesIdentity' }),
    ['OwnerEmail', 'CreateOwnerSesIdentity'],
  );
  assert.deepEqual(allowedParameterChanges({ GITHUB_ACTIONS: 'true' }), []);
  assert.throws(
    () =>
      allowedParameterChanges({
        GITHUB_ACTIONS: 'true',
        PORTFOLIO_PARAMETER_CHANGES: 'OwnerEmail',
      }),
    /operator releases only/,
  );
});

test('rejects a freeze deny that does not cover every principal on the release bucket objects', (t) => {
  const release = fixture(t);
  const policy = (statement) => ({
    ...release.aws,
    bucketPolicy: () => ({ Statement: [statement] }),
  });
  const { freeze } = release;
  for (const statement of [
    { ...freeze, Resource: 'arn:aws:s3:::other-bucket/*' },
    { ...freeze, Principal: { AWS: 'arn:aws:iam::123456789012:root' } },
    { ...freeze, Condition: { Bool: { 'aws:SecureTransport': 'false' } } },
    { ...freeze, Action: ['s3:DeleteObject*'] },
    { ...freeze, Effect: 'Allow' },
  ]) {
    assert.throws(() => run({ ...release, aws: policy(statement) }), /freeze/i);
  }
});

test('rejects a change-set template that differs from the reviewed assembly', (t) => {
  const release = fixture(t);
  const changed = structuredClone(release.released);
  changed.Resources.Fn.Properties.Code.S3Key = key('e');
  const aws = { ...release.aws, changeSetTemplate: () => changed };
  assert.throws(() => run({ ...release, aws }), /change-set template/i);
});

test('rejects an asset reference that is not in the release manifest', (t) => {
  const release = fixture(t, {
    resources: {
      Fn: {
        Type: 'AWS::Lambda::Function',
        Properties: { Code: { S3Bucket: bucket, S3Key: key('f') } },
      },
    },
  });
  assert.throws(() => run(release), /not in the release manifest/i);
});

test('rejects a template without asset references', (t) => {
  assert.throws(() => run(fixture(t, { resources: {} })), /no asset references/i);
});

test('rejects asset-like references it does not recognize', (t) => {
  const elsewhere = fixture(t, {
    resources: {
      Fn: {
        Type: 'AWS::Lambda::Function',
        Properties: { Code: { S3Bucket: bucket, S3Key: code }, Environment: { KEY: layer } },
      },
    },
  });
  assert.throws(() => run(elsewhere), /unrecognized/i);
  const otherBucket = fixture(t, {
    resources: {
      Fn: {
        Type: 'AWS::Lambda::Function',
        Properties: { Code: { S3Bucket: 'someone-elses-bucket', S3Key: code } },
      },
    },
  });
  assert.throws(() => run(otherBucket), /bucket/i);
  const unpaired = fixture(t, {
    resources: {
      Deploy: {
        Type: 'Custom::CDKBucketDeployment',
        Properties: { SourceBucketNames: [bucket, bucket], SourceObjectKeys: [site] },
      },
    },
  });
  assert.throws(() => run(unpaired), /pair/i);
});

test('fails when an object cannot be downloaded', (t) => {
  const release = fixture(t);
  release.objects.delete(release.keys.site);
  assert.throws(() => run(release), new RegExp(release.keys.site));
});

test('never compares a stale file when a download silently writes nothing', (t) => {
  const release = fixture(t);
  const aws = {
    ...release.aws,
    download: (objectKey, path) => objectKey !== layer && release.aws.download(objectKey, path),
  };
  assert.throws(() => run({ ...release, aws }), new RegExp(layer));
});

test('fails when frozen bytes differ from the assembly', (t) => {
  const file = fixture(t);
  file.objects.set(layer, Buffer.from('tampered layer'));
  assert.throws(() => run(file), new RegExp('mismatch.*' + layer, 'i'));

  // Same entry names and contents, different Unix mode: Lambda could not read the file.
  const mode = fixture(t);
  const archive = Buffer.from(mode.objects.get(mode.keys.code));
  const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  archive.writeUInt32LE((0o100200 << 16) >>> 0, central + 38);
  mode.objects.set(mode.keys.code, archive);
  assert.throws(() => run(mode), new RegExp('mismatch.*' + mode.keys.code, 'i'));

  const truncated = fixture(t);
  const { site: siteKey } = truncated.keys;
  truncated.objects.set(siteKey, truncated.objects.get(siteKey).subarray(0, 40));
  assert.throws(() => run(truncated), new RegExp('mismatch.*' + siteKey, 'i'));
});

test('treats a hidden value as unverified when no existing resource would show its change', (t) => {
  const release = fixture(t);
  const withRows = (rows, live = parameters()) => ({
    ...release.aws,
    liveParameters: () => live,
    changeSet: () => ({
      StackName: target.stack,
      Parameters: parameters(),
      Changes: rows.map(([Action, LogicalResourceId]) => ({
        Type: 'Resource',
        ResourceChange: { Action, LogicalResourceId, ResourceType: 'AWS::SNS::Subscription' },
      })),
    }),
  });
  // The only consumer is being added: an Add row has no details, so a changed email can't show.
  assert.throws(
    () => run({ ...release, aws: withRows([['Add', 'Alarm']]) }),
    /OwnerEmail unverified \(hidden\)/,
  );
  // Removed alongside: still no witness.
  assert.throws(
    () =>
      run({
        ...release,
        aws: withRows([
          ['Remove', 'OldAlarm'],
          ['Add', 'Alarm'],
        ]),
      }),
    /OwnerEmail unverified/,
  );
  // A Modify row without details shows nothing either.
  assert.throws(
    () => run({ ...release, aws: withRows([['Modify', 'Alarm']]) }),
    /OwnerEmail unverified/,
  );
  // An operator release that names the parameter may proceed without a witness.
  const named = run({ ...release, aws: withRows([['Add', 'Alarm']]), allowed: ['OwnerEmail'] });
  assert.ok(named.parameters.includes('OwnerEmail unverified (hidden)'));
});

test('does not count a conditional resource as a witness for a hidden value', () => {
  const template = {
    Parameters: { OwnerEmail: { Type: 'String', NoEcho: true } },
    Resources: {
      Identity: {
        Type: 'AWS::SES::EmailIdentity',
        Condition: 'ManageOwnerIdentity',
        Properties: { EmailIdentity: { Ref: 'OwnerEmail' } },
      },
    },
  };
  const check = () =>
    checkParameters({
      changeSet: {
        Parameters: parameters({ CreateOwnerSesIdentity: undefined, BootstrapVersion: undefined }),
        Changes: [],
      },
      live: parameters({ CreateOwnerSesIdentity: undefined, BootstrapVersion: undefined }),
      template,
      deployedTemplate: template,
    });
  assert.throws(check, /OwnerEmail unverified/);
  delete template.Resources.Identity.Condition;
  assert.deepEqual(check(), [
    'OwnerEmail unchanged (hidden, shown by Identity.Properties.EmailIdentity)',
  ]);
});

test('rebuilds the pipeline change-set reference into the release account ARN', () => {
  const ref = 'portfolio-abc-1-deadbeef/0123abcd-0123-4567-89ab-0123456789ab';
  const arn = 'arn:aws:cloudformation:us-east-1:' + target.account + ':changeSet/' + ref;
  assert.equal(resolveChangeSet(target, ref), arn);
  assert.equal(resolveChangeSet(target, arn), arn);
  assert.throws(
    () => resolveChangeSet(target, arn.replace(target.account, '210987654321')),
    /release account/,
  );
  for (const bad of [undefined, '', 'name-only', 'a/b', ref + '/extra']) {
    assert.throws(() => resolveChangeSet(target, bad), /<name>\/<uuid>/);
  }
});

const unrelatedDetail = {
  Target: { Attribute: 'Properties', Name: 'FilterPolicy' },
  Evaluation: 'Static',
  ChangeSource: 'DirectModification',
};

const declareOwnerEmail = (Resources) => ({
  Parameters: { OwnerEmail: { Type: 'String', NoEcho: true } },
  Resources,
});

/** checkParameters for one hidden OwnerEmail against a template and change rows. */
function checkHidden(resources, rows = [], deployedResources = resources) {
  const only = { CreateOwnerSesIdentity: undefined, BootstrapVersion: undefined };
  return checkParameters({
    changeSet: { Parameters: parameters(only), Changes: rows },
    live: parameters(only),
    template: declareOwnerEmail(resources),
    deployedTemplate: declareOwnerEmail(deployedResources),
  });
}

const subscription = (Properties) => ({ Sub: { Type: 'AWS::SNS::Subscription', Properties } });

test('counts only a direct Ref at a plain property path as a witness', () => {
  assert.deepEqual(checkHidden(subscription({ Endpoint: { Ref: 'OwnerEmail' } })), [
    'OwnerEmail unchanged (hidden, shown by Sub.Properties.Endpoint)',
  ]);
  assert.deepEqual(
    checkHidden(
      subscription({ Policy: { Statement: [{ Condition: { To: { Ref: 'OwnerEmail' } } }] } }),
    ),
    ['OwnerEmail unchanged (hidden, shown by Sub.Properties.Policy.Statement[0].Condition.To)'],
  );
  for (const indirect of [
    // Only one Fn::If branch is evaluated, so a Ref in either branch may not apply.
    { Endpoint: { 'Fn::If': ['Manage', { Ref: 'OwnerEmail' }, 'none@example.invalid'] } },
    // A variable map can supply the placeholder without the parameter.
    { Endpoint: { 'Fn::Sub': ['${OwnerEmail}', { OwnerEmail: 'fixed@example.invalid' }] } },
    { Endpoint: { 'Fn::Sub': '${OwnerEmail}' } },
    { Endpoint: { 'Fn::Join': ['', [{ Ref: 'OwnerEmail' }]] } },
    // A Ref object with extra keys isn't a plain Ref.
    { Endpoint: { Ref: 'OwnerEmail', Other: 1 } },
  ]) {
    assert.throws(
      () => checkHidden(subscription(indirect)),
      /OwnerEmail unverified/,
      JSON.stringify(indirect),
    );
  }
});

const modify = (Details) => [
  { Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'Sub', Details } },
];

test('needs details on a Modify witness: missing details are not evidence', () => {
  const resources = {
    Sub: { Type: 'AWS::SNS::Subscription', Properties: { Endpoint: { Ref: 'OwnerEmail' } } },
  };
  for (const Details of [undefined, []]) {
    assert.throws(() => checkHidden(resources, modify(Details)), /OwnerEmail unverified/);
  }
  assert.deepEqual(checkHidden(resources, modify([unrelatedDetail])), [
    'OwnerEmail unchanged (hidden, shown by Sub.Properties.Endpoint)',
  ]);
});

test('reports the recorded changed-email probe as an OwnerEmail change, by name only', () => {
  const probe = JSON.parse(
    readFileSync(new URL('./fixtures/change-set-owner-email-probe.json', import.meta.url), 'utf8'),
  );
  const policy = 'ContactFunctionServiceRoleDefaultPolicyE28D1695';
  // The parameters and the witness resource as the synthesized stack template declares them.
  const template = {
    Parameters: Object.fromEntries(
      probe.Parameters.map(({ ParameterKey }) => [ParameterKey, { Type: 'String' }]),
    ),
    Resources: {
      [policy]: {
        Type: 'AWS::IAM::Policy',
        Properties: {
          PolicyDocument: {
            Statement: [
              {
                Condition: {
                  StringEquals: { 'ses:FromAddress': { Ref: 'SenderEmail' } },
                  'ForAllValues:StringEquals': { 'ses:Recipients': { Ref: 'OwnerEmail' } },
                },
              },
            ],
          },
        },
      },
    },
  };
  const check = (allowed) =>
    checkParameters({
      changeSet: probe,
      live: probe.Parameters,
      template,
      deployedTemplate: template,
      allowed,
    });
  assert.throws(
    () => check([]),
    (error) => {
      assert.match(error.message, /^Unexpected parameter changes: OwnerEmail changed\./);
      assert.doesNotMatch(error.message, /@|\*\*\*\*/);
      return true;
    },
  );
  assert.deepEqual(check(['OwnerEmail']), [
    'CreateOwnerSesIdentity unchanged',
    'CreateSenderSesIdentity unchanged',
    'BootstrapVersion unchanged',
    'SenderEmail unchanged (hidden, shown by ' +
      policy +
      '.Properties.PolicyDocument.Statement[0].Condition.StringEquals.ses:FromAddress)',
    'OwnerEmail changed',
  ]);
});

test('needs the same direct use in the deployed template', () => {
  const proposed = {
    Sub: { Type: 'AWS::SNS::Subscription', Properties: { Endpoint: { Ref: 'OwnerEmail' } } },
  };
  for (const deployed of [
    // The release rewires the property onto the parameter: before, it didn't depend on it.
    { Sub: { Type: 'AWS::SNS::Subscription', Properties: { Endpoint: 'fixed@example.invalid' } } },
    {
      Sub: {
        Type: 'AWS::SNS::Subscription',
        Properties: { Endpoint: { 'Fn::If': ['C', { Ref: 'OwnerEmail' }, 'x'] } },
      },
    },
    // The resource is new, conditional before, or of another type.
    {},
    {
      Sub: {
        Type: 'AWS::SNS::Subscription',
        Condition: 'C',
        Properties: { Endpoint: { Ref: 'OwnerEmail' } },
      },
    },
    { Sub: { Type: 'AWS::SNS::Topic', Properties: { Endpoint: { Ref: 'OwnerEmail' } } } },
  ]) {
    assert.throws(
      () => checkHidden(proposed, [], deployed),
      /OwnerEmail unverified/,
      JSON.stringify(deployed),
    );
  }
  assert.throws(
    () =>
      checkParameters({
        changeSet: {
          Parameters: [{ ParameterKey: 'OwnerEmail', ParameterValue: '****' }],
          Changes: [],
        },
        live: [{ ParameterKey: 'OwnerEmail', ParameterValue: '****' }],
        template: { Parameters: { OwnerEmail: {} }, Resources: proposed },
      }),
    /OwnerEmail unverified/,
  );
});
