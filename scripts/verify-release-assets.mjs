import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { loadOperatorEnv, releaseTarget } from './prepare-release.mjs';
import { verifyRelease } from './release-assembly.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const assetKey = /^[a-f0-9]{64}\.(zip|json)$/;
const list = (value) => [value].flat();
const unreadableZip = () => {
  throw new Error('not a readable zip archive');
};

/** Every file asset destination in the verified assembly, keyed by object key. */
function releaseAssets(assembly, bucket) {
  const assets = new Map();
  for (const artifact of Object.values(json(join(assembly, 'manifest.json')).artifacts)) {
    if (artifact.type !== 'cdk:asset-manifest') continue;
    const { files = {} } = json(join(assembly, artifact.properties.file));
    for (const { source, destinations } of Object.values(files)) {
      for (const { bucketName, objectKey } of Object.values(destinations)) {
        if (bucketName !== bucket || !assetKey.test(objectKey ?? '')) {
          throw new Error('Unexpected release asset destination: ' + bucketName + '/' + objectKey);
        }
        assets.set(objectKey, { key: objectKey, ...source });
      }
    }
  }
  return assets;
}

/**
 * The bucket and key pairs CloudFormation will read from the asset bucket: Lambda code, Lambda
 * layer content, and BucketDeployment sources. Anything else that names an asset key, or a known
 * property that points at another bucket, is an error rather than something to skip.
 */
export function assetReferences(template, bucket) {
  const references = [];
  const recognized = new Map(); // holder object -> property names that are checked references
  const pair = (where, s3Bucket, s3Key, holder, keyName) => {
    if (s3Bucket !== bucket) throw new Error(where + ' reads from an unexpected bucket.');
    if (!assetKey.test(s3Key ?? '')) throw new Error(where + ' has an unrecognized asset key.');
    references.push({ where, key: s3Key });
    recognized.set(holder, new Set([...(recognized.get(holder) ?? []), String(keyName)]));
  };
  for (const [id, { Type, Properties = {} }] of Object.entries(template.Resources ?? {})) {
    if (Type === 'AWS::Lambda::Function' && Properties.Code?.S3Key !== undefined) {
      const { Code } = Properties;
      pair(id + '.Code', Code.S3Bucket, Code.S3Key, Code, 'S3Key');
    }
    if (Type === 'AWS::Lambda::LayerVersion') {
      const { Content = {} } = Properties;
      pair(id + '.Content', Content.S3Bucket, Content.S3Key, Content, 'S3Key');
    }
    if (Type === 'Custom::CDKBucketDeployment') {
      const { SourceBucketNames: buckets = [], SourceObjectKeys: keys = [] } = Properties;
      if (buckets.length !== keys.length || !keys.length) {
        throw new Error(id + ' has unpaired source buckets and object keys.');
      }
      keys.forEach((objectKey, index) =>
        pair(id + '.Source[' + index + ']', buckets[index], objectKey, keys, index),
      );
    }
  }
  const stray = [];
  (function walk(holder) {
    for (const [name, value] of Object.entries(holder)) {
      if (value && typeof value === 'object') walk(value);
      else if (
        typeof value === 'string' &&
        assetKey.test(value) &&
        !recognized.get(holder)?.has(name)
      ) {
        stray.push(value);
      }
    }
  })(template);
  if (stray.length) throw new Error('Unrecognized asset references: ' + stray.join(', '));
  return references;
}

export function checkFreeze(policy, bucket) {
  const objects = 'arn:aws:s3:::' + bucket + '/*';
  const frozen = list(policy?.Statement).some(
    (statement) =>
      statement?.Effect === 'Deny' &&
      (statement.Principal === '*' || isDeepStrictEqual(statement.Principal, { AWS: '*' })) &&
      statement.Condition === undefined &&
      ['s3:PutObject*', 's3:DeleteObject*'].every(
        (action) =>
          list(statement.Action).includes(action) || list(statement.Action).includes('s3:*'),
      ) &&
      list(statement.Resource).includes(objects),
  );
  if (!frozen) {
    throw new Error(
      'The asset freeze is not in effect: no unconditional deny of object writes and deletes for all principals on ' +
        objects,
    );
  }
}

/** Reads a zip's file entries (stored or deflated) into a map of path to bytes. */
export function readZip(buffer) {
  const fail = unreadableZip;
  let end = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 65557); at--) {
    if (buffer.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) fail();
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const files = new Map();
  for (let index = 0; index < count; index++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) fail();
    const method = buffer.readUInt16LE(at + 10);
    const compressed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) fail();
    if (name.endsWith('/')) continue;
    if (buffer.readUInt32LE(local) !== 0x04034b50) fail();
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const body = buffer.subarray(start, start + compressed);
    const data = method === 0 ? body : method === 8 ? inflateRawSync(body) : fail();
    if (data.length !== size || files.has(name)) fail();
    files.set(name, data);
  }
  return files;
}

function directoryFiles(root) {
  const files = new Map();
  (function walk(path, prefix) {
    for (const name of readdirSync(path).toSorted()) {
      const child = join(path, name);
      if (lstatSync(child).isDirectory()) walk(child, prefix + name + '/');
      else files.set(prefix + name, readFileSync(child));
    }
  })(root, '');
  return files;
}

function sameFiles(actual, expected) {
  return (
    actual.size === expected.size &&
    [...expected].every(([name, data]) => actual.get(name)?.equals(data))
  );
}

/**
 * Verifies a prepared release after the asset freeze: the freeze denies writes to the release
 * bucket, the change set deploys the reviewed template, every asset it reads is in the reviewed
 * manifest, and every manifest object in S3 matches the reviewed assembly. Throws on any failure.
 */
export function verifyFrozenRelease({ directory, target, aws }) {
  const { path: assembly } = verifyRelease(directory, target);
  const bucket = 'cdk-' + target.qualifier + '-assets-' + target.account + '-' + target.region;
  checkFreeze(aws.bucketPolicy(bucket), bucket);

  const manifest = json(join(assembly, 'manifest.json'));
  const stack = manifest.artifacts[target.stack];
  const reviewed = json(join(assembly, stack.properties.templateFile));
  if (!isDeepStrictEqual(aws.changeSetTemplate(), reviewed)) {
    throw new Error('The change-set template differs from the reviewed assembly template.');
  }
  const assets = releaseAssets(assembly, bucket);
  const references = assetReferences(reviewed, bucket);
  if (!references.length) throw new Error('The change-set template has no asset references.');
  for (const { where, key } of references) {
    if (!assets.has(key))
      throw new Error(where + ' reads ' + key + ', which is not in the release manifest.');
  }

  for (const asset of assets.values()) {
    const work = mkdtempSync(join(tmpdir(), 'portfolio-verify-'));
    try {
      const downloaded = join(work, 'object');
      try {
        aws.download(asset.key, downloaded, bucket);
      } catch (error) {
        throw new Error('Could not download ' + asset.key + ': ' + error.message, {
          cause: error,
        });
      }
      if (!existsSync(downloaded)) throw new Error('Could not download ' + asset.key + '.');
      const bytes = readFileSync(downloaded);
      const source = join(assembly, asset.path);
      let matches;
      if (asset.packaging === 'zip') {
        let entries;
        try {
          entries = readZip(bytes);
        } catch (error) {
          throw new Error('Could not unpack ' + asset.key + ': ' + error.message, {
            cause: error,
          });
        }
        matches = sameFiles(entries, directoryFiles(source));
      } else {
        matches = bytes.equals(readFileSync(source));
      }
      if (!matches) throw new Error('Mismatch: ' + asset.key + ' differs from ' + asset.path + '.');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  return { bucket, references: references.length, objects: assets.size };
}

function awsCli(target, changeSetArn) {
  const aws = (args) =>
    execFileSync('aws', [...args, '--region', target.region, '--output', 'json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  return {
    bucketPolicy: (bucket) =>
      JSON.parse(JSON.parse(aws(['s3api', 'get-bucket-policy', '--bucket', bucket])).Policy),
    changeSetTemplate: () => {
      const { TemplateBody } = JSON.parse(
        aws([
          'cloudformation',
          'get-template',
          '--stack-name',
          target.stack,
          '--change-set-name',
          changeSetArn,
          '--template-stage',
          'Original',
        ]),
      );
      return typeof TemplateBody === 'string' ? JSON.parse(TemplateBody) : TemplateBody;
    },
    download: (key, path, bucket) =>
      aws(['s3api', 'get-object', '--bucket', bucket, '--key', key, path]),
  };
}

function main(directory, commit, run, digest, changeSetArn) {
  loadOperatorEnv();
  const target = releaseTarget(process.env, { commit, run, digest });
  const arn = new RegExp(
    '^arn:aws:cloudformation:' +
      target.region +
      ':' +
      target.account +
      ':changeSet/[\\w-]+/[\\w-]+$',
  );
  if (
    !directory ||
    !/^[a-f0-9]{40}$/.test(commit ?? '') ||
    !/^\d+$/.test(run ?? '') ||
    !/^[a-f0-9]{64}$/.test(digest ?? '') ||
    !arn.test(changeSetArn ?? '')
  ) {
    throw new Error(
      'Usage: pnpm release:verify <release-directory> <commit> <run-id> <assembly-sha256> <change-set-arn>',
    );
  }
  const result = verifyFrozenRelease({ directory, target, aws: awsCli(target, changeSetArn) });
  console.log(
    'Verified ' +
      result.objects +
      ' frozen objects in ' +
      result.bucket +
      ' and ' +
      result.references +
      ' change-set asset references for ' +
      changeSetArn,
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(...process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
