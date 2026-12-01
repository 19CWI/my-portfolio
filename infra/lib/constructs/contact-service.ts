import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, Code, Function, Runtime } from 'aws-cdk-lib/aws-lambda';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { EmailIdentity, Identity } from 'aws-cdk-lib/aws-ses';
import { Construct } from 'constructs';

export interface ContactServiceProps {
  /** Directory containing the single-file bundle (backend/dist/apps/contact). */
  codePath: string;
  siteName: string;
  ownerEmail: string;
  senderEmail: string;
  /** Already-verified SES identities (addresses or domains); covered addresses get no new identity. */
  existingSesIdentities?: string[];
  autoReplyEnabled: boolean;
  reservedConcurrency?: number;
}

/**
 * The "contact me" microservice: a NestJS Lambda that stores each message as a JSON object in a
 * private, versioned S3 bucket and emails the owner via SES.
 */
export class ContactService extends Construct {
  readonly fn: Function;
  readonly messagesBucket: Bucket;

  constructor(scope: Construct, id: string, props: ContactServiceProps) {
    super(scope, id);
    const { region, account } = Stack.of(this);

    // Private message archive. Only the Lambda (write-only) and your own IAM principals can access it.
    this.messagesBucket = new Bucket(this, 'MessagesBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(90) }],
    });

    // SES sends a verification email to each new identity on first deploy; click the link.
    // Addresses already covered by an identity in SES are skipped: creating them again fails the deploy.
    const existing = props.existingSesIdentities ?? [];
    if (!sesIdentityCovers(existing, props.ownerEmail)) {
      new EmailIdentity(this, 'OwnerIdentity', { identity: Identity.email(props.ownerEmail) });
    }
    if (
      props.senderEmail.toLowerCase() !== props.ownerEmail.toLowerCase() &&
      !sesIdentityCovers(existing, props.senderEmail)
    ) {
      new EmailIdentity(this, 'SenderIdentity', { identity: Identity.email(props.senderEmail) });
    }

    this.fn = new Function(this, 'Function', {
      description: 'Contact form handler (NestJS)',
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      handler: 'main.handler',
      code: Code.fromAsset(props.codePath),
      // Nest bootstrap is CPU-bound; more memory = more CPU = faster cold starts.
      memorySize: 512,
      timeout: Duration.seconds(10),
      reservedConcurrentExecutions: props.reservedConcurrency,
      logGroup: new LogGroup(this, 'Logs', {
        retention: RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      environment: {
        NODE_ENV: 'production',
        MESSAGES_BUCKET: this.messagesBucket.bucketName,
        OWNER_EMAIL: props.ownerEmail,
        SENDER_EMAIL: props.senderEmail,
        AUTO_REPLY_ENABLED: String(props.autoReplyEnabled),
        SITE_NAME: props.siteName,
      },
    });

    // Least privilege: write-only to the archive, send-only from the configured address.
    this.messagesBucket.grantPut(this.fn);
    this.fn.addToRolePolicy(
      new PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: [`arn:aws:ses:${region}:${account}:identity/*`],
        conditions: { StringEquals: { 'ses:FromAddress': props.senderEmail } },
      }),
    );
  }
}

/** True if one of the given SES identities (an email address or a domain) covers `email`. */
export function sesIdentityCovers(identities: string[], email: string): boolean {
  const address = email.trim().toLowerCase();
  const domain = address.slice(address.lastIndexOf('@') + 1);
  return identities.some((identity) => {
    const id = identity.trim().toLowerCase();
    return id === address || id === domain;
  });
}
