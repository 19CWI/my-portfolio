import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Distribution } from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type PortfolioConfig } from '../lib/config';
import { findPrerenderedRoutes, spaRewriteCode } from '../lib/constructs/static-site';
import { ACCESS_LOG_FIELDS, SiteAccessLogs } from '../lib/constructs/access-logs';
import { contentSecurityPolicy } from '../lib/csp';
import { PortfolioStack } from '../lib/portfolio-stack';
import { config, fakeBuilds } from './support';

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

  it('leaves site uploads to the frontend pipeline', () => {
    template.resourceCountIs('Custom::CDKBucketDeployment', 0);
    template.resourceCountIs('AWS::Lambda::LayerVersion', 0);
    const functions = Object.keys(template.findResources('AWS::Lambda::Function'));
    expect(functions).toHaveLength(1);
    expect(functions[0]).toMatch(/^ContactFunction/);
    // The routes and the CSP still come from the build at synth.
    const [fn] = Object.values(template.findResources('AWS::CloudFront::Function'));
    expect(fn.Properties.FunctionCode).toBe(
      spaRewriteCode(findPrerenderedRoutes(builds.siteDistPath), '/about'),
    );
    expect(headersPolicy(template).CustomHeadersConfig.Items[0].Value).toBe(
      contentSecurityPolicy({
        scriptHashes: [T_HASH],
        scriptOrigins: [],
        connectOrigins: [],
        mode: 'report-only',
      }),
    );
  });

  it('keeps every bucket private, encrypted, versioned and SSL-only', () => {
    const all = template.findResources('AWS::S3::Bucket');
    // site + messages + access logs
    expect(Object.keys(all)).toHaveLength(3);
    const buckets = Object.entries(all)
      .filter(([id]) => id.startsWith('SiteSiteBucket') || id.startsWith('ContactMessagesBucket'))
      .map(([, bucket]) => bucket);
    expect(buckets).toHaveLength(2);
    for (const bucket of buckets) {
      expect(bucket.Properties.VersioningConfiguration).toEqual({ Status: 'Enabled' });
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
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 2);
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

  it('redirects HTTP to HTTPS and routes /api/* to the contact origin uncached', () => {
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

  it('keeps the contact function logical ID that deploy-state and the release guard name', () => {
    // scripts/deploy-state.mjs reads its LastUpdatedTimestamp by this ID, and the guard's
    // lambda-changed flag matches its `ContactFunction` prefix. Renaming it breaks both.
    const functions = template.findResources('AWS::Lambda::Function', {
      Properties: { Description: 'Contact form handler (NestJS); I4 case 2' },
    });
    expect(Object.keys(functions)).toEqual(['ContactFunction1CFEEAD3']);
  });

  it('runs the contact Lambda on Node 26 / arm64 with write-only archive access', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs26.x',
      Architectures: ['arm64'],
      Handler: 'main.handler',
      Environment: {
        Variables: Match.objectLike({
          OWNER_EMAIL: { Ref: 'OwnerEmail' },
          SENDER_EMAIL: { Ref: 'SenderEmail' },
          SES_CONFIGURATION_SET: { Ref: Match.stringLikeRegexp('^ContactMailConfigurationSet') },
          AUTO_REPLY_ENABLED: Match.absent(),
        }),
      },
    });

    // Only the contact function's own role policy.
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

  it('creates a TLS-required configuration set for contact mail', () => {
    template.resourceCountIs('AWS::SES::ConfigurationSet', 1);
    template.hasResourceProperties('AWS::SES::ConfigurationSet', {
      Name: 'TestStack-contact-mail',
      DeliveryOptions: { TlsPolicy: 'REQUIRE' },
    });
  });

  describe('contact signals', () => {
    it('counts caught owner-notification failures from the contact log', () => {
      const [contact] = Object.values(
        template.findResources('AWS::Lambda::Function', {
          Properties: { Handler: 'main.handler' },
        }),
      );
      template.resourceCountIs('AWS::Logs::MetricFilter', 1);
      template.hasResourceProperties('AWS::Logs::MetricFilter', {
        FilterName: 'TestStack-owner-notification-failures',
        FilterPattern: '"Owner notification failed"',
        LogGroupName: contact.Properties.LoggingConfig.LogGroup,
        MetricTransformations: [
          {
            MetricNamespace: 'Portfolio/TestStack',
            MetricName: 'OwnerNotificationFailures',
            MetricValue: '1',
          },
        ],
      });
    });

    it('publishes bounces and complaints from the contact configuration set to CloudWatch', () => {
      const [setId] = Object.keys(template.findResources('AWS::SES::ConfigurationSet'));
      const resourceType = 'AWS::SES::ConfigurationSetEventDestination';
      template.resourceCountIs(resourceType, 1);
      const [resource] = Object.values(template.findResources(resourceType));
      expect(resource.Properties).toEqual({
        ConfigurationSetName: { Ref: setId },
        EventDestination: {
          Name: 'TestStack-mail-metrics',
          Enabled: true,
          MatchingEventTypes: expect.arrayContaining(['bounce', 'complaint', 'send']),
          CloudWatchDestination: {
            DimensionConfigurations: [
              {
                DimensionName: 'ses:configuration-set',
                DimensionValueSource: 'messageTag',
                DefaultDimensionValue: 'TestStack-contact-mail',
              },
            ],
          },
        },
      });
      expect(resource.Properties.EventDestination.MatchingEventTypes).toHaveLength(3);
    });
  });

  it('requires every recipient to match the owner and requires the recipient key', () => {
    // SES authorizes SendEmail against the identity and the request's configuration set.
    const [setId] = Object.keys(template.findResources('AWS::SES::ConfigurationSet'));
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'ses:SendEmail',
            Resource: [
              `arn:aws:ses:${config.region}:${config.account}:identity/*`,
              {
                'Fn::Join': [
                  '',
                  [
                    `arn:aws:ses:${config.region}:${config.account}:configuration-set/`,
                    { Ref: setId },
                  ],
                ],
              },
            ],
            Condition: {
              StringEquals: { 'ses:FromAddress': { Ref: 'SenderEmail' } },
              'ForAllValues:StringEquals': { 'ses:Recipients': { Ref: 'OwnerEmail' } },
              Null: { 'ses:Recipients': 'false' },
            },
          }),
        ]),
      },
    });
  });

  it('defers management of the original SES identities to the operator parameters', () => {
    for (const role of ['Owner', 'Sender']) {
      template.hasParameter(role + 'Email', {
        Type: 'String',
        NoEcho: true,
        Default: Match.absent(),
      });
      const flag = 'Create' + role + 'SesIdentity';
      template.hasParameter(flag, { AllowedValues: ['true', 'false'], Default: Match.absent() });
      const [[id, resource]] = Object.entries(
        template.findResources('AWS::SES::EmailIdentity', {
          Properties: { EmailIdentity: { Ref: role + 'Email' } },
        }),
      );
      expect(id).toMatch(new RegExp('^Contact' + role + 'Identity'));
      expect(template.toJSON().Conditions[resource.Condition]).toEqual({
        'Fn::Equals': [{ Ref: flag }, 'true'],
      });
    }
  });

  it('expires messages, noncurrent versions, and empty delete markers under messages/ only', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: [
          Match.objectLike({
            Prefix: 'messages/',
            Status: 'Enabled',
            ExpirationInDays: 180,
            NoncurrentVersionExpiration: { NoncurrentDays: 7 },
          }),
          Match.objectLike({
            Prefix: 'messages/',
            Status: 'Enabled',
            ExpiredObjectDeleteMarker: true,
            ExpirationInDays: Match.absent(),
            ExpirationDate: Match.absent(),
          }),
        ],
      },
    });
  });

  it('attaches IP and aggregate API rate limits in that order', () => {
    const [[id, acl]] = Object.entries(template.findResources('AWS::WAFv2::WebACL'));
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: { WebACLId: { 'Fn::GetAtt': [id, 'Arn'] } },
    });
    expect(acl.Properties.Scope).toBe('CLOUDFRONT');
    const rules = acl.Properties.Rules.toSorted(
      (a: { Priority: number }, b: { Priority: number }) => a.Priority - b.Priority,
    );
    expect(rules).toHaveLength(2);
    expect(rules[0].Priority).toBeLessThan(rules[1].Priority);
    for (const [index, rule] of rules.entries()) {
      expect(rule.Action.Block.CustomResponse.ResponseCode).toBe(429);
      expect(rule.Statement.RateBasedStatement).toMatchObject({
        AggregateKeyType: index === 0 ? 'IP' : 'CONSTANT',
        EvaluationWindowSec: 60,
        Limit: index === 0 ? 10 : 60,
        ScopeDownStatement: {
          ByteMatchStatement: {
            FieldToMatch: { UriPath: {} },
            PositionalConstraint: 'STARTS_WITH',
            SearchString: '/api/',
          },
        },
      });
    }
  });

  it('only admits canonical POST /api/contact with a body hash at the viewer', () => {
    const [[distId, dist]] = Object.entries(
      template.findResources('AWS::CloudFront::Distribution'),
    );
    const behavior = dist.Properties.DistributionConfig.CacheBehaviors.find(
      (b: { PathPattern: string }) => b.PathPattern === '/api/*',
    );
    const fnId = behavior.FunctionAssociations[0].FunctionARN['Fn::GetAtt'][0];
    const code = template.findResources('AWS::CloudFront::Function')[fnId].Properties.FunctionCode;
    // oxlint-disable-next-line no-new-func
    const handler = new Function(code + '; return handler;')();
    const valid = {
      method: 'POST',
      uri: '/api/contact',
      headers: { 'x-amz-content-sha256': { value: 'a'.repeat(64) } },
    };
    expect(handler({ request: valid })).toBe(valid);
    for (const request of [
      { ...valid, method: 'GET' },
      { ...valid, uri: '/api/contact/' },
      { ...valid, uri: '/foo/../api/contact' },
      { ...valid, headers: {} },
    ]) {
      expect(handler({ request }).statusCode).toBeGreaterThanOrEqual(400);
    }
    const origin = dist.Properties.DistributionConfig.Origins.find(
      (o: { Id: string }) => o.Id === behavior.TargetOriginId,
    );
    expect(
      template.findResources('AWS::CloudFront::OriginAccessControl')[
        origin.OriginAccessControlId['Fn::GetAtt'][0]
      ].Properties.OriginAccessControlConfig,
    ).toMatchObject({
      OriginAccessControlOriginType: 'lambda',
      SigningBehavior: 'always',
      SigningProtocol: 'sigv4',
    });
    const originPolicy = template.findResources('AWS::CloudFront::OriginRequestPolicy')[
      behavior.OriginRequestPolicyId.Ref
    ];
    // CloudFront rejects x-amz-content-sha256 in an origin request policy. OAC takes the viewer's
    // header into account when it signs the Lambda URL request.
    expect(originPolicy.Properties.OriginRequestPolicyConfig.HeadersConfig.Headers).toEqual([
      'content-type',
    ]);
    template.hasResourceProperties('AWS::Lambda::Url', { AuthType: 'AWS_IAM' });
    const permissions = Object.values(template.findResources('AWS::Lambda::Permission')).map(
      (p) => p.Properties,
    );
    expect(permissions).toHaveLength(2);
    for (const p of permissions) {
      expect(p.Principal).toBe('cloudfront.amazonaws.com');
      expect(JSON.stringify(p.SourceArn)).toContain(distId);
    }
    expect(permissions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ Action: 'lambda:InvokeFunctionUrl' }),
        expect.objectContaining({ Action: 'lambda:InvokeFunction', InvokedViaFunctionUrl: true }),
      ]),
    );
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 0);
  });

  it('creates the live alias on one fixed version that stack updates never move', () => {
    // Backend CD (H2) publishes versions and moves `live`.
    const [fnId] = Object.keys(template.findResources('AWS::Lambda::Function'));
    const versions = template.findResources('AWS::Lambda::Version');
    expect(Object.keys(versions)).toHaveLength(1);
    const [[versionId, version]] = Object.entries(versions);
    expect(versionId).toMatch(/^ContactInitialVersion[0-9A-F]{8}$/);
    expect(version.Properties.FunctionName).toEqual({ Ref: fnId });
    const aliases = template.findResources('AWS::Lambda::Alias');
    expect(Object.keys(aliases)).toHaveLength(1);
    expect(Object.values(aliases)[0].Properties).toEqual({
      Name: 'live',
      FunctionName: { Ref: fnId },
      FunctionVersion: { 'Fn::GetAtt': [versionId, 'Version'] },
    });
    const outputs = template.findOutputs('ContactFunctionName');
    expect(outputs.ContactFunctionName.Value).toEqual({ Ref: fnId });
  });

  describe('contact origin stages (H1-01)', () => {
    const stages = ['function', 'alias-with-fallback', 'alias'] as const;
    type Resources = ReturnType<Template['findResources']>;
    interface StageShape {
      fnId: string;
      aliasId: string;
      distributionId: string;
      urls: Resources;
      functionUrl?: string;
      liveUrl?: string;
      originUrl?: string;
      permissions: Resources;
    }
    let shapes: Record<(typeof stages)[number], StageShape>;
    beforeAll(() => {
      shapes = Object.fromEntries(
        stages.map((stage) => {
          const t = Template.fromStack(
            new PortfolioStack(new App(), 'TestStack', {
              env: { account: config.account, region: config.region },
              config: { ...config, contactOrigin: stage },
              ...builds,
            }),
          );
          const [fnId] = Object.keys(t.findResources('AWS::Lambda::Function'));
          const [aliasId] = Object.keys(t.findResources('AWS::Lambda::Alias'));
          const urls = t.findResources('AWS::Lambda::Url');
          const urlFor = (qualified: boolean) =>
            Object.keys(urls).find(
              (id) => (urls[id].Properties.Qualifier === 'live') === qualified,
            );
          const [distribution] = Object.values(t.findResources('AWS::CloudFront::Distribution'));
          const lambdaOrigins = distribution.Properties.DistributionConfig.Origins.filter(
            (origin: { OriginAccessControlId?: unknown; DomainName: unknown }) =>
              JSON.stringify(origin.DomainName).includes('FunctionUrl'),
          );
          if (lambdaOrigins.length !== 1) throw new Error(`${stage}: one Lambda URL origin`);
          const originUrl = Object.keys(urls).find((id) =>
            JSON.stringify(lambdaOrigins[0].DomainName).includes(`"${id}"`),
          );
          const distributionId = Object.keys(t.findResources('AWS::CloudFront::Distribution'))[0];
          return [
            stage,
            {
              fnId,
              aliasId,
              distributionId,
              urls,
              functionUrl: urlFor(false),
              liveUrl: urlFor(true),
              originUrl,
              permissions: t.findResources('AWS::Lambda::Permission'),
            },
          ];
        }),
      ) as Record<(typeof stages)[number], StageShape>;
    });

    it('publishes the deployed stage as the ContactOrigin output', () => {
      for (const stage of stages) {
        const t = Template.fromStack(
          new PortfolioStack(new App(), 'TestStack', {
            env: { account: config.account, region: config.region },
            config: { ...config, contactOrigin: stage },
            ...builds,
          }),
        );
        expect(t.findOutputs('ContactOrigin').ContactOrigin.Value).toBe(stage);
      }
    });

    it('routes CloudFront to the URL each stage names', () => {
      expect(shapes.function.originUrl).toBe(shapes.function.functionUrl);
      expect(shapes['alias-with-fallback'].originUrl).toBe(shapes['alias-with-fallback'].liveUrl);
      expect(shapes.alias.originUrl).toBe(shapes.alias.liveUrl);
      expect(shapes.alias.functionUrl).toBeUndefined();
      for (const stage of stages) {
        const { urls, liveUrl } = shapes[stage];
        expect(urls[liveUrl!].Properties).toMatchObject({ AuthType: 'AWS_IAM', Qualifier: 'live' });
        expect(Object.keys(urls)).toHaveLength(stage === 'alias' ? 1 : 2);
      }
    });

    it('grants CloudFront on every URL that exists, by function or alias ARN', () => {
      for (const stage of stages) {
        const { fnId, aliasId, distributionId, permissions } = shapes[stage];
        const expected = [
          ['lambda:InvokeFunctionUrl', { Ref: aliasId }],
          ['lambda:InvokeFunction', { Ref: aliasId }],
          ...(stage === 'alias'
            ? []
            : [
                ['lambda:InvokeFunctionUrl', { 'Fn::GetAtt': [fnId, 'Arn'] }],
                ['lambda:InvokeFunction', { 'Fn::GetAtt': [fnId, 'Arn'] }],
              ]),
        ];
        const actual = Object.values(permissions).map((p) => [
          p.Properties.Action,
          p.Properties.FunctionName,
        ]);
        expect(actual).toHaveLength(expected.length);
        expect(actual).toEqual(expect.arrayContaining(expected));
        for (const p of Object.values(permissions)) {
          expect(p.Properties.Principal).toBe('cloudfront.amazonaws.com');
          expect(JSON.stringify(p.Properties.SourceArn)).toContain(`"Ref":"${distributionId}"`);
          // Only the InvokeFunction grant is limited to calls through a function URL.
          expect(p.Properties.InvokedViaFunctionUrl).toBe(
            p.Properties.Action === 'lambda:InvokeFunction' ? true : undefined,
          );
        }
      }
    });

    it('never changes a URL or grant while the origin moves', () => {
      // Each step changes the origin or removes the fallback, never both, and the URL and grants
      // the new origin needs already exist under the same logical IDs.
      const ids = (stage: (typeof stages)[number]) => ({
        urls: Object.keys(shapes[stage].urls).toSorted(),
        permissions: Object.keys(shapes[stage].permissions).toSorted(),
        all: { ...shapes[stage].urls, ...shapes[stage].permissions },
      });
      const [fn, fallback, alias] = stages.map(ids);
      expect(fallback.urls).toEqual(fn.urls);
      expect(fallback.permissions).toEqual(fn.permissions);
      expect(fallback.all).toEqual(fn.all);
      for (const id of [...alias.urls, ...alias.permissions]) {
        expect(alias.all[id]).toEqual(fn.all[id]);
      }
      expect(alias.permissions).toHaveLength(2);
    });
  });

  it('names CloudFront functions and the web ACL within the execution policy pattern', () => {
    // The bootstrap execution policy allows only function/<stack>-* and webacl/<stack>-*.
    const stackName = 'PortfolioSecurityValidationStack';
    const named = Template.fromStack(
      new PortfolioStack(new App(), stackName, {
        env: { account: config.account, region: config.region },
        config,
        ...builds,
      }),
    );
    const names = Object.values(named.findResources('AWS::CloudFront::Function')).map(
      (fn) => fn.Properties.Name,
    );
    expect(names.toSorted()).toEqual([stackName + '-contact-guard', stackName + '-spa-rewrite']);
    for (const name of names) expect(name.length).toBeLessThanOrEqual(64);
    named.hasResourceProperties('AWS::WAFv2::WebACL', { Name: stackName + '-contact' });
    named.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: { Name: stackName + '-site-headers' },
    });
    // Fixed names (no hash): renaming the delivery source forces a replacement that fails while
    // the old source still holds the distribution (one source per distribution).
    named.hasResourceProperties('AWS::Logs::DeliverySource', { Name: stackName + '-site-access' });
    named.hasResourceProperties('AWS::Logs::DeliveryDestination', {
      Name: stackName + '-site-access-s3',
    });
    expect((stackName + '-site-access-s3').length).toBeLessThanOrEqual(60);
    // The execution policy and workload boundary allow exactly configuration-set/<stack>-contact-mail.
    named.hasResourceProperties('AWS::SES::ConfigurationSet', {
      Name: stackName + '-contact-mail',
    });
    expect((stackName + '-contact-mail').length).toBeLessThanOrEqual(64);
    // Without a custom domain the stack writes no DNS records.
    expect(named.findResources('AWS::Route53::RecordSet')).toEqual({});
  });

  it('creates no domain identity without a custom domain', () => {
    const identities = template.findResources('AWS::SES::EmailIdentity');
    expect(Object.keys(identities).toSorted()).toEqual([
      expect.stringMatching(/^ContactOwnerIdentity/),
      expect.stringMatching(/^ContactSenderIdentity/),
    ]);
    expect(
      template.findResources('AWS::SES::EmailIdentity', {
        Properties: { EmailIdentity: 'example.com' },
      }),
    ).toEqual({});
  });

  it('only expires noncurrent message versions when message expiration is disabled', () => {
    const retained = Template.fromStack(
      new PortfolioStack(new App(), 'RetainedMessages', {
        env: { account: config.account, region: config.region },
        config: { ...config, messageExpiration: false },
        ...builds,
      }),
    );
    const buckets = retained.findResources('AWS::S3::Bucket', {
      Properties: {
        LifecycleConfiguration: {
          Rules: [
            Match.objectLike({
              NoncurrentVersionExpiration: { NoncurrentDays: 90 },
              ExpirationInDays: Match.absent(),
            }),
          ],
        },
      },
    });
    expect(Object.keys(buckets)).toHaveLength(1);
  });
});

const domainConfig: PortfolioConfig = {
  ...config,
  domain: {
    domainName: 'example.com',
    hostedZoneName: 'example.com',
    hostedZoneId: 'Z0123456789ABCDEFGHIJ',
    includeWww: true,
    dkimTokens: [
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2',
      'ccccccccccccccccccccccccccccccc3',
    ],
  },
};

const T_HASH = `'sha256-${createHash('sha256').update('t()', 'utf8').digest('base64')}'`;
const BEACON =
  '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}"></script>';
const CLOUDFLARE = {
  scriptOrigins: ['https://static.cloudflareinsights.com'],
  connectOrigins: ['https://cloudflareinsights.com'],
};
const MANAGED_SECURITY_HEADERS_POLICY = '67f7725c-6f97-4210-82d7-5512b31e9d03';

/** Fake builds whose pages also carry the Cloudflare beacon tag. */
function beaconBuilds() {
  const builds = fakeBuilds();
  writeFileSync(
    join(builds.siteDistPath, 'about', 'index.html'),
    `<!doctype html><script>t()</script>${BEACON}`,
  );
  return builds;
}

function synth(csp: PortfolioConfig['csp'], builds = fakeBuilds()) {
  return Template.fromStack(
    new PortfolioStack(new App(), 'TestStack', {
      env: { account: config.account, region: config.region },
      config: { ...config, csp },
      ...builds,
    }),
  );
}

function headersPolicy(template: Template) {
  const policies = Object.values(template.findResources('AWS::CloudFront::ResponseHeadersPolicy'));
  expect(policies).toHaveLength(1);
  return policies[0].Properties.ResponseHeadersPolicyConfig;
}

describe('site security headers', () => {
  it('sends the CSP in report-only mode with the managed security headers kept', () => {
    const policy = headersPolicy(synth(config.csp));
    expect(policy.Name).toBe('TestStack-site-headers');
    expect(policy.Comment).toBe('Site security headers; CSP report-only; I4 case 2');
    expect(policy.CustomHeadersConfig.Items).toEqual([
      {
        Header: 'Content-Security-Policy-Report-Only',
        Value: contentSecurityPolicy({
          scriptHashes: [T_HASH],
          scriptOrigins: [],
          connectOrigins: [],
          mode: 'report-only',
        }),
        Override: true,
      },
    ]);
    expect(policy.SecurityHeadersConfig).toEqual({
      ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
      StrictTransportSecurity: { AccessControlMaxAgeSec: 31536000, Override: true },
      ContentTypeOptions: { Override: true },
      FrameOptions: { FrameOption: 'DENY', Override: true },
      XSSProtection: { Protection: false, Override: true },
    });
  });

  it('enforces the CSP when configured', () => {
    const policy = headersPolicy(synth({ ...config.csp, mode: 'enforce' }));
    expect(policy.SecurityHeadersConfig.ContentSecurityPolicy).toEqual({
      ContentSecurityPolicy: contentSecurityPolicy({
        scriptHashes: [T_HASH],
        scriptOrigins: [],
        connectOrigins: [],
        mode: 'enforce',
      }),
      Override: true,
    });
    expect(policy.CustomHeadersConfig).toBeUndefined();
  });

  it('attaches the site headers policy to every behavior', () => {
    const template = synth(config.csp);
    const [policyId] = Object.keys(
      template.findResources('AWS::CloudFront::ResponseHeadersPolicy'),
    );
    const [distribution] = Object.values(template.findResources('AWS::CloudFront::Distribution'));
    const { DefaultCacheBehavior, CacheBehaviors } = distribution.Properties.DistributionConfig;
    const behaviors = [DefaultCacheBehavior, ...CacheBehaviors];
    expect(behaviors).toHaveLength(4);
    for (const behavior of behaviors) {
      expect(behavior.ResponseHeadersPolicyId).toEqual({ Ref: policyId });
    }
    expect(JSON.stringify(template.toJSON())).not.toContain(MANAGED_SECURITY_HEADERS_POLICY);
  });

  it('refuses external scripts that are not allowlisted', () => {
    expect(() => synth(config.csp, beaconBuilds())).toThrow(
      /https:\/\/static\.cloudflareinsights\.com.*scriptOrigins/,
    );
  });

  it('allows the analytics origins only when the build has the beacon', () => {
    const csp = { mode: 'enforce' as const, ...CLOUDFLARE };
    const withBeacon = headersPolicy(synth(csp, beaconBuilds())).SecurityHeadersConfig
      .ContentSecurityPolicy.ContentSecurityPolicy;
    expect(withBeacon).toContain(
      `script-src 'self' ${T_HASH} https://static.cloudflareinsights.com;`,
    );
    expect(withBeacon).toContain("connect-src 'self' https://cloudflareinsights.com;");
    const without = headersPolicy(synth(csp)).SecurityHeadersConfig.ContentSecurityPolicy
      .ContentSecurityPolicy;
    expect(without).not.toContain('cloudflareinsights');
  });
});

describe('site access logs', () => {
  let template: Template;
  const resources = (type: string) => Object.entries(template.findResources(type));
  const logBucket = () => {
    const found = resources('AWS::S3::Bucket').filter(([id]) => id.startsWith('SiteLogsBucket'));
    expect(found).toHaveLength(1);
    return found[0];
  };
  const one = (type: string) => {
    const found = resources(type);
    expect(found).toHaveLength(1);
    return found[0];
  };
  const EXCLUDED = [
    'c-ip',
    'x-forwarded-for',
    'c-port',
    'asn',
    'cs(Cookie)',
    'cs(User-Agent)',
    'cs(Referer)',
    'cs-uri-query',
    'cs(Host)',
    'viewer-request-log-data',
    'viewer-response-log-data',
  ];

  beforeAll(() => {
    template = Template.fromStack(
      new PortfolioStack(new App(), 'TestStack', {
        env: { account: config.account, region: config.region },
        config,
        ...fakeBuilds(),
      }),
    );
  });

  it('keeps access logs private, unversioned and expiring', () => {
    const [id, bucket] = logBucket();
    expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(bucket.Properties.BucketEncryption).toEqual({
      ServerSideEncryptionConfiguration: [
        { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
      ],
    });
    expect(bucket.Properties.OwnershipControls).toEqual({
      Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }],
    });
    expect(bucket.Properties.VersioningConfiguration).toBeUndefined();
    expect(bucket.Properties.LifecycleConfiguration.Rules).toEqual([
      expect.objectContaining({
        Status: 'Enabled',
        ExpirationInDays: 30,
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      }),
    ]);
    expect(bucket.DeletionPolicy).toBe('Retain');
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      Bucket: { Ref: id },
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

  it("lets only this distribution's log delivery write under AWSLogs/", () => {
    const [bucketId] = logBucket();
    const [sourceId] = one('AWS::Logs::DeliverySource');
    const bucketArn = { 'Fn::GetAtt': [bucketId, 'Arn'] };
    const source = {
      StringEquals: { 'aws:SourceAccount': config.account },
      ArnLike: { 'aws:SourceArn': { 'Fn::GetAtt': [sourceId, 'Arn'] } },
    };
    const [, policy] = resources('AWS::S3::BucketPolicy').find(
      ([, p]) => p.Properties.Bucket.Ref === bucketId,
    )!;
    const allows = policy.Properties.PolicyDocument.Statement.filter(
      (s: { Effect: string }) => s.Effect === 'Allow',
    );
    expect(allows).toEqual([
      {
        Effect: 'Allow',
        Principal: { Service: 'delivery.logs.amazonaws.com' },
        Action: 's3:PutObject',
        Resource: { 'Fn::Join': ['', [bucketArn, `/AWSLogs/${config.account}/*`]] },
        Condition: {
          StringEquals: {
            's3:x-amz-acl': 'bucket-owner-full-control',
            'aws:SourceAccount': config.account,
          },
          ArnLike: source.ArnLike,
        },
      },
      {
        Effect: 'Allow',
        Principal: { Service: 'delivery.logs.amazonaws.com' },
        Action: ['s3:GetBucketAcl', 's3:ListBucket'],
        Resource: bucketArn,
        Condition: source,
      },
    ]);
  });

  it('delivers standard logs v2 with the privacy-minimal field set', () => {
    const [bucketId] = logBucket();
    const [sourceId, source] = one('AWS::Logs::DeliverySource');
    const [destinationId, destination] = one('AWS::Logs::DeliveryDestination');
    const [, delivery] = one('AWS::Logs::Delivery');
    const [distributionId] = one('AWS::CloudFront::Distribution');
    expect(source.Properties).toEqual(
      expect.objectContaining({
        Name: 'TestStack-site-access',
        LogType: 'ACCESS_LOGS',
        ResourceArn: {
          'Fn::Join': [
            '',
            [`arn:aws:cloudfront::${config.account}:distribution/`, { Ref: distributionId }],
          ],
        },
      }),
    );
    expect(destination.Properties).toEqual(
      expect.objectContaining({
        Name: 'TestStack-site-access-s3',
        OutputFormat: 'json',
        DestinationResourceArn: { 'Fn::GetAtt': [bucketId, 'Arn'] },
      }),
    );
    expect(delivery.Properties).toEqual(
      expect.objectContaining({
        DeliverySourceName: 'TestStack-site-access',
        DeliveryDestinationArn: { 'Fn::GetAtt': [destinationId, 'Arn'] },
        RecordFields: [...ACCESS_LOG_FIELDS],
        S3SuffixPath: '{DistributionId}/{yyyy}/{MM}/{dd}/{HH}',
      }),
    );
    const [policyId] = resources('AWS::S3::BucketPolicy').find(
      ([, p]) => p.Properties.Bucket.Ref === bucketId,
    )!;
    expect(delivery.DependsOn).toEqual(expect.arrayContaining([sourceId, destinationId, policyId]));
    for (const field of EXCLUDED) expect(ACCESS_LOG_FIELDS).not.toContain(field);
    expect(JSON.stringify(template.toJSON())).not.toMatch(
      /"(c-ip|x-forwarded-for|c-port|asn|cs\(Cookie\)|cs\(User-Agent\)|cs\(Referer\)|cs-uri-query|cs\(Host\)|viewer-request-log-data|viewer-response-log-data)"/,
    );
  });

  it('refuses to configure CloudFront log delivery outside us-east-1', () => {
    // The stack's WAF already requires us-east-1, so exercise the construct on its own.
    const stack = new Stack(new App(), 'Elsewhere', {
      env: { account: config.account, region: 'eu-west-1' },
    });
    const distribution = new Distribution(stack, 'Distribution', {
      defaultBehavior: { origin: new HttpOrigin('example.com') },
    });
    expect(() => new SiteAccessLogs(stack, 'Logs', { distribution, retentionDays: 30 })).toThrow(
      /log delivery \(standard logging v2\) is configured in us-east-1/,
    );
  });

  it('never uses legacy standard logging', () => {
    const [, distribution] = one('AWS::CloudFront::Distribution');
    expect(distribution.Properties.DistributionConfig).not.toHaveProperty('Logging');
  });

  it('outputs the access log bucket name', () => {
    const [bucketId] = logBucket();
    template.hasOutput('AccessLogBucketName', { Value: { Ref: bucketId } });
  });
});

describe('PortfolioStack with a custom domain', () => {
  let template: Template;

  beforeAll(() => {
    const stack = new PortfolioStack(new App(), 'TestStack', {
      env: { account: config.account, region: config.region },
      config: domainConfig,
      ...fakeBuilds(),
    });
    template = Template.fromStack(stack);
  });

  it('keeps the certificate and alias records unchanged', () => {
    // Captured from the template before the mail domain existed: a Replacement here would
    // re-validate the CloudFront certificate or rewrite the site's alias records.
    const zoneId = 'Z0123456789ABCDEFGHIJ';
    expect(template.findResources('AWS::CertificateManager::Certificate')).toEqual({
      Certificate4E7ABB08: expect.objectContaining({
        Properties: {
          DomainName: 'example.com',
          DomainValidationOptions: [
            { DomainName: 'example.com', HostedZoneId: zoneId },
            { DomainName: 'www.example.com', HostedZoneId: zoneId },
          ],
          SubjectAlternativeNames: ['www.example.com'],
          Tags: [{ Key: 'Name', Value: 'TestStack/Certificate' }],
          ValidationMethod: 'DNS',
        },
      }),
    });
    const aliasTarget = {
      DNSName: { 'Fn::GetAtt': ['SiteDistribution390DED28', 'DomainName'] },
      HostedZoneId: {
        'Fn::FindInMap': [
          'AWSCloudFrontPartitionHostedZoneIdMap',
          { Ref: 'AWS::Partition' },
          'zoneId',
        ],
      },
    };
    const aliases = {
      AliasA040FEB8BA: ['example.com.', 'A'],
      AliasAAAA0089C2F1D: ['example.com.', 'AAAA'],
      AliasA189FE2762: ['www.example.com.', 'A'],
      AliasAAAA1509A1B0A: ['www.example.com.', 'AAAA'],
    };
    const records = template.findResources('AWS::Route53::RecordSet');
    for (const [id, [Name, Type]] of Object.entries(aliases)) {
      expect(records[id]?.Properties).toEqual({
        AliasTarget: aliasTarget,
        HostedZoneId: zoneId,
        Name,
        Type,
      });
    }
  });

  it('keeps the mail logical IDs the import change set depends on', () => {
    // The import change set (plan Part B) names these IDs; later releases must keep them.
    expect(Object.keys(template.findResources('AWS::SES::EmailIdentity')).toSorted()).toEqual([
      expect.stringMatching(/^ContactOwnerIdentity/),
      expect.stringMatching(/^ContactSenderIdentity/),
      'MailIdentity4EC7C521',
    ]);
    template.hasResource('AWS::SES::EmailIdentity', {
      Properties: Match.objectLike({ EmailIdentity: 'example.com' }),
      DeletionPolicy: 'Retain',
    });
    expect(
      Object.keys(
        template.findResources('AWS::SES::EmailIdentity', {
          Properties: { EmailIdentity: 'example.com' },
        }),
      ),
    ).toEqual(['MailIdentity4EC7C521']);
    const records = Object.keys(template.findResources('AWS::Route53::RecordSet'));
    expect(records.filter((id) => !id.startsWith('Alias')).toSorted()).toEqual([
      'MailApexSpfE1FFFF12',
      'MailDkimRecord1523D1070',
      'MailDkimRecord26232ECD4',
      'MailDkimRecord31D29CABA',
      'MailDmarc4B2A0B50',
      'MailMailFromMxE9ADAB79',
      'MailMailFromSpf7A8C1C2A',
    ]);
    expect(records).toHaveLength(4 + 7);
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1._domainkey.example.com.',
      Type: 'CNAME',
      TTL: '300',
    });
  });
});

/** An app whose portfolio context names a contact origin stage, which loadConfig requires. */
const configApp = (portfolio: Record<string, unknown> = {}) =>
  new App({ context: { portfolio: { contactOrigin: 'function', ...portfolio } } });

const retention = (retentionDays: unknown) =>
  loadConfig(configApp({ accessLogs: { retentionDays } }));

describe('loadConfig', () => {
  it('expires contact messages unless explicitly disabled', () => {
    const previous = process.env.PORTFOLIO_MESSAGE_EXPIRATION;
    try {
      delete process.env.PORTFOLIO_MESSAGE_EXPIRATION;
      expect(loadConfig(configApp()).messageExpiration).toBe(true);
      process.env.PORTFOLIO_MESSAGE_EXPIRATION = 'false';
      expect(loadConfig(configApp()).messageExpiration).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.PORTFOLIO_MESSAGE_EXPIRATION;
      else process.env.PORTFOLIO_MESSAGE_EXPIRATION = previous;
    }
  });

  it('targets the pinned region, not the CLI default region of the machine running synth', () => {
    // The CDK CLI sets CDK_DEFAULT_REGION from the host's AWS defaults (an AWS-hosted CI runner
    // reports its own region), so it must not decide where the stack deploys.
    const previous = process.env.CDK_DEFAULT_REGION;
    try {
      process.env.CDK_DEFAULT_REGION = 'us-west-2';
      const pinned = configApp({ region: 'us-east-1' });
      expect(loadConfig(pinned).region).toBe('us-east-1');
      expect(loadConfig(configApp()).region).toBe('us-east-1');
    } finally {
      if (previous === undefined) delete process.env.CDK_DEFAULT_REGION;
      else process.env.CDK_DEFAULT_REGION = previous;
    }
  });

  it('requires a named contact origin stage', () => {
    for (const stage of ['function', 'alias-with-fallback', 'alias']) {
      expect(loadConfig(configApp({ contactOrigin: stage })).contactOrigin).toBe(stage);
    }
    // No default: after the cutover, falling back to the function URL would recreate it and route
    // to it in one update, before its grants exist.
    for (const bad of [undefined, '', 'live', 'Function']) {
      expect(() => loadConfig(configApp({ contactOrigin: bad }))).toThrow(/contactOrigin/);
    }
  });

  it('reads the access log retention from context', () => {
    expect(loadConfig(configApp()).accessLogs).toEqual({ retentionDays: 30 });
    expect(retention(7).accessLogs).toEqual({ retentionDays: 7 });
    for (const bad of [0, 366, 1.5, '30']) {
      expect(() => retention(bad)).toThrow(/retentionDays/);
    }
  });

  it('reads the CSP mode and analytics allowlists from context', () => {
    expect(loadConfig(configApp()).csp).toEqual({
      mode: 'report-only',
      scriptOrigins: [],
      connectOrigins: [],
    });
    const csp = {
      mode: 'enforce',
      scriptOrigins: ['https://static.cloudflareinsights.com'],
      connectOrigins: ['https://cloudflareinsights.com'],
    };
    expect(loadConfig(configApp({ csp })).csp).toEqual(csp);
    for (const bad of [
      { mode: 'off' },
      { scriptOrigins: ['http://x'] },
      { connectOrigins: ['http://x'] },
      { scriptOrigins: 'https://x.example' },
      { connectOrigins: { 0: 'https://x.example' } },
    ]) {
      expect(() => loadConfig(configApp({ csp: bad }))).toThrow(/csp/);
    }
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
