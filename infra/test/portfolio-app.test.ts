import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { App } from 'aws-cdk-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, SYNTH_FIXTURE_CONTEXT, SYNTH_FIXTURE_HOSTED_ZONE_ID } from '../lib/config';
import { definePortfolioApp } from '../lib/portfolio-app';
import { fakeBuilds } from './support';

const cdkPortfolioContext = JSON.parse(readFileSync(resolve(__dirname, '../cdk.json'), 'utf8'))
  .context.portfolio;

function stubEnv(vars: {
  HOSTED_ZONE_ID?: string;
  CDK_DEFAULT_ACCOUNT?: string;
  PORTFOLIO_VALIDATION?: string;
  PORTFOLIO_BOOTSTRAP_QUALIFIER?: string;
}) {
  vi.stubEnv('HOSTED_ZONE_ID', vars.HOSTED_ZONE_ID ?? '');
  vi.stubEnv('CDK_DEFAULT_ACCOUNT', vars.CDK_DEFAULT_ACCOUNT ?? '');
  vi.stubEnv('PORTFOLIO_VALIDATION', vars.PORTFOLIO_VALIDATION ?? 'false');
  vi.stubEnv('PORTFOLIO_BOOTSTRAP_QUALIFIER', vars.PORTFOLIO_BOOTSTRAP_QUALIFIER ?? '');
}

function newApp(extra: Record<string, unknown> = {}) {
  return new App({ context: { portfolio: cdkPortfolioContext, ...extra } });
}

function synth(app: App) {
  const stack = definePortfolioApp(app, fakeBuilds());
  return app.synth().getStackByName(stack.stackName);
}

interface CfnResource {
  Type: string;
  Properties: Record<string, unknown>;
}

function recordSetZoneIds(template: { Resources: Record<string, CfnResource> }) {
  return Object.values(template.Resources)
    .filter((r) => r.Type === 'AWS::Route53::RecordSet')
    .map((r) => r.Properties.HostedZoneId);
}

describe('definePortfolioApp', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('synthesizes the production stack through the toolkit roles with the project tag', () => {
    stubEnv({ HOSTED_ZONE_ID: 'ZREALZONE0000000000', CDK_DEFAULT_ACCOUNT: '123456789012' });
    const artifact = synth(newApp());
    expect(artifact.assumeRoleArn).toBe(
      'arn:${AWS::Partition}:iam::123456789012:role/portfolio-portfolio-prepare-us-east-1',
    );
    expect(artifact.tags).toEqual({ project: 'portfolio' });
    expect(artifact.environment.name).toBe('aws://123456789012/us-east-1');
    expect(artifact.template.Metadata?.PortfolioSynthFixture).toBeUndefined();
  });

  it('reads enforce mode and the two Cloudflare allowlists from cdk.json', () => {
    // Part C of the CSP plan (C1) enforces the policy after gate G3.
    expect(loadConfig(newApp()).csp).toEqual({
      mode: 'enforce',
      scriptOrigins: ['https://static.cloudflareinsights.com'],
      connectOrigins: ['https://cloudflareinsights.com'],
    });
  });

  it('serves the contact origin from the live alias, with the function URL as fallback', () => {
    // H4: CloudFront calls the live alias URL; the function URL and its grants remain the rollback.
    // The cutover comes before backend CD (H2-01), which writes only once CloudFront calls the alias.
    expect(loadConfig(newApp()).contactOrigin).toBe('alias-with-fallback');
  });

  it('keeps access logs for 30 days from cdk.json', () => {
    expect(loadConfig(newApp()).accessLogs).toEqual({ retentionDays: 30 });
  });

  it('ignores a stale PORTFOLIO_ORIGIN_STAGE and always builds the signed origin', () => {
    stubEnv({ HOSTED_ZONE_ID: 'ZREALZONE0000000000', CDK_DEFAULT_ACCOUNT: '123456789012' });
    vi.stubEnv('PORTFOLIO_ORIGIN_STAGE', 'legacy');
    const app = newApp();
    const resources = Object.values<CfnResource>(synth(app).template.Resources);

    expect(resources.filter(({ Type }) => Type === 'AWS::WAFv2::WebACL')).toHaveLength(1);
    // cdk.json's contactOrigin is `alias-with-fallback`: the alias URL serves, the function URL stays.
    const urls = resources.filter(({ Type }) => Type === 'AWS::Lambda::Url');
    expect(urls).toHaveLength(2);
    for (const url of urls) expect(url.Properties?.AuthType).toBe('AWS_IAM');
    expect(resources.filter(({ Type }) => Type === 'AWS::ApiGatewayV2::Api')).toHaveLength(0);
    expect(resources.filter(({ Type }) => Type === 'AWS::CloudFront::Function')).toHaveLength(2);
    expect(loadConfig(app)).not.toHaveProperty('originStage');
  });

  it('still requires a hosted zone ID without the check-only context', () => {
    stubEnv({ HOSTED_ZONE_ID: '' });
    expect(() => definePortfolioApp(newApp(), fakeBuilds())).toThrow(/hostedZoneId is required/);
  });

  it('fills a missing hosted zone ID and marks the template in check-only synth', () => {
    stubEnv({ HOSTED_ZONE_ID: '' });
    const app = newApp({ [SYNTH_FIXTURE_CONTEXT]: 'true' });
    expect(loadConfig(app).domain?.hostedZoneId).toBe(SYNTH_FIXTURE_HOSTED_ZONE_ID);
    const artifact = synth(app);
    expect(artifact.template.Metadata.PortfolioSynthFixture).toBe(true);
    const zoneIds = recordSetZoneIds(artifact.template);
    expect(zoneIds.length).toBeGreaterThan(0);
    for (const id of zoneIds) expect(id).toBe('Z0123456789ABCDEFGHIJ');
  });

  it('pins the fixture account even when CDK_DEFAULT_ACCOUNT is set', () => {
    stubEnv({ CDK_DEFAULT_ACCOUNT: '123456789012' });
    const artifact = synth(newApp({ [SYNTH_FIXTURE_CONTEXT]: 'true' }));
    expect(artifact.environment.name).toBe('aws://000000000000/us-east-1');
  });

  it('keeps a configured hosted zone ID in check-only synth', () => {
    stubEnv({ HOSTED_ZONE_ID: 'ZREALZONE0000000000' });
    const artifact = synth(newApp({ [SYNTH_FIXTURE_CONTEXT]: 'true' }));
    const zoneIds = recordSetZoneIds(artifact.template);
    expect(zoneIds.length).toBeGreaterThan(0);
    for (const id of zoneIds) expect(id).toBe('ZREALZONE0000000000');
  });

  it('treats only true as the check-only switch', () => {
    stubEnv({ HOSTED_ZONE_ID: '' });
    for (const value of ['false', 'yes']) {
      expect(() =>
        definePortfolioApp(newApp({ [SYNTH_FIXTURE_CONTEXT]: value }), fakeBuilds()),
      ).toThrow(/hostedZoneId is required/);
    }
  });

  it('builds the isolated validation stack with the portval qualifier', () => {
    stubEnv({ PORTFOLIO_VALIDATION: 'true', CDK_DEFAULT_ACCOUNT: '123456789012' });
    const app = newApp();
    const stack = definePortfolioApp(app, fakeBuilds());
    expect(stack.node.id).toBe('PortfolioSecurityValidationStack');
    const artifact = app.synth().getStackByName('PortfolioSecurityValidationStack');
    expect(recordSetZoneIds(artifact.template)).toEqual([]);
    expect(artifact.assumeRoleArn).toMatch(/role\/portfolio-portval-prepare-us-east-1$/);
  });
});
