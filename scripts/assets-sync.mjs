// Uploads ./assets to s3://<site-bucket>/assets/ and invalidates /assets/* in CloudFront.
// Bucket + distribution IDs are read from the deployed PortfolioStack outputs.
// Usage: pnpm assets:sync [--dry-run]   (uses your current AWS profile/credentials)
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Optional repo-root .env (see .env.example). Shell variables win.
const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const STACK = process.env.PORTFOLIO_STACK || 'PortfolioStack';
const dryRun = process.argv.includes('--dry-run');
const assetsDir = fileURLToPath(new URL('../assets', import.meta.url));

if (!existsSync(assetsDir)) {
  console.error(`No assets directory at ${assetsDir}`);
  process.exit(1);
}

const aws = (args) =>
  execFileSync('aws', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const outputs = JSON.parse(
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
const out = (key) => {
  const value = outputs.find((o) => o.OutputKey === key)?.OutputValue;
  if (!value) throw new Error(`Stack output ${key} not found on ${STACK}`);
  return value;
};

const bucket = out('SiteBucketName');
const distributionId = out('DistributionId');

console.log(`Syncing ${assetsDir} -> s3://${bucket}/assets/`);
aws([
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
]);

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
