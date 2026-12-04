import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CfFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HttpVersion,
  type IOrigin,
  OriginRequestHeaderBehavior,
  OriginRequestPolicy,
  PriceClass,
  SecurityPolicyProtocol,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, CacheControl, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { CfnWebACL } from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import type { AccessLogsConfig, CspConfig } from '../config';
import { contentSecurityPolicy, externalScriptOrigins, inlineScriptHashes } from '../csp';
import { SiteAccessLogs } from './access-logs';
import { SecurityHeaders } from './security-headers';

export interface StaticSiteProps {
  /** Vite build output (frontend/dist). Hashed files live in dist/static/. */
  siteDistPath: string;
  contactOrigin: IOrigin;
  /** Custom domain(s) + us-east-1 ACM certificate. Omit to use *.cloudfront.net. */
  domainNames?: string[];
  certificate?: ICertificate;
  /**
   * Where `/` permanently redirects (e.g. `/about`, mirroring the client router's index redirect).
   * Only applied when that route is prerendered; otherwise `/` serves the SPA shell.
   */
  homePath?: string;
  /** CSP mode and the analytics allowlists from cdk.json. */
  csp: CspConfig;
  /** Access log retention for the standard logging v2 bucket. */
  accessLogs: AccessLogsConfig;
}

/**
 * URL paths of prerendered pages: every directory in the build (outside `static/`) that holds an
 * `index.html`, e.g. `dist/about/index.html` -> `/about`.
 */
export function findPrerenderedRoutes(distPath: string): string[] {
  const routes: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || (prefix === '' && entry.name === 'static')) continue;
      const route = `${prefix}/${entry.name}`;
      if (existsSync(join(dir, entry.name, 'index.html'))) routes.push(route);
      walk(join(dir, entry.name), route);
    }
  };
  walk(distPath, '');
  return routes.toSorted();
}

/**
 * Viewer-request function (cloudfront-js-2.0) for the S3 default behavior:
 * - `/` -> 301 to `homePath` (when given)
 * - prerendered routes, with or without a trailing slash -> `/<route>/index.html`
 * - any other extension-less path (client-side routes, unknown pages) -> `/index.html` (SPA shell)
 * - paths with a file extension pass through unchanged
 */
export function spaRewriteCode(routes: string[], homePath?: string): string {
  const table = Object.fromEntries(routes.map((route) => [route, 1]));
  const home = homePath && routes.includes(homePath) ? homePath : '';
  return `var ROUTES = ${JSON.stringify(table)};
var HOME = ${JSON.stringify(home)};
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/' && HOME) {
    return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: HOME } } };
  }
  if (uri.split('/').pop().indexOf('.') !== -1) return request;
  var path = uri;
  while (path.length > 1 && path.charAt(path.length - 1) === '/') path = path.slice(0, -1);
  request.uri = ROUTES[path] === 1 ? path + '/index.html' : '/index.html';
  return request;
}`;
}

const contactViewerCode = `function handler(event) {
  var request = event.request;
  if (request.uri !== '/api/contact') return { statusCode: 404 };
  if (request.method !== 'POST') return { statusCode: 405, headers: { allow: { value: 'POST' } } };
  var hash = request.headers['x-amz-content-sha256'];
  if (!hash || hash.multiValue || !/^[a-f0-9]{64}$/.test(hash.value)) return { statusCode: 400 };
  return request;
}`;

const visibility = (metricName: string) => ({
  metricName,
  cloudWatchMetricsEnabled: true,
  sampledRequestsEnabled: false,
});

function contactRateRule(aggregateKeyType: 'IP' | 'CONSTANT', priority: number, limit: number) {
  return {
    name: 'ContactRate' + aggregateKeyType,
    priority,
    action: { block: { customResponse: { responseCode: 429 } } },
    visibilityConfig: visibility('ContactRate' + aggregateKeyType),
    statement: {
      rateBasedStatement: {
        aggregateKeyType,
        evaluationWindowSec: 60,
        limit,
        scopeDownStatement: {
          byteMatchStatement: {
            fieldToMatch: { uriPath: {} },
            positionalConstraint: 'STARTS_WITH',
            searchString: '/api/',
            textTransformations: [
              { priority: 0, type: 'URL_DECODE' },
              { priority: 1, type: 'NORMALIZE_PATH' },
            ],
          },
        },
      },
    },
  };
}

function contactWebAcl(scope: Construct, name: string) {
  return new CfnWebACL(scope, 'ContactWebAcl', {
    // Named explicitly: the bootstrap execution policy only allows web ACLs named <stack>-*.
    name,
    scope: 'CLOUDFRONT',
    defaultAction: { allow: {} },
    visibilityConfig: visibility('ContactWebAcl'),
    rules: [contactRateRule('IP', 0, 10), contactRateRule('CONSTANT', 1, 60)],
  });
}

/**
 * SPA hosting per the project's security requirements:
 * - private S3 bucket (Block Public Access, SSL-only, versioned) readable only via CloudFront OAC
 * - CloudFront with HTTP->HTTPS redirect, TLS 1.2+, and the site's security headers policy: the
 *   managed security headers plus a Content-Security-Policy derived from the build (lib/csp.ts)
 * - standard logging v2 to a private, expiring bucket with a privacy-minimal field set (access-logs.ts)
 * - bucket layout:  /index.html, /favicon.svg ...  (site shell, no-cache)
 *                   /<route>/index.html, /sitemap.xml (prerendered pages, no-cache)
 *                   /static/*   (hashed Vite bundles, immutable)
 *                   /assets/*   (media synced by `pnpm assets:sync`, never touched by deploys)
 */
export class StaticSite extends Construct {
  readonly bucket: Bucket;
  readonly distribution: Distribution;
  readonly webAclName: string;
  readonly accessLogs: SiteAccessLogs;

  constructor(scope: Construct, id: string, props: StaticSiteProps) {
    super(scope, id);

    this.bucket = new Bucket(this, 'SiteBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      // Holds media uploaded outside of CDK, so never delete it with the stack.
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(30) }],
    });

    // Prerendered pages (frontend/scripts/prerender.mjs) are served as /<route>/index.html; other
    // extension-less paths have no file in S3 and get the SPA shell. Done in a viewer-request
    // function rather than distribution-wide 403/404 error responses, which would also rewrite
    // genuine errors from /api/* and /assets/*. The route list is read from the build at synth.
    // Function names are explicit because the bootstrap execution policy only allows functions
    // named <stack>-*; CDK's generated names truncate long stack names and would not match.
    const stackName = Stack.of(this).stackName;
    const spaRewrite = new CfFunction(this, 'SpaRewrite', {
      functionName: stackName + '-spa-rewrite',
      runtime: FunctionRuntime.JS_2_0,
      comment: 'Serve prerendered routes; rewrite other extension-less paths to /index.html',
      code: FunctionCode.fromInline(
        spaRewriteCode(findPrerenderedRoutes(props.siteDistPath), props.homePath),
      ),
    });

    // The CSP allows 'self', the hash of every inline script in the build and, only when the build
    // loads an external script (the analytics beacon), the configured allowlists. The build can't
    // widen the CSP on its own: an external script origin that isn't allowlisted fails synth.
    const externalOrigins = externalScriptOrigins(props.siteDistPath);
    const unlisted = externalOrigins.filter((origin) => !props.csp.scriptOrigins.includes(origin));
    if (unlisted.length > 0) {
      throw new Error(
        `The build loads scripts from ${unlisted.join(', ')}, which cdk.json › portfolio.csp.scriptOrigins does not allow.`,
      );
    }
    const analytics = externalOrigins.length > 0;
    const headers = new SecurityHeaders(this, 'Headers', {
      mode: props.csp.mode,
      contentSecurityPolicy: contentSecurityPolicy({
        scriptHashes: inlineScriptHashes(props.siteDistPath),
        scriptOrigins: analytics ? props.csp.scriptOrigins : [],
        connectOrigins: analytics ? props.csp.connectOrigins : [],
        mode: props.csp.mode,
      }),
    });

    const s3Origin = S3BucketOrigin.withOriginAccessControl(this.bucket);
    const s3Behavior = {
      origin: s3Origin,
      viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      // Honors each object's Cache-Control header (set per path below / by assets:sync).
      // CloudFront forwards ETag/Last-Modified, so browsers revalidate with
      // If-None-Match / If-Modified-Since and get 304s.
      cachePolicy: CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: headers.policy,
      compress: true,
    };

    const contactGuard = new CfFunction(this, 'ContactGuard', {
      functionName: stackName + '-contact-guard',
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(contactViewerCode),
    });
    const contactRequestPolicy = new OriginRequestPolicy(this, 'ContactRequestPolicy', {
      // x-amz-content-sha256 is not allowed here. OAC uses the viewer's header when it signs
      // the Lambda URL request, and ContactGuard requires the viewer to send it.
      headerBehavior: OriginRequestHeaderBehavior.allowList('content-type'),
    });

    this.webAclName = stackName + '-contact';
    const webAcl = contactWebAcl(this, this.webAclName);
    this.distribution = new Distribution(this, 'Distribution', {
      comment: 'Portfolio SPA',
      webAclId: webAcl.attrArn,
      defaultRootObject: 'index.html',
      httpVersion: HttpVersion.HTTP2_AND_3,
      priceClass: PriceClass.PRICE_CLASS_100,
      // Only applies with a custom certificate; *.cloudfront.net uses CloudFront's fixed policy.
      minimumProtocolVersion: props.certificate ? SecurityPolicyProtocol.TLS_V1_2_2021 : undefined,
      domainNames: props.domainNames,
      certificate: props.certificate,
      defaultBehavior: {
        ...s3Behavior,
        functionAssociations: [
          { function: spaRewrite, eventType: FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        '/static/*': s3Behavior,
        '/assets/*': s3Behavior,
        '/api/*': {
          origin: props.contactOrigin,
          functionAssociations: [
            { function: contactGuard, eventType: FunctionEventType.VIEWER_REQUEST },
          ],
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: contactRequestPolicy,
          responseHeadersPolicy: headers.policy,
        },
      },
    });

    this.accessLogs = new SiteAccessLogs(this, 'Logs', {
      distribution: this.distribution,
      retentionDays: props.accessLogs.retentionDays,
    });

    // 1) Hashed bundles: cache forever; prune only within /static/ to drop old builds.
    const staticDeployment = new BucketDeployment(this, 'DeployStatic', {
      sources: [Source.asset(join(props.siteDistPath, 'static'))],
      destinationBucket: this.bucket,
      destinationKeyPrefix: 'static/',
      prune: true,
      cacheControl: [CacheControl.fromString('public, max-age=31536000, immutable')],
    });

    // 2) Site shell and prerendered pages (index.html, <route>/index.html, favicon, robots,
    //    sitemap): always revalidate. Never prunes, so /assets/*
    //    media is untouched. Runs after (1) so index.html never references missing bundles.
    const shellDeployment = new BucketDeployment(this, 'DeployShell', {
      sources: [Source.asset(props.siteDistPath, { exclude: ['static', 'static/**'] })],
      destinationBucket: this.bucket,
      prune: false,
      cacheControl: [CacheControl.fromString('public, max-age=0, must-revalidate')],
      distribution: this.distribution,
      distributionPaths: ['/*'],
    });
    shellDeployment.node.addDependency(staticDeployment);
  }
}
