import { join } from 'node:path';
import { Duration, RemovalPolicy } from 'aws-cdk-lib';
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
  OriginProtocolPolicy,
  OriginRequestPolicy,
  PriceClass,
  ResponseHeadersPolicy,
  SecurityPolicyProtocol,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, CacheControl, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';

export interface StaticSiteProps {
  /** Vite build output (frontend/dist). Hashed files live in dist/static/. */
  siteDistPath: string;
  /** API Gateway host routed at /api/*. */
  apiOriginDomainName: string;
  /** Custom domain(s) + us-east-1 ACM certificate. Omit to use *.cloudfront.net. */
  domainNames?: string[];
  certificate?: ICertificate;
}

/**
 * SPA hosting per the project's security requirements:
 * - private S3 bucket (Block Public Access, SSL-only, versioned) readable only via CloudFront OAC
 * - CloudFront with HTTP->HTTPS redirect, TLS 1.2+, managed security headers
 * - bucket layout:  /index.html, /favicon.svg ...  (site shell, no-cache)
 *                   /static/*   (hashed Vite bundles, immutable)
 *                   /assets/*   (media synced by `pnpm assets:sync`, never touched by deploys)
 */
export class StaticSite extends Construct {
  readonly bucket: Bucket;
  readonly distribution: Distribution;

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

    // Client-side routes (/experience, /projects ...) have no file in S3: serve the SPA shell.
    // Done in a viewer-request function rather than distribution-wide 403/404 error responses,
    // which would also rewrite genuine errors from /api/* and /assets/*.
    const spaRewrite = new CfFunction(this, 'SpaRewrite', {
      runtime: FunctionRuntime.JS_2_0,
      comment: 'Rewrite extension-less paths to /index.html',
      code: FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  var last = request.uri.split('/').pop();
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}`),
    });

    const s3Origin = S3BucketOrigin.withOriginAccessControl(this.bucket);
    const s3Behavior = {
      origin: s3Origin,
      viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      // Honors each object's Cache-Control header (set per path below / by assets:sync).
      // CloudFront forwards ETag/Last-Modified, so browsers revalidate with
      // If-None-Match / If-Modified-Since and get 304s.
      cachePolicy: CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
      compress: true,
    };

    this.distribution = new Distribution(this, 'Distribution', {
      comment: 'Portfolio SPA',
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
          origin: new HttpOrigin(props.apiOriginDomainName, {
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          }),
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
        },
      },
    });

    // 1) Hashed bundles: cache forever; prune only within /static/ to drop old builds.
    const staticDeployment = new BucketDeployment(this, 'DeployStatic', {
      sources: [Source.asset(join(props.siteDistPath, 'static'))],
      destinationBucket: this.bucket,
      destinationKeyPrefix: 'static/',
      prune: true,
      cacheControl: [CacheControl.fromString('public, max-age=31536000, immutable')],
    });

    // 2) Site shell (index.html, favicon, robots): always revalidate. Never prunes, so /assets/*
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
