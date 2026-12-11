import {
  CfnCondition,
  CfnParameter,
  type CfnResource,
  Fn,
  Duration,
  RemovalPolicy,
  Stack,
} from 'aws-cdk-lib';
import type { Metric } from 'aws-cdk-lib/aws-cloudwatch';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Alias, Architecture, Code, Function, Runtime, Version } from 'aws-cdk-lib/aws-lambda';
import { FilterPattern, LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import {
  CloudWatchDimensionSource,
  ConfigurationSet,
  ConfigurationSetTlsPolicy,
  EmailIdentity,
  EmailSendingEvent,
  EventDestination,
  Identity,
} from 'aws-cdk-lib/aws-ses';
import { Construct } from 'constructs';

export interface ContactServiceProps {
  /** Directory containing the single-file bundle (backend/dist/apps/contact). */
  codePath: string;
  messageExpiration: boolean;
  reservedConcurrency?: number;
}

/**
 * The "contact me" microservice: a NestJS Lambda that stores each message as a JSON object in a
 * private, versioned S3 bucket and emails the owner via SES, through a configuration set the stack
 * owns (so a console-assigned default set on the identity never applies).
 */
export class ContactService extends Construct {
  readonly fn: Function;
  /** The alias CloudFront invokes. Backend CD publishes versions and moves it; the stack never does. */
  readonly live: Alias;
  readonly messagesBucket: Bucket;
  readonly ownerEmail: string;
  readonly mailConfigurationSetName: string;
  readonly ownerNotificationFailures: Metric;

  constructor(scope: Construct, id: string, props: ContactServiceProps) {
    super(scope, id);
    const { region, account, stackName } = Stack.of(this);

    // Private message archive. Only the Lambda (write-only) and your own IAM principals can access it.
    this.messagesBucket = new Bucket(this, 'MessagesBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: props.messageExpiration
        ? [
            {
              prefix: 'messages/',
              expiration: Duration.days(180),
              noncurrentVersionExpiration: Duration.days(7),
            },
            { prefix: 'messages/', expiredObjectDeleteMarker: true },
          ]
        : [{ noncurrentVersionExpiration: Duration.days(90) }],
    });

    const mailbox = (role: 'Owner' | 'Sender') => {
      const stack = Stack.of(this);
      const email = new CfnParameter(stack, role + 'Email', {
        type: 'String',
        noEcho: true,
        allowedPattern: '[^@\\s]+@[^@\\s]+',
      }).valueAsString;
      const flag = new CfnParameter(stack, 'Create' + role + 'SesIdentity', {
        type: 'String',
        allowedValues: ['true', 'false'],
      });
      const condition = new CfnCondition(this, 'Manage' + role + 'Identity', {
        expression: Fn.conditionEquals(flag.valueAsString, 'true'),
      });
      const identity = new EmailIdentity(this, role + 'Identity', {
        identity: Identity.email(email),
      });
      (identity.node.defaultChild as CfnResource).cfnOptions.condition = condition;
      return email;
    };
    this.ownerEmail = mailbox('Owner');
    const senderEmail = mailbox('Sender');

    // The toolkit's execution policy and workload boundary allow exactly this name.
    this.mailConfigurationSetName = `${stackName}-contact-mail`;
    const mailConfig = new ConfigurationSet(this, 'MailConfigurationSet', {
      configurationSetName: this.mailConfigurationSetName,
      tlsPolicy: ConfigurationSetTlsPolicy.REQUIRE,
    });
    mailConfig.addEventDestination('Metrics', {
      configurationSetEventDestinationName: `${stackName}-mail-metrics`,
      destination: EventDestination.cloudWatchDimensions([
        {
          name: 'ses:configuration-set',
          source: CloudWatchDimensionSource.MESSAGE_TAG,
          defaultValue: this.mailConfigurationSetName,
        },
      ]),
      events: [EmailSendingEvent.SEND, EmailSendingEvent.BOUNCE, EmailSendingEvent.COMPLAINT],
    });

    const logGroup = new LogGroup(this, 'Logs', {
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    // The contact handler catches SES sending errors and still returns a successful response.
    const failureFilter = logGroup.addMetricFilter('OwnerNotificationFailures', {
      filterName: `${stackName}-owner-notification-failures`,
      filterPattern: FilterPattern.literal('"Owner notification failed"'),
      metricNamespace: `Portfolio/${stackName}`,
      metricName: 'OwnerNotificationFailures',
    });
    this.ownerNotificationFailures = failureFilter.metric({
      statistic: 'Sum',
      period: Duration.minutes(5),
    });

    this.fn = new Function(this, 'Function', {
      description: 'Contact form handler (NestJS); I4 case 2',
      runtime: Runtime.NODEJS_26_X,
      architecture: Architecture.ARM_64,
      handler: 'main.handler',
      code: Code.fromAsset(props.codePath),
      // Nest bootstrap is CPU-bound; more memory = more CPU = faster cold starts.
      memorySize: 512,
      timeout: Duration.seconds(10),
      reservedConcurrentExecutions: props.reservedConcurrency,
      logGroup,
      environment: {
        NODE_ENV: 'production',
        MESSAGES_BUCKET: this.messagesBucket.bucketName,
        OWNER_EMAIL: this.ownerEmail,
        SENDER_EMAIL: senderEmail,
        SES_CONFIGURATION_SET: mailConfig.configurationSetName,
      },
    });

    // Least privilege: write-only to the archive, send-only from the configured address. SES
    // authorizes SendEmail against both the identity and the configuration set in the request.
    this.messagesBucket.grantPut(this.fn, 'messages/*');
    this.fn.addToRolePolicy(
      new PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: [
          `arn:aws:ses:${region}:${account}:identity/*`,
          `arn:aws:ses:${region}:${account}:configuration-set/${mailConfig.configurationSetName}`,
        ],
        conditions: {
          StringEquals: { 'ses:FromAddress': senderEmail },
          'ForAllValues:StringEquals': { 'ses:Recipients': this.ownerEmail },
          Null: { 'ses:Recipients': 'false' },
        },
      }),
    );

    // The stack creates `live` once, on this fixed initial version. Its logical ID never changes, so
    // CloudFormation never publishes another version and later stack updates never move `live`:
    // backend CD (cd-backend.yml) owns it. A stack update changes only $LATEST, which backend CD
    // publishes, smoke-tests and promotes.
    this.live = new Alias(this, 'Live', {
      aliasName: 'live',
      version: new Version(this, 'InitialVersion', { lambda: this.fn }),
    });
  }
}
