import { createHash } from 'node:crypto';
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const awsArn = (value) => value?.replace(/^arn:\$\{AWS::Partition\}:/, 'arn:aws:');
// The check-only synth's hosted zone. A release must never carry it. Must equal
// SYNTH_FIXTURE_HOSTED_ZONE_ID in infra/lib/config.ts (pinned by deploy-assembly.test.mjs).
export const SYNTH_FIXTURE_HOSTED_ZONE_ID = 'Z0123456789ABCDEFGHIJ';

function checkedPath(root, name) {
  if (
    typeof name !== 'string' ||
    /[\\:]/.test(name) ||
    name.includes('\0') ||
    name.split('/').some((part) => part === '.' || part === '..' || !part)
  ) {
    throw new Error('Invalid assembly asset path: ' + name);
  }
  return join(root, name);
}

export function fingerprint(root) {
  if (!lstatSync(root).isDirectory()) throw new Error('Assembly must be a real directory.');
  const files = [];
  function walk(path, prefix) {
    for (const name of readdirSync(path).toSorted()) {
      const nameInAssembly = prefix + name;
      const child = checkedPath(root, nameInAssembly);
      const entry = lstatSync(child);
      if (entry.isSymbolicLink()) throw new Error('Symbolic link in assembly: ' + nameInAssembly);
      if (entry.isDirectory()) walk(child, nameInAssembly + '/');
      else if (entry.isFile()) files.push([nameInAssembly, sha256(readFileSync(child))]);
      else throw new Error('Unexpected assembly entry: ' + nameInAssembly);
    }
  }
  walk(root, '');
  return sha256(JSON.stringify(files));
}

const zipRecord = (size, signature) => {
  const record = Buffer.alloc(size);
  record.writeUInt32LE(signature, 0);
  return record;
};

/**
 * A deterministic zip of a directory's regular files: sorted UTF-8 names, deflated, a fixed
 * 1980-01-01 timestamp, and Unix mode 0644 so Lambda can read every file.
 */
export function zipDirectory(root) {
  const files = [];
  (function walk(path, prefix) {
    for (const name of readdirSync(path).toSorted()) {
      const child = join(path, name);
      const entry = lstatSync(child);
      if (entry.isDirectory()) walk(child, prefix + name + '/');
      else if (entry.isFile()) files.push([prefix + name, readFileSync(child)]);
      else throw new Error('Unexpected entry in directory asset: ' + prefix + name);
    }
  })(root, '');
  if (!files.length || files.length > 0xffff) throw new Error('Cannot package ' + root);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of files) {
    const body = deflateRawSync(data, { level: 9 });
    const nameBytes = Buffer.from(name, 'utf8');
    if (offset + data.length + body.length > 0xfffffffe)
      throw new Error('Directory asset too large to package: ' + root);
    // Shared fields from "version needed" onward, at their local-header offsets (+4 in central).
    const common = (record, at) => {
      record.writeUInt16LE(20, at); // version needed: deflate
      record.writeUInt16LE(0x0800, at + 2); // UTF-8 names
      record.writeUInt16LE(8, at + 4); // deflate
      record.writeUInt16LE(0, at + 6); // 00:00:00
      record.writeUInt16LE(0x21, at + 8); // 1980-01-01
      record.writeUInt32LE(crc32(data), at + 10);
      record.writeUInt32LE(body.length, at + 14);
      record.writeUInt32LE(data.length, at + 18);
      record.writeUInt16LE(nameBytes.length, at + 22);
    };
    const local = zipRecord(30, 0x04034b50);
    common(local, 4);
    const central = zipRecord(46, 0x02014b50);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, spec 2.0
    common(central, 6);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** Replaces every string value in a JSON value that is a key of `renames`. */
function renameStrings(value, renames) {
  if (typeof value === 'string') return renames.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => renameStrings(item, renames));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, renameStrings(item, renames)]),
    );
  }
  return value;
}

/**
 * Zips each directory asset in place, so the fingerprint covers the exact archive the publisher
 * uploads (as a `file` asset). Each archive's object key becomes its SHA-256, the stack template
 * is updated to read those keys, and the template's own key and URL follow its new contents.
 */
function packageAssets(assembly) {
  const manifestPath = join(assembly, 'manifest.json');
  const manifest = json(manifestPath);
  const stacks = Object.values(manifest.artifacts ?? {}).filter(
    (artifact) => artifact.type === 'aws:cloudformation:stack',
  );
  const renames = new Map();
  const manifests = [];
  for (const artifact of Object.values(manifest.artifacts ?? {})) {
    if (artifact.type !== 'cdk:asset-manifest') continue;
    const path = checkedPath(assembly, artifact.properties?.file);
    const assets = json(path);
    manifests.push({ path, assets });
    for (const { source, destinations = {} } of Object.values(assets.files ?? {})) {
      if (source.packaging !== 'zip') continue;
      const directory = checkedPath(assembly, source.path);
      if (!lstatSync(directory).isDirectory())
        throw new Error('Invalid assembly source: ' + source.path);
      const archive = zipDirectory(directory);
      const hash = sha256(archive);
      const name = 'asset.' + hash + '.zip';
      writeFileSync(join(assembly, name), archive, { flag: 'wx' });
      rmSync(directory, { recursive: true });
      Object.assign(source, { path: name, packaging: 'file' });
      for (const destination of Object.values(destinations)) {
        renames.set(destination.objectKey, hash + '.zip');
        destination.objectKey = hash + '.zip';
      }
    }
  }
  for (const stack of stacks) {
    const templatePath = checkedPath(assembly, stack.properties?.templateFile);
    const template = JSON.stringify(renameStrings(json(templatePath), renames), null, 1);
    writeFileSync(templatePath, template);
    const templateKey = sha256(template) + '.json';
    for (const { assets } of manifests) {
      for (const { source, destinations = {} } of Object.values(assets.files ?? {})) {
        if (source.path !== stack.properties.templateFile) continue;
        for (const destination of Object.values(destinations)) {
          destination.objectKey = templateKey;
          if (stack.properties.stackTemplateAssetObjectUrl) {
            stack.properties.stackTemplateAssetObjectUrl =
              's3://' + destination.bucketName + '/' + templateKey;
          }
        }
      }
    }
  }
  for (const { path, assets } of manifests) writeFileSync(path, JSON.stringify(assets, null, 2));
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

export function createRelease(source, directory, { repository, commit, run }) {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') ||
    !/^[a-f0-9]{40}$/.test(commit ?? '') ||
    !/^\d+$/.test(run ?? '')
  ) {
    throw new Error(
      'Release creation requires a repository, commit SHA, and numeric workflow run.',
    );
  }
  fingerprint(source); // rejects links and special files before anything is copied
  mkdirSync(directory);
  const assembly = join(directory, 'assembly');
  cpSync(source, assembly, { recursive: true, errorOnExist: true, force: false });
  packageAssets(assembly);
  const metadata = { repository, commit, run, digest: fingerprint(assembly) };
  writeFileSync(join(directory, 'release.json'), JSON.stringify(metadata, null, 2) + '\n');
  return metadata;
}

export function verifyRelease(directory, expected) {
  const metadataPath = join(directory, 'release.json');
  if (!lstatSync(directory).isDirectory() || !lstatSync(metadataPath).isFile()) {
    throw new Error('Release metadata must be a regular file in a real directory.');
  }
  const metadata = json(metadataPath);
  for (const key of ['repository', 'commit', 'run', 'digest']) {
    if (!expected[key] || metadata[key] !== expected[key])
      throw new Error('Release ' + key + ' does not match.');
  }
  const path = join(directory, 'assembly');
  if (fingerprint(path) !== expected.digest)
    throw new Error('Release assembly digest does not match.');
  const { artifacts, missing } = json(join(path, 'manifest.json'));
  const stacks = Object.entries(artifacts ?? {}).filter(
    ([, artifact]) => artifact.type === 'aws:cloudformation:stack',
  );
  const scope = 'aws://' + expected.account + '/' + expected.region;
  const stack = stacks[0]?.[1];
  if (
    missing?.length ||
    stacks.length !== 1 ||
    stacks[0][0] !== expected.stack ||
    stack.environment !== scope ||
    (stack.properties?.stackName && stack.properties.stackName !== expected.stack)
  ) {
    throw new Error('Release assembly target does not match.');
  }

  const templatePath = checkedPath(path, stack.properties.templateFile);
  const template = json(templatePath);
  if (template.Transform || /"Fn::Transform"\s*:/.test(JSON.stringify(template))) {
    throw new Error('Executable CloudFormation transforms are not allowed in release assemblies.');
  }
  if (
    template.Metadata?.PortfolioSynthFixture ||
    JSON.stringify(template).includes(SYNTH_FIXTURE_HOSTED_ZONE_ID)
  ) {
    throw new Error('Release assembly was synthesized by the check-only fixture target.');
  }
  if (expected.qualifier) {
    const iam = 'arn:aws:iam::' + expected.account + ':role/';
    const qualifier = expected.qualifier;
    if (
      awsArn(stack.properties.assumeRoleArn) !==
        iam + 'portfolio-' + qualifier + '-prepare-' + expected.region ||
      awsArn(stack.properties.cloudFormationExecutionRoleArn) !==
        iam + 'cdk-' + qualifier + '-cfn-exec-role-' + expected.account + '-' + expected.region
    ) {
      throw new Error('Unexpected release target roles.');
    }
  }
  for (const artifact of Object.values(artifacts)) {
    if (
      artifact.type === 'aws:cloudformation:stack' ||
      artifact.type === 'cdk:tree' ||
      artifact.type === 'cdk:feature-flag-report'
    )
      continue;
    if (artifact.type !== 'cdk:asset-manifest')
      throw new Error('Unexpected assembly artifact: ' + artifact.type);
    const assets = json(checkedPath(path, artifact.properties.file));
    if (Object.keys(assets.dockerImages ?? {}).length)
      throw new Error('Executable Docker assets are not allowed.');
    for (const { source, destinations } of Object.values(assets.files ?? {})) {
      if (source.packaging === 'zip') {
        throw new Error('Directory assets must be packaged when the release is built.');
      }
      if (source.executable || source.packaging !== 'file') {
        throw new Error('Executable or unknown file assets are not allowed.');
      }
      const input = lstatSync(checkedPath(path, source.path));
      if (!input.isFile()) {
        throw new Error('Invalid assembly source: ' + source.path);
      }
      if (expected.qualifier) {
        const suffix = expected.account + '-' + expected.region;
        const prefix = 'cdk-' + expected.qualifier;
        for (const destination of Object.values(destinations)) {
          if (
            destination.bucketName !== prefix + '-assets-' + suffix ||
            awsArn(destination.assumeRoleArn) !==
              'arn:aws:iam::' +
                expected.account +
                ':role/' +
                prefix +
                '-file-publishing-role-' +
                suffix
          ) {
            throw new Error('Unexpected release asset destination.');
          }
        }
      }
    }
  }
  return { metadata, path };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [action, source, directory] = process.argv.slice(2);
    if (action !== 'create' || !source || !directory) {
      throw new Error(
        'Usage: node scripts/release-assembly.mjs create <cdk.out> <release-directory>',
      );
    }
    const identity = {
      repository: process.env.GITHUB_REPOSITORY,
      commit: process.env.GITHUB_SHA,
      run: process.env.GITHUB_RUN_ID,
    };
    const values = createRelease(source, directory, identity);
    const validation = process.env.PORTFOLIO_VALIDATION === 'true';
    verifyRelease(directory, {
      ...identity,
      digest: values.digest,
      stack: validation ? 'PortfolioSecurityValidationStack' : 'PortfolioStack',
      qualifier:
        process.env.PORTFOLIO_BOOTSTRAP_QUALIFIER || (validation ? 'portval' : 'portfolio'),
      account: process.env.CDK_DEFAULT_ACCOUNT,
      region: process.env.CDK_DEFAULT_REGION || 'us-east-1',
    });
    const summary =
      'Run ' +
      values.run +
      ' · Commit ' +
      values.commit +
      '\n\nAssembly SHA-256: ' +
      values.digest +
      '\n';
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY)
      writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary, { flag: 'a' });
    if (process.env.GITHUB_OUTPUT) {
      writeFileSync(process.env.GITHUB_OUTPUT, 'assembly-sha256=' + values.digest + '\n', {
        flag: 'a',
      });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
