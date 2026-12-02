import {
  CfnCondition,
  CfnParameter,
  type CfnResource,
  Fn,
  Duration,
  RemovalPolicy,
  Stack,
} from 'aws-cdk-lib';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, Code, Function, Runtime } from 'aws-cdk-lib/aws-lambda';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import {
  ConfigurationSet,
  ConfigurationSetTlsPolicy,
  EmailIdentity,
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
    const ownerEmail = mailbox('Owner');
    const senderEmail = mailbox('Sender');

    // Named within the toolkit's configuration-set/<stack>-* execution and boundary patterns.
    const mailConfig = new ConfigurationSet(this, 'MailConfigurationSet', {
      configurationSetName: `${Stack.of(this).stackName}-contact-mail`,
      tlsPolicy: ConfigurationSetTlsPolicy.REQUIRE,
    });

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
        OWNER_EMAIL: ownerEmail,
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
          'ForAllValues:StringEquals': { 'ses:Recipients': ownerEmail },
          Null: { 'ses:Recipients': 'false' },
        },
      }),
    );
  }
}
