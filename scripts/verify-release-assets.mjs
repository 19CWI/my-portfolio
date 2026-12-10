import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { changeSetArn, loadOperatorEnv, releaseTarget } from './prepare-release.mjs';
import { verifyRelease } from './release-assembly.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const assetKey = /^[a-f0-9]{64}\.(zip|json)$/;
const list = (value) => [value].flat();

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

const HIDDEN = '****';
const parameterValues = (parameters) =>
  new Map((parameters ?? []).map((p) => [p.ParameterKey, p.ParameterValue]));

/**
 * The property path of a direct use of the parameter: a value that is exactly `{ "Ref": name }`,
 * reached from Properties through plain keys and array indexes only. A path through any intrinsic
 * function (`Fn::If`, whose other branch may be the one evaluated; `Fn::Sub`, whose variable map
 * can supply the value; `Fn::Join` and the rest) doesn't count, so the resolved property always
 * equals the parameter's value.
 */
function directUse(value, name, path = 'Properties') {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = directUse(item, name, path + '[' + index + ']');
      if (found) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === 'Ref') return value.Ref === name ? path : undefined;
  for (const key of keys) {
    if (key.startsWith('Fn::') || key === 'Ref') continue;
    const found = directUse(value[key], name, path + '.' + key);
    if (found) return found;
  }
  return undefined;
}

/**
 * A resource that would show a change to the hidden parameter: it uses the parameter directly
 * (directUse), is created unconditionally, and already exists with nothing hiding its details:
 * either it has no row (then a changed value would have given it one), or it has a Modify row with
 * details (which list every changed property, so a changed value would appear as a
 * ParameterReference). An Add or Remove row, or a Modify row without details, shows nothing.
 * The deployed template must have the same resource, type and direct use at the same path.
 * Returns `<logical ID>.<property path>`.
 */
function hiddenWitness({ template, deployedTemplate, rows, name }) {
  for (const [id, resource] of Object.entries(template.Resources ?? {})) {
    if (resource.Condition !== undefined) continue;
    const path = directUse(resource.Properties, name);
    if (!path) continue;
    // The deployed resource must already use the parameter the same way, or a rewired property
    // could change with no ParameterReference to show it.
    const deployed = deployedTemplate?.Resources?.[id];
    if (
      !deployed ||
      deployed.Type !== resource.Type ||
      deployed.Condition !== undefined ||
      directUse(deployed.Properties, name) !== path
    ) {
      continue;
    }
    const row = rows.get(id);
    const details = Array.isArray(row?.Details) ? row.Details : [];
    if (!row || (row.Action === 'Modify' && details.length > 0)) return id + '.' + path;
  }
  return undefined;
}

/**
 * Compares the change set's parameters with the live stack's, by name only. DescribeChangeSet
 * doesn't report UsePreviousValue, and NoEcho values read back as ****. Visible values (the SES
 * flags, BootstrapVersion's SSM name) are compared directly. A hidden value can't be compared, so it
 * counts as unchanged only with evidence: an existing, unconditional resource that uses it stays in
 * place, so a changed value would have modified that resource with a ParameterReference detail,
 * and none is present. (Both emails reach the function's environment and its SES conditions. An
 * explicit value equal to the live one produces no such detail.) Without such a resource the value
 * is `unverified`, which fails like a change. Every change must be named in `allowed`, or this
 * throws. Returns one `<key> <status>` line per parameter.
 */
export function checkParameters({ changeSet, live, template, deployedTemplate, allowed = [] }) {
  const proposed = parameterValues(changeSet.Parameters);
  const current = parameterValues(live);
  const declared = Object.keys(template.Parameters ?? {});
  const missing = declared.filter((key) => !proposed.has(key));
  const undeclared = [...proposed.keys()].filter((key) => !declared.includes(key));
  if (missing.length || undeclared.length) {
    throw new Error(
      'The change-set parameters do not match the reviewed template: ' +
        [...missing.map((k) => 'missing ' + k), ...undeclared.map((k) => 'undeclared ' + k)].join(
          ', ',
        ),
    );
  }
  const referenced = new Set(
    (changeSet.Changes ?? [])
      .flatMap(({ ResourceChange }) => ResourceChange?.Details ?? [])
      .filter((detail) => detail.ChangeSource === 'ParameterReference')
      .map((detail) => detail.CausingEntity),
  );
  const rows = new Map(
    (changeSet.Changes ?? [])
      .map(({ ResourceChange }) => ResourceChange)
      .filter(Boolean)
      .map((change) => [change.LogicalResourceId, change]),
  );
  const status = new Map();
  for (const key of declared) {
    const next = proposed.get(key);
    if (!current.has(key)) status.set(key, 'added');
    else if (referenced.has(key)) status.set(key, 'changed');
    else if (next === HIDDEN || current.get(key) === HIDDEN) {
      const witness = hiddenWitness({ template, deployedTemplate, rows, name: key });
      status.set(
        key,
        witness ? 'unchanged (hidden, shown by ' + witness + ')' : 'unverified (hidden)',
      );
    } else status.set(key, next === current.get(key) ? 'unchanged' : 'changed');
  }
  for (const key of current.keys()) if (!status.has(key)) status.set(key, 'removed');
  for (const key of referenced) if (!status.has(key)) status.set(key, 'changed');
  const unexpected = [...status]
    .filter(([key, state]) => !state.startsWith('unchanged') && !allowed.includes(key))
    .map(([key, state]) => key + ' ' + state);
  if (unexpected.length) {
    throw new Error(
      'Unexpected parameter changes: ' +
        unexpected.join(', ') +
        '. A parameter change goes only through a reviewed operator release that names it in PORTFOLIO_PARAMETER_CHANGES.',
    );
  }
  return [...status].map(([key, state]) => key + ' ' + state);
}

/**
 * The parameter names an operator release may change, from PORTFOLIO_PARAMETER_CHANGES
 * (comma-separated). GitHub Actions may never allow one.
 */
export function allowedParameterChanges(env) {
  const names = (env.PORTFOLIO_PARAMETER_CHANGES ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length && env.GITHUB_ACTIONS === 'true') {
    throw new Error('PORTFOLIO_PARAMETER_CHANGES is for operator releases only.');
  }
  return names;
}

/**
 * Verifies a prepared release after the asset freeze: the freeze denies writes to the release
 * bucket, the change set targets the release stack, deploys the reviewed template and keeps every
 * parameter not explicitly allowed to change, every asset it reads is in the reviewed manifest,
 * and every manifest object in S3 matches the reviewed assembly. Throws on any failure.
 */
export function verifyFrozenRelease({ directory, target, aws, allowed = [] }) {
  const { path: assembly } = verifyRelease(directory, target);
  const bucket = 'cdk-' + target.qualifier + '-assets-' + target.account + '-' + target.region;
  checkFreeze(aws.bucketPolicy(bucket), bucket);

  const manifest = json(join(assembly, 'manifest.json'));
  const stack = manifest.artifacts[target.stack];
  const reviewed = json(join(assembly, stack.properties.templateFile));
  if (!isDeepStrictEqual(aws.changeSetTemplate(), reviewed)) {
    throw new Error('The change-set template differs from the reviewed assembly template.');
  }
  const changeSet = aws.changeSet();
  if (changeSet.StackName !== target.stack) {
    throw new Error('The change set is not for ' + target.stack + '.');
  }
  const parameters = checkParameters({
    changeSet,
    live: aws.liveParameters(),
    deployedTemplate: aws.deployedTemplate(),
    template: reviewed,
    allowed,
  });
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
      // Every asset is a file in the fingerprinted release (verifyRelease rejects directory
      // assets), so the frozen object must be that file's exact bytes.
      if (sha256(readFileSync(downloaded)) !== sha256(readFileSync(join(assembly, asset.path)))) {
        throw new Error('Mismatch: ' + asset.key + ' differs from ' + asset.path + '.');
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  return { bucket, references: references.length, objects: assets.size, parameters };
}

function awsCli(target, changeSet) {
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
          changeSet,
          '--template-stage',
          'Original',
        ]),
      );
      return typeof TemplateBody === 'string' ? JSON.parse(TemplateBody) : TemplateBody;
    },
    deployedTemplate: () => {
      const { TemplateBody } = JSON.parse(
        aws([
          'cloudformation',
          'get-template',
          '--stack-name',
          target.stack,
          '--template-stage',
          'Original',
        ]),
      );
      return typeof TemplateBody === 'string' ? JSON.parse(TemplateBody) : TemplateBody;
    },
    changeSet: () =>
      JSON.parse(
        aws([
          'cloudformation',
          'describe-change-set',
          '--stack-name',
          target.stack,
          '--change-set-name',
          changeSet,
          '--query',
          '{StackName:StackName,Parameters:Parameters,Changes:Changes}',
        ]),
      ),
    liveParameters: () =>
      JSON.parse(
        aws([
          'cloudformation',
          'describe-stacks',
          '--stack-name',
          target.stack,
          '--query',
          'Stacks[0].Parameters',
        ]),
      ),
    download: (key, path, bucket) =>
      aws(['s3api', 'get-object', '--bucket', bucket, '--key', key, path]),
  };
}

/**
 * The change set to verify: a full ARN in the target's account and region, or the pipeline's
 * `<name>/<uuid>` reference, rebuilt into that ARN from the trusted target.
 */
export function resolveChangeSet(target, value) {
  if (!value?.startsWith('arn:')) return changeSetArn(target, value);
  const arn = new RegExp(
    '^arn:aws:cloudformation:' +
      target.region +
      ':' +
      target.account +
      ':changeSet/[A-Za-z][-A-Za-z0-9]{0,127}/[-a-f0-9]{36}$',
  );
  if (!arn.test(value)) {
    throw new Error('The change-set ARN is not for the release account and region.');
  }
  return value;
}

function main(directory, commit, run, digest, changeSet) {
  loadOperatorEnv();
  const target = releaseTarget(process.env, { commit, run, digest });
  if (
    !directory ||
    !/^[a-f0-9]{40}$/.test(commit ?? '') ||
    !/^\d+$/.test(run ?? '') ||
    !/^[a-f0-9]{64}$/.test(digest ?? '') ||
    !changeSet
  ) {
    throw new Error(
      'Usage: pnpm release:verify <release-directory> <commit> <run-id> <assembly-sha256> <change-set-arn | name/uuid>',
    );
  }
  const arn = resolveChangeSet(target, changeSet);
  const result = verifyFrozenRelease({
    directory,
    target,
    aws: awsCli(target, arn),
    allowed: allowedParameterChanges(process.env),
  });
  for (const line of result.parameters) console.log('Parameter ' + line);
  console.log(
    'Verified ' +
      result.objects +
      ' frozen objects in ' +
      result.bucket +
      ' and ' +
      result.references +
      ' change-set asset references for ' +
      arn,
  );
  // The execute step runs exactly this rebuilt ARN. A step output stays inside the job; a job
  // output would carry the masked account, and GitHub drops those.
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'change-set-arn=' + arn + '\n');
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(...process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
