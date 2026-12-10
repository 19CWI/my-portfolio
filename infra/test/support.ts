import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PortfolioConfig } from '../lib/config';

export const config: PortfolioConfig = {
  account: '123456789012',
  region: 'us-east-1',
  messageExpiration: true,
  domain: null,
  csp: { mode: 'report-only', scriptOrigins: [], connectOrigins: [] },
  accessLogs: { retentionDays: 30 },
  contactOrigin: 'alias',
};

/** Fake build outputs so the stack can synthesize without running real builds. */
export function fakeBuilds() {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-infra-'));
  const siteDistPath = join(root, 'site');
  mkdirSync(join(siteDistPath, 'static'), { recursive: true });
  // One inline script, like the theme bootstrap, so the CSP carries a hash.
  writeFileSync(join(siteDistPath, 'index.html'), '<!doctype html><script>t()</script>');
  writeFileSync(join(siteDistPath, 'static', 'index-abc.js'), '');
  // Prerendered routes; static/ never counts, and directories without index.html are skipped.
  for (const route of ['about', 'experience', 'static/nested', 'empty']) {
    mkdirSync(join(siteDistPath, route), { recursive: true });
  }
  writeFileSync(join(siteDistPath, 'about', 'index.html'), '<!doctype html><script>t()</script>');
  writeFileSync(join(siteDistPath, 'experience', 'index.html'), '<!doctype html>');
  writeFileSync(join(siteDistPath, 'static', 'nested', 'index.html'), '');
  const contactCodePath = join(root, 'contact');
  mkdirSync(contactCodePath);
  writeFileSync(join(contactCodePath, 'main.js'), 'exports.handler = async () => ({});');
  return { siteDistPath, contactCodePath };
}
