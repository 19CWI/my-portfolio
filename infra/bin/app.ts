#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { App, Tags } from 'aws-cdk-lib';
import { loadConfig } from '../lib/config';
import { GithubOidcStack } from '../lib/github-oidc-stack';
import { PortfolioStack } from '../lib/portfolio-stack';

const repoRoot = resolve(__dirname, '../..');

// Optional repo-root .env (see .env.example). Variables already set in the shell win.
const envFile = resolve(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const app = new App();
const config = loadConfig(app);
const env = { account: config.account, region: config.region };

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

new PortfolioStack(app, 'PortfolioStack', {
  env,
  description: 'Portfolio SPA (S3 + CloudFront OAC) and Lambda microservices',
  config,
  siteDistPath,
  contactCodePath,
});

if (config.githubRepo) {
  new GithubOidcStack(app, 'PortfolioGithubOidcStack', {
    env,
    description: 'GitHub Actions OIDC deploy role for the portfolio',
    githubRepo: config.githubRepo,
    existingProviderArn: config.existingGithubOidcProviderArn,
  });
}

Tags.of(app).add('project', 'portfolio');
