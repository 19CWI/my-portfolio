import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import type { Distribution } from 'aws-cdk-lib/aws-cloudfront';
import { PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { CfnDelivery, CfnDeliveryDestination, CfnDeliverySource } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';

/**
 * Q3: no IP, cookie, user agent, referrer or query fields. Every name must be in the CloudFront
 * v2 template's allowedFields (`aws logs describe-configuration-templates --service cloudfront`).
 *
 * Left out on purpose (L-01: contact messages no longer store IP or user agent, and access logs
 * must not quietly bring them back):
 * - `c-ip`, `x-forwarded-for`, `c-port`, `asn`: the visitor's address, or data derived from it;
 * - `cs(Cookie)`, `cs(User-Agent)`, `cs(Referer)`: identifying request headers;
 * - `cs-uri-query`: query strings can carry anything a link puts in them;
 * - `cs(Host)`: the CloudFront domain, redundant with `x-host-header`;
 * - `viewer-request-log-data`/`viewer-response-log-data`: whatever a function chooses to log.
 * `c-country` stays: coarse, derived at the edge. No field holds a request or response body
 * (`cs-bytes`/`sc-bytes` are sizes only).
 */
export const ACCESS_LOG_FIELDS = [
  'date',
  'time',
  'x-edge-location',
  'x-edge-request-id',
  'x-host-header',
  'cs-method',
  'cs-uri-stem',
  'sc-status',
  'sc-bytes',
  'cs-bytes',
  'time-taken',
  'time-to-first-byte',
  'x-edge-result-type',
  'x-edge-response-result-type',
  'x-edge-detailed-result-type',
  'cs-protocol',
  'cs-protocol-version',
  'ssl-protocol',
  'sc-content-type',
  'cache-behavior-path-pattern',
  'c-country',
] as const;

export interface SiteAccessLogsProps {
  distribution: Distribution;
  /** Days before a log object expires (final: the bucket is unversioned). */
  retentionDays: number;
}

/**
 * CloudFront standard logging v2 (CloudWatch vended log delivery) to a private, expiring S3 bucket.
 * v1 (legacy) logging needs bucket ACLs and always logs `c-ip`, so it's never used here.
 * Bucket at `<parent>/Logs/Bucket`, so its logical ID starts `SiteLogsBucket` and its generated
 * name matches the toolkit's `LogsBucketPattern` (`<stack lowercased>-sitelogsbucket…`).
 */
export class SiteAccessLogs extends Construct {
  readonly bucket: Bucket;

  constructor(scope: Construct, id: string, props: SiteAccessLogsProps) {
    super(scope, id);
    const stack = Stack.of(this);
    if (stack.region !== 'us-east-1') {
      throw new Error('CloudFront log delivery (standard logging v2) is configured in us-east-1.');
    }

    this.bucket = new Bucket(this, 'Bucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      // SSE-KMS would need a customer-managed key; AWS-managed keys make vended logs unreadable.
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      // Unversioned, so expiry is final: no noncurrent copies outlive the retention.
      versioned: false,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          expiration: Duration.days(props.retentionDays),
          abortIncompleteMultipartUploadAfter: Duration.days(1),
        },
      ],
    });

    // One delivery source per distribution: a second one (or a replacement, which CloudFormation
    // creates before deleting the old one) fails with "This ResourceId has already been used in
    // another Delivery Source". Never rename it; a change needs a removal release, then a re-add.
    const source = new CfnDeliverySource(this, 'Source', {
      name: `${stack.stackName}-site-access`,
      logType: 'ACCESS_LOGS',
      // A literal `arn:aws` (the region guard above pins the partition), not distributionArn: its
      // ${AWS::Partition} join would add a path to the reviewed partition-literals flag batch.
      resourceArn: `arn:aws:cloudfront::${stack.account}:distribution/${props.distribution.distributionId}`,
    });

    // The stack owns the log service's statements. The service appends its own only when the policy
    // lacks one (the execution role can put bucket policies on this bucket, for CloudFormation), and
    // the next release would overwrite an appended statement: drift.
    const fromThisSource = {
      StringEquals: { 'aws:SourceAccount': stack.account },
      ArnLike: { 'aws:SourceArn': source.attrArn },
    };
    const delivery = new ServicePrincipal('delivery.logs.amazonaws.com');
    this.bucket.addToResourcePolicy(
      new PolicyStatement({
        principals: [delivery],
        actions: ['s3:PutObject'],
        // Without a destination prefix CloudFront writes under AWSLogs/<account>/CloudFront/.
        resources: [this.bucket.arnForObjects(`AWSLogs/${stack.account}/*`)],
        conditions: {
          StringEquals: {
            's3:x-amz-acl': 'bucket-owner-full-control',
            'aws:SourceAccount': stack.account,
          },
          ArnLike: fromThisSource.ArnLike,
        },
      }),
    );
    // Recommended by the vended-logs guide: avoids AccessDenied entries in CloudTrail.
    this.bucket.addToResourcePolicy(
      new PolicyStatement({
        principals: [delivery],
        actions: ['s3:GetBucketAcl', 's3:ListBucket'],
        resources: [this.bucket.bucketArn],
        conditions: fromThisSource,
      }),
    );

    // Name, OutputFormat, DestinationResourceArn and DeliveryDestinationType are create-only, and
    // CloudFormation can't replace a resource with a fixed name in place: changing the format or
    // the bucket needs a new destination name too.
    const destination = new CfnDeliveryDestination(this, 'Destination', {
      name: `${stack.stackName}-site-access-s3`,
      outputFormat: 'json',
      destinationResourceArn: this.bucket.bucketArn,
    });
    destination.node.addDependency(this.bucket.policy!);

    const logDelivery = new CfnDelivery(this, 'Delivery', {
      deliverySourceName: source.name,
      deliveryDestinationArn: destination.attrArn,
      recordFields: [...ACCESS_LOG_FIELDS],
      s3SuffixPath: '{DistributionId}/{yyyy}/{MM}/{dd}/{HH}',
    });
    logDelivery.addDependency(source);
    logDelivery.addDependency(destination);
    logDelivery.node.addDependency(this.bucket.policy!);
  }
}
