#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { App } from 'aws-cdk-lib';
import { definePortfolioApp } from '../lib/portfolio-app';

const repoRoot = resolve(__dirname, '../..');

// Optional repo-root .env (see .env.example). Variables already set in the shell win.
const envFile = resolve(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const app = new App();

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

definePortfolioApp(app, { siteDistPath, contactCodePath });
