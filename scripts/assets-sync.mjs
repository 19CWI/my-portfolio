// Publish the files listed in assets/publish.json to the deployed site's public media prefix.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function listMedia(assetsDir) {
  if (!lstatSync(assetsDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('The assets directory must be a real directory.');
  }
  const root = realpathSync(assetsDir);
  const manifestPath = join(root, 'publish.json');
  if (!lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Create assets/publish.json with a list of explicitly approved files.');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest?.files))
    throw new Error('assets/publish.json must contain a files array.');

  const seen = new Set();
  return manifest.files.map((name) => {
    const segments = typeof name === 'string' ? name.split('/') : [];
    const key = typeof name === 'string' ? name.toLowerCase() : '';
    if (
      segments.length === 0 ||
      segments.some(
        (segment) =>
          !segment ||
          segment.startsWith('.') ||
          /[<>:"\\|?*]/u.test(segment) ||
          Array.from(segment).some((character) => character.charCodeAt(0) < 32) ||
          /[. ]$/.test(segment),
      ) ||
      key === 'readme.md' ||
      key === 'publish.json' ||
      seen.has(key)
    ) {
      throw new Error('Invalid media path in assets/publish.json: ' + JSON.stringify(name));
    }
    seen.add(key);

    let source = root;
    let info;
    for (const [index, segment] of segments.entries()) {
      source = join(source, segment);
      info = lstatSync(source);
      if (info.isSymbolicLink())
        throw new Error('Symbolic links are forbidden in published assets: ' + name);
      if (index < segments.length - 1 && !info.isDirectory()) {
        throw new Error('Invalid media path: ' + name);
      }
    }
    if (!info.isFile()) throw new Error('Only regular files may be published: ' + name);
    return { name, source, info };
  });
}

export function publishAssets({
  assetsDir,
  aws,
  stack = 'PortfolioStack',
  prune = false,
  dryRun = false,
  log = console.log,
}) {
  const files = listMedia(assetsDir);
  if (!files.length) {
    if (prune) throw new Error('Cannot prune from an empty media manifest.');
    log('No approved media files to publish.');
    return;
  }

  const staging = mkdtempSync(join(tmpdir(), 'portfolio-media-'));
  try {
    for (const { name, source, info } of files) {
      const target = join(staging, name);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      utimesSync(target, info.atimeMs / 1000, info.mtimeMs / 1000);
    }

    const outputs = JSON.parse(
      aws([
        'cloudformation',
        'describe-stacks',
        '--stack-name',
        stack,
        '--query',
        'Stacks[0].Outputs',
        '--output',
        'json',
      ]),
    );
    const output = (key) => {
      const value = outputs?.find((item) => item.OutputKey === key)?.OutputValue;
      if (!value) throw new Error('Stack output ' + key + ' not found on ' + stack);
      return value;
    };
    const bucket = output('SiteBucketName');
    const distributionId = output('DistributionId');
    log('Publishing approved media to s3://' + bucket + '/assets/');
    aws(
      [
        's3',
        'sync',
        staging,
        's3://' + bucket + '/assets/',
        '--no-follow-symlinks',
        '--cache-control',
        'public,max-age=86400',
        ...(prune ? ['--delete'] : []),
        ...(dryRun ? ['--dryrun'] : []),
      ],
      { show: true },
    );
    if (!dryRun) {
      aws([
        'cloudfront',
        'create-invalidation',
        '--distribution-id',
        distributionId,
        '--paths',
        '/assets/*',
      ]);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const envFile = fileURLToPath(new URL('../.env', import.meta.url));
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== '--dry-run' && arg !== '--prune')) {
      throw new Error('Usage: pnpm assets:sync [--dry-run] [--prune]');
    }
    const cdkJson = JSON.parse(readFileSync(new URL('../infra/cdk.json', import.meta.url), 'utf8'));
    const region =
      cdkJson.context?.portfolio?.region || process.env.CDK_DEFAULT_REGION || 'us-east-1';
    publishAssets({
      assetsDir: fileURLToPath(new URL('../assets', import.meta.url)),
      stack: process.env.PORTFOLIO_STACK || 'PortfolioStack',
      dryRun: args.includes('--dry-run'),
      prune: args.includes('--prune'),
      aws: (command, { show = false } = {}) =>
        execFileSync('aws', [...command, '--region', region], {
          encoding: 'utf8',
          stdio: ['ignore', show ? 'inherit' : 'pipe', 'inherit'],
        }),
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
