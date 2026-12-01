import { createHash } from 'node:crypto';
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const awsArn = (value) => value?.replace(/^arn:\$\{AWS::Partition\}:/, 'arn:aws:');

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

function fingerprint(root) {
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
  const metadata = { repository, commit, run, digest: fingerprint(source) };
  mkdirSync(directory);
  cpSync(source, join(directory, 'assembly'), {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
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
      if (source.executable || !['file', 'zip'].includes(source.packaging)) {
        throw new Error('Executable or unknown file assets are not allowed.');
      }
      const input = lstatSync(checkedPath(path, source.path));
      if (source.packaging === 'file' ? !input.isFile() : !input.isDirectory()) {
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
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
