#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { App, DefaultStackSynthesizer, PermissionsBoundary, Tags } from 'aws-cdk-lib';
import { loadConfig } from '../lib/config';
import { PortfolioStack } from '../lib/portfolio-stack';

const repoRoot = resolve(__dirname, '../..');

// Optional repo-root .env (see .env.example). Variables already set in the shell win.
const envFile = resolve(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const app = new App();
const validation = process.env.PORTFOLIO_VALIDATION === 'true';
const config = { ...loadConfig(app), ...(validation ? { domain: null } : {}) };
const env = { account: config.account, region: config.region };
const qualifier =
  process.env.PORTFOLIO_BOOTSTRAP_QUALIFIER || (validation ? 'portval' : 'portfolio');
if (!/^[a-z0-9]{1,10}$/.test(qualifier) || (validation && qualifier === 'portfolio')) {
  throw new Error(
    'Use an alphanumeric CDK qualifier of up to 10 characters, distinct for validation.',
  );
}

const siteDistPath = resolve(repoRoot, 'frontend/dist');
const contactCodePath = resolve(repoRoot, 'backend/dist/apps/contact');

for (const [name, path] of [
  ['frontend', siteDistPath],
  ['backend (contact)', contactCodePath],
] as const) {
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${name} build at ${path}. Run \`pnpm build\` from the repo root first.`,
    );
  }
}

new PortfolioStack(app, validation ? 'PortfolioSecurityValidationStack' : 'PortfolioStack', {
  env,
  permissionsBoundary: PermissionsBoundary.fromName(
    'portfolio-' + qualifier + '-workload-boundary',
  ),
  synthesizer: new DefaultStackSynthesizer({
    qualifier,
    deployRoleArn:
      'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/portfolio-${Qualifier}-prepare-${AWS::Region}',
    useLookupRoleForStackOperations: false,
  }),
  description: 'Portfolio SPA (S3 + CloudFront OAC) and Lambda microservices',
  config,
  siteDistPath,
  contactCodePath,
});

Tags.of(app).add('project', 'portfolio');
