// Uploads ./assets to s3://<site-bucket>/assets/ and invalidates /assets/* in CloudFront.
// Bucket + distribution IDs are read from the deployed PortfolioStack outputs.
// Usage: pnpm assets:sync [--dry-run]   (uses your current AWS profile/credentials)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Optional repo-root .env (see .env.example). Shell variables win.
const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const STACK = process.env.PORTFOLIO_STACK || 'PortfolioStack';
// The stack's region, resolved the same way as infra/lib/config.ts, so the AWS CLI's own
// default region (which may differ) doesn't matter.
const cdkJson = JSON.parse(readFileSync(new URL('../infra/cdk.json', import.meta.url), 'utf8'));
const REGION = cdkJson.context?.portfolio?.region || process.env.CDK_DEFAULT_REGION || 'us-east-1';
const dryRun = process.argv.includes('--dry-run');
const assetsDir = fileURLToPath(new URL('../assets', import.meta.url));

if (!existsSync(assetsDir)) {
  console.error(`No assets directory at ${assetsDir}`);
  process.exit(1);
}

// `show: true` streams the CLI's output (e.g. the files `s3 sync` uploads) instead of returning it.
const aws = (args, { show = false } = {}) =>
  execFileSync('aws', [...args, '--region', REGION], {
    encoding: 'utf8',
    stdio: ['ignore', show ? 'inherit' : 'pipe', 'inherit'],
  });

let outputs;
try {
  outputs = JSON.parse(
    aws([
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      STACK,
      '--query',
      'Stacks[0].Outputs',
      '--output',
      'json',
    ]),
  );
} catch {
  // The AWS CLI has already printed its error above.
  console.error(`Could not read stack ${STACK} in ${REGION}. Has \`pnpm deploy-aws\` succeeded?`);
  process.exit(1);
}
const out = (key) => {
  const value = outputs.find((o) => o.OutputKey === key)?.OutputValue;
  if (!value) throw new Error(`Stack output ${key} not found on ${STACK}`);
  return value;
};

const bucket = out('SiteBucketName');
const distributionId = out('DistributionId');

console.log(`Syncing ${assetsDir} -> s3://${bucket}/assets/`);
aws(
  [
    's3',
    'sync',
    assetsDir,
    `s3://${bucket}/assets/`,
    '--delete',
    '--exclude',
    'README.md',
    '--cache-control',
    'public,max-age=86400',
    ...(dryRun ? ['--dryrun'] : []),
  ],
  { show: true },
);

if (!dryRun) {
  console.log(`Invalidating /assets/* on ${distributionId}`);
  aws([
    'cloudfront',
    'create-invalidation',
    '--distribution-id',
    distributionId,
    '--paths',
    '/assets/*',
  ]);
}
console.log('Done.');
