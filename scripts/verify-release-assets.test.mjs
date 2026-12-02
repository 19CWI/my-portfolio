import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { createRelease } from './release-assembly.mjs';
import { verifyFrozenRelease } from './verify-release-assets.mjs';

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

/** A minimal zip writer: the first entry is stored, the rest are deflated, like CDK's archives. */
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  Object.entries(files).forEach(([name, text], index) => {
    const data = Buffer.from(text);
    const method = index === 0 ? 0 : 8;
    const body = method ? deflateRawSync(data) : data;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  });
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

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
  const template = {
    Resources: resources ?? {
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
  const objects = new Map([
    [code, zip(codeFiles)],
    [layer, Buffer.from('layer bytes')],
    [site, zip(siteFiles)],
    [templateKey, readFileSync(join(source, 'stack.template.json'))],
  ]);
  const freeze = {
    Effect: 'Deny',
    Principal: '*',
    Action: ['s3:PutObject*', 's3:DeleteObject*', 's3:AbortMultipartUpload', 's3:RestoreObject'],
    Resource: 'arn:aws:s3:::' + bucket + '/*',
  };
  const aws = {
    bucketPolicy: () => ({ Statement: [freeze] }),
    changeSetTemplate: () => structuredClone(template),
    download: (objectKey, path) => {
      if (!objects.has(objectKey)) throw new Error('NoSuchKey');
      writeFileSync(path, objects.get(objectKey));
    },
  };
  return { directory, expected: { ...target, digest }, aws, objects, freeze, template };
}

const run = ({ directory, expected, aws }) =>
  verifyFrozenRelease({ directory, target: expected, aws });

test('accepts a frozen release whose change set and objects match the assembly', (t) => {
  const release = fixture(t);
  // Three template references (code, layer, site); the template object itself is a fourth asset.
  assert.deepEqual(run(release), { bucket, references: 3, objects: 4 });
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
  const changed = structuredClone(release.template);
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
  release.objects.delete(site);
  assert.throws(() => run(release), new RegExp(site));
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

  const extra = fixture(t);
  extra.objects.set(code, zip({ ...codeFiles, 'backdoor.js': 'steal()' }));
  assert.throws(() => run(extra), new RegExp('mismatch.*' + code, 'i'));

  const changed = fixture(t);
  changed.objects.set(site, zip({ 'index.html': '<h1>Defaced</h1>' }));
  assert.throws(() => run(changed), new RegExp('mismatch.*' + site, 'i'));
});

test('fails on an unreadable zip', (t) => {
  const release = fixture(t);
  release.objects.set(code, Buffer.from('not a zip'));
  assert.throws(() => run(release), new RegExp(code));
});
