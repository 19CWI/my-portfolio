import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PortfolioConfig } from '../lib/config';
import { GithubOidcStack } from '../lib/github-oidc-stack';
import { sesIdentityCovers } from '../lib/constructs/contact-service';
import { findPrerenderedRoutes, spaRewriteCode } from '../lib/constructs/static-site';
import { PortfolioStack } from '../lib/portfolio-stack';

const config: PortfolioConfig = {
  account: '123456789012',
  region: 'us-east-1',
  siteName: 'Portfolio',
  ownerEmail: 'owner@example.com',
  senderEmail: 'owner@example.com',
  existingSesIdentities: [],
  autoReplyEnabled: false,
  githubRepo: 'me/portfolio',
  apiThrottle: { rateLimit: 1, burstLimit: 5 },
  domain: null,
};

/** Fake build outputs so the stack can synthesize without running real builds. */
function fakeBuilds() {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-infra-'));
  const siteDistPath = join(root, 'site');
  mkdirSync(join(siteDistPath, 'static'), { recursive: true });
  writeFileSync(join(siteDistPath, 'index.html'), '<!doctype html>');
  writeFileSync(join(siteDistPath, 'static', 'index-abc.js'), '');
  // Prerendered routes; static/ never counts, and directories without index.html are skipped.
  for (const route of ['about', 'experience', 'static/nested', 'empty']) {
    mkdirSync(join(siteDistPath, route), { recursive: true });
  }
  writeFileSync(join(siteDistPath, 'about', 'index.html'), '<!doctype html>');
  writeFileSync(join(siteDistPath, 'experience', 'index.html'), '<!doctype html>');
  writeFileSync(join(siteDistPath, 'static', 'nested', 'index.html'), '');
  const contactCodePath = join(root, 'contact');
  mkdirSync(contactCodePath);
  writeFileSync(join(contactCodePath, 'main.js'), 'exports.handler = async () => ({});');
  return { siteDistPath, contactCodePath };
}

describe('PortfolioStack', () => {
  let template: Template;
  let builds: ReturnType<typeof fakeBuilds>;

  beforeAll(() => {
    const app = new App();
    builds = fakeBuilds();
    const stack = new PortfolioStack(app, 'TestStack', {
      env: { account: config.account, region: config.region },
      config,
      ...builds,
    });
    template = Template.fromStack(stack);
  });

  it('finds prerendered routes in the site build', () => {
    expect(findPrerenderedRoutes(builds.siteDistPath)).toEqual(['/about', '/experience']);
  });

  it('serves prerendered routes from the viewer-request function derived from the build', () => {
    const [fn] = Object.values(template.findResources('AWS::CloudFront::Function'));
    expect(fn.Properties.FunctionConfig.Runtime).toBe('cloudfront-js-2.0');
    const code: string = fn.Properties.FunctionCode;
    expect(code).toContain('"/about":1');
    expect(code).toContain('"/experience":1');
    expect(code).toContain('var HOME = "/about"');
    expect(code).not.toContain('static');
    expect(code.length).toBeLessThan(10_240); // CloudFront Functions size limit
  });

  it('keeps every bucket private, encrypted, versioned and SSL-only', () => {
    const buckets = template.findResources('AWS::S3::Bucket', {
      Properties: { VersioningConfiguration: { Status: 'Enabled' } },
    });
    // site + messages (BucketDeployment does not create buckets)
    expect(Object.keys(buckets)).toHaveLength(2);
    for (const bucket of Object.values(buckets)) {
      expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
      expect(bucket.Properties.BucketEncryption).toBeDefined();
      expect(bucket.DeletionPolicy).toBe('Retain');
    }
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });

  it('serves the site only through CloudFront with Origin Access Control', () => {
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Principal: { Service: 'cloudfront.amazonaws.com' },
            Action: 's3:GetObject',
          }),
        ]),
      },
    });
  });

  it('redirects HTTP to HTTPS and routes /api/* to API Gateway uncached', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: 'index.html',
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
          FunctionAssociations: Match.arrayWith([
            Match.objectLike({ EventType: 'viewer-request' }),
          ]),
        }),
        // arrayWith is order-sensitive: behaviors are emitted in declaration order.
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({ PathPattern: '/static/*' }),
          Match.objectLike({ PathPattern: '/assets/*' }),
          Match.objectLike({
            PathPattern: '/api/*',
            ViewerProtocolPolicy: 'https-only',
            CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad', // Managed-CachingDisabled
          }),
        ]),
      }),
    });
  });

  it('does not use distribution-wide error responses for SPA fallback', () => {
    const [dist] = Object.values(template.findResources('AWS::CloudFront::Distribution'));
    expect(dist.Properties.DistributionConfig.CustomErrorResponses).toBeUndefined();
  });

  it('runs the contact Lambda on Node 24 / arm64 with write-only archive access', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      Handler: 'main.handler',
      Environment: {
        Variables: Match.objectLike({
          OWNER_EMAIL: 'owner@example.com',
          AUTO_REPLY_ENABLED: 'false',
        }),
      },
    });

    // Only the contact function's own role policy (BucketDeployment has its own role).
    const policies = Object.values(template.findResources('AWS::IAM::Policy')).filter((p) =>
      JSON.stringify(p.Properties.Roles).includes('ContactFunctionServiceRole'),
    );
    expect(policies).toHaveLength(1);
    const actions = policies
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .flatMap((s: { Action: string | string[] }) => [s.Action].flat());
    expect(actions).toContain('ses:SendEmail');
    expect(actions.some((a: string) => a.startsWith('s3:Put'))).toBe(true);
    expect(actions.some((a: string) => a.startsWith('s3:Get') || a === 's3:*')).toBe(false);
  });

  it('throttles the API stage', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: { ThrottlingRateLimit: 1, ThrottlingBurstLimit: 5 },
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'POST /api/contact' });
  });

  it('verifies the owner email as an SES identity', () => {
    template.hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: 'owner@example.com',
    });
  });
});

/** SES identities the stack creates for the given config overrides. */
function sesIdentities(overrides: Partial<PortfolioConfig>): string[] {
  const stack = new PortfolioStack(new App(), 'SesStack', {
    env: { account: config.account, region: config.region },
    config: { ...config, ...overrides },
    ...fakeBuilds(),
  });
  const resources = Template.fromStack(stack).findResources('AWS::SES::EmailIdentity');
  return Object.values(resources).map((r) => r.Properties.EmailIdentity);
}

describe('SES identities', () => {
  const identities = sesIdentities;

  it('creates identities for both owner and sender when none exist yet', () => {
    expect(identities({ senderEmail: 'sender@example.com' }).toSorted()).toEqual([
      'sender@example.com',
      'owner@example.com',
    ]);
  });

  it('skips addresses covered by an existing address or domain identity', () => {
    expect(
      identities({ senderEmail: 'sender@example.com', existingSesIdentities: ['owner@example.com'] }),
    ).toEqual(['owner@example.com']);
    expect(
      identities({
        senderEmail: 'sender@example.com',
        existingSesIdentities: ['example.com', 'sender@example.com'],
      }),
    ).toEqual([]);
  });

  it('matches whole domains only', () => {
    expect(sesIdentityCovers(['example.com'], 'a@Example.com')).toBe(true);
    expect(sesIdentityCovers(['example.com'], 'a@mail.example.com')).toBe(false);
    expect(sesIdentityCovers(['ample.com'], 'a@example.com')).toBe(false);
  });
});

describe('spaRewriteCode', () => {
  type Result = { uri?: string; statusCode?: number; headers?: Record<string, { value: string }> };
  // Runs the generated function source as CloudFront would (no imports, plain `handler`).
  // oxlint-disable-next-line no-new-func
  const handler = new Function(
    `${spaRewriteCode(['/about', '/blog/post'], '/about')}; return handler;`,
  )() as (event: unknown) => Result;
  const rewrite = (uri: string) => handler({ request: { uri } });

  it.each([
    ['/about', '/about/index.html'],
    ['/about/', '/about/index.html'],
    ['/blog/post', '/blog/post/index.html'],
    ['/projects', '/index.html'],
    ['/does/not/exist/', '/index.html'],
    ['/aboutx', '/index.html'],
    ['/static/index-abc.js', '/static/index-abc.js'],
    ['/about/index.html', '/about/index.html'],
    ['/robots.txt', '/robots.txt'],
  ])('%s -> %s', (uri, expected) => {
    expect(rewrite(uri).uri).toBe(expected);
  });

  it('redirects / to the home page only when it is prerendered', () => {
    expect(rewrite('/')).toMatchObject({
      statusCode: 301,
      headers: { location: { value: '/about' } },
    });
    // oxlint-disable-next-line no-new-func
    const noHome = new Function(`${spaRewriteCode([], '/about')}; return handler;`)() as (
      event: unknown,
    ) => Result;
    expect(noHome({ request: { uri: '/' } }).uri).toBe('/index.html');
  });
});

describe('GithubOidcStack', () => {
  it('only trusts the configured repo on main', () => {
    const app = new App();
    const stack = new GithubOidcStack(app, 'Oidc', {
      env: { account: config.account, region: config.region },
      githubRepo: 'me/portfolio',
    });
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Condition: {
              StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
              StringLike: {
                'token.actions.githubusercontent.com:sub': 'repo:me/portfolio:ref:refs/heads/main',
              },
            },
          }),
        ],
      },
    });
  });
});
