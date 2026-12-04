import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const BOOTSTRAP_VERSION = '34';
const bootstrapVariant = 'Portfolio: prepare/execute split with scoped execution policy';

const ref = (name) => ({ Ref: name });
const sub = (value) => ({ 'Fn::Sub': value });
const arn = (service, resource, region = '${AWS::Region}', account = '${AWS::AccountId}') =>
  sub('arn:${AWS::Partition}:' + [service, region, account, resource].join(':'));
const document = (statements) => ({ Version: '2012-10-17', Statement: statements });
const allow = (Action, Resource, Condition) => ({
  Effect: 'Allow',
  Action,
  Resource,
  ...(Condition && { Condition }),
});
const stringParameter = (AllowedPattern, Default) => ({
  Type: 'String',
  AllowedPattern,
  ...(Default !== undefined && { Default }),
});
const policy = (PolicyName, statements) => ({ PolicyName, PolicyDocument: document(statements) });
const assumeRole = (Principal, Condition) => ({
  Effect: 'Allow',
  Principal,
  Action: 'sts:AssumeRole',
  ...(Condition && { Condition }),
});
const role = (RoleName, trustStatements, Policies) => ({
  Type: 'AWS::IAM::Role',
  Properties: {
    RoleName: sub(RoleName),
    AssumeRolePolicyDocument: document(trustStatements),
    Policies,
  },
});

const assetName = 'cdk-${Qualifier}-assets-${AWS::AccountId}-${AWS::Region}';
const assetBucket = arn('s3', assetName, '', '');
const assetObjects = arn('s3', assetName + '/*', '', '');
const fileRole = 'cdk-${Qualifier}-file-publishing-role-${AWS::AccountId}-${AWS::Region}';
const cfnRole = 'cdk-${Qualifier}-cfn-exec-role-${AWS::AccountId}-${AWS::Region}';
const prepareRole = 'portfolio-${Qualifier}-prepare-${AWS::Region}';
const executeRole = 'portfolio-${Qualifier}-execute-${AWS::Region}';
const roleArn = (name) => arn('iam', 'role/' + name, '');
const stackArn = arn('cloudformation', 'stack/${AppStackName}/*');
const site = (suffix = '') => arn('s3', '${SiteBucketPattern}' + suffix, '', '');
const messages = arn('s3', '${MessagesBucketPattern}/messages/*', '', '');
const distribution = arn('cloudfront', 'distribution/${DistributionId}', '');
const readStack = allow(
  [
    'cloudformation:DescribeChangeSet',
    'cloudformation:DescribeStacks',
    'cloudformation:GetTemplate',
    'cloudformation:DescribeStackEvents',
    'cloudformation:DescribeEvents',
    'cloudformation:ListStackResources',
  ],
  stackArn,
);
const assetAccount = { StringEquals: { 'aws:ResourceAccount': ref('AWS::AccountId') } };
const assetRead = [
  allow(['s3:GetBucketLocation', 's3:ListBucket'], assetBucket, assetAccount),
  allow(['s3:GetObject', 's3:GetObjectVersion'], assetObjects, assetAccount),
];
const assetWrite = [
  ...assetRead,
  allow(['s3:PutObject', 's3:AbortMultipartUpload'], assetObjects, assetAccount),
];
const preparation = [
  readStack,
  allow('cloudformation:CreateChangeSet', stackArn, {
    ArnEquals: { 'cloudformation:RoleArn': roleArn(cfnRole) },
  }),
  allow(['cloudformation:TagResource', 'cloudformation:UntagResource'], stackArn),
  // CDK removes its earlier change sets before preparing an update. Deleting a change set
  // cannot change the stack; the prepare role still cannot execute one.
  allow('cloudformation:DeleteChangeSet', stackArn),
  allow('iam:PassRole', roleArn(cfnRole), {
    StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' },
  }),
  allow(
    ['ssm:GetParameter', 'ssm:GetParameters'],
    arn('ssm', 'parameter/cdk-bootstrap/${Qualifier}/version'),
  ),
  allow('sts:AssumeRole', roleArn(fileRole)),
  ...assetWrite,
];
const execution = [readStack, allow('cloudformation:ExecuteChangeSet', stackArn)];
const boundary = [
  allow(
    ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
    [
      arn('logs', 'log-group:${AppStackName}-*'),
      arn('logs', 'log-group:/aws/lambda/${AppStackName}-*'),
    ],
  ),
  ...assetRead,
  allow(['s3:GetBucketLocation', 's3:ListBucket'], site()),
  allow(['s3:GetObject', 's3:PutObject', 's3:DeleteObject', 's3:AbortMultipartUpload'], site('/*')),
  allow('s3:PutObject', messages),
  allow(['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'], distribution),
  // SES may authorize the email identity or its parent verified domain, and also authorizes the
  // configuration set named in the request. Only the stack's exact set: configuration sets share an
  // account-wide namespace, so a prefix could reach sets other workloads own.
  allow(
    'ses:SendEmail',
    [arn('ses', 'identity/*'), arn('ses', 'configuration-set/${AppStackName}-contact-mail')],
    {
      StringEquals: { 'ses:FromAddress': ref('SenderEmail') },
      'ForAllValues:StringEquals': { 'ses:Recipients': ref('OwnerEmail') },
      Null: { 'ses:Recipients': 'false' },
    },
  ),
];
const executionPolicy = JSON.parse(
  readFileSync(new URL('./portfolio-execution-policy.json', import.meta.url), 'utf8'),
);
const alarmPolicy = JSON.parse(
  readFileSync(new URL('./portfolio-alarms-policy.json', import.meta.url), 'utf8'),
);
const mailDomainPolicy = JSON.parse(
  readFileSync(new URL('./portfolio-mail-domain-policy.json', import.meta.url), 'utf8'),
);
const siteEdgePolicy = JSON.parse(
  readFileSync(new URL('./portfolio-site-edge-policy.json', import.meta.url), 'utf8'),
);

const idPattern = '[A-Za-z0-9-]+|\\*';
const scopedResourceIds = [
  'DistributionId',
  'OriginRequestPolicyId',
  'SiteOacId',
  'ContactOacId',
  'CertificateId',
  'ResponseHeadersPolicyId',
  'LogDeliveryId',
];
// The domain identity's three Easy DKIM tokens, equal to cdk.json portfolio.domain.dkimTokens. They pin
// the DKIM CNAME names the execution role may change; 'unused' is the inert default.
// dkim-token-overrides.mjs derives the deploy-time values from cdk.json.
export const DKIM_TOKEN_PARAMETERS = ['DkimToken1', 'DkimToken2', 'DkimToken3'];
const dkimTokenParameters = DKIM_TOKEN_PARAMETERS;
const dkimToken = stringParameter('[a-z0-9]{32}|unused', 'unused');
const operator = stringParameter('arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+');
const email = { ...stringParameter('[^@\\s*?]+@[^@\\s*?]+'), NoEcho: true };
const filePublisherPrincipal = { AWS: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] } };
const noExternalId = { Null: { 'sts:ExternalId': 'true' } };
const assetFreeze = {
  Effect: 'Deny',
  Principal: '*',
  Action: ['s3:PutObject*', 's3:DeleteObject*', 's3:AbortMultipartUpload', 's3:RestoreObject'],
  Resource: assetObjects,
};

export const toolkit = {
  AWSTemplateFormatVersion: '2010-09-09',
  Description:
    'Portfolio operator roles and CDK file assets. Deploy with the bootstrap administrator.',
  Parameters: {
    BootstrapVariant: {
      Type: 'String',
      Default: bootstrapVariant,
      AllowedValues: [bootstrapVariant],
    },
    Qualifier: stringParameter('[a-z0-9]{1,10}', 'portfolio'),
    AppStackName: {
      Type: 'String',
      AllowedValues: ['PortfolioStack', 'PortfolioSecurityValidationStack'],
    },
    PrepareOperatorArn: operator,
    ExecuteOperatorArn: operator,
    SiteBucketPattern: stringParameter('[a-z0-9][a-z0-9-]+-sitesitebucket[a-z0-9*-]+'),
    MessagesBucketPattern: stringParameter('[a-z0-9][a-z0-9-]+-contactmessagesbucket[a-z0-9*-]+'),
    LogsBucketPattern: stringParameter('[a-z0-9][a-z0-9-]+-sitelogsbucket[a-z0-9*-]+'),
    OwnerEmail: email,
    SenderEmail: email,
    // Initial creation or a reviewed replacement may use '*' with AllowWildcardIds=true.
    DistributionId: stringParameter(idPattern),
    OriginRequestPolicyId: stringParameter(idPattern),
    SiteOacId: stringParameter(idPattern),
    ContactOacId: stringParameter(idPattern),
    CertificateId: stringParameter(idPattern),
    ResponseHeadersPolicyId: stringParameter(idPattern),
    LogDeliveryId: stringParameter(idPattern),
    AllowWildcardIds: { Type: 'String', AllowedValues: ['true', 'false'], Default: 'false' },
    HostedZoneId: stringParameter('[A-Z0-9]+', 'UNUSED'),
    DomainName: stringParameter('[a-z0-9][a-z0-9.-]+', 'unused.invalid'),
    ...Object.fromEntries(dkimTokenParameters.map((name) => [name, dkimToken])),
    FreezeAssets: { Type: 'String', AllowedValues: ['true', 'false'], Default: 'false' },
  },
  Rules: {
    SeparateOperators: {
      Assertions: [
        {
          Assert: {
            'Fn::Not': [{ 'Fn::Equals': [ref('PrepareOperatorArn'), ref('ExecuteOperatorArn')] }],
          },
          AssertDescription: 'Choose separate operator principals for preparation and execution.',
        },
      ],
    },
    NarrowResourceIds: {
      RuleCondition: { 'Fn::Equals': [ref('AllowWildcardIds'), 'false'] },
      Assertions: scopedResourceIds.map((id) => ({
        Assert: { 'Fn::Not': [{ 'Fn::Equals': [ref(id), '*'] }] },
        AssertDescription: `${id} must be the physical ID from PortfolioStack. Set AllowWildcardIds=true for initial creation or a reviewed replacement.`,
      })),
    },
    MailDomainDkimTokens: {
      RuleCondition: { 'Fn::Not': [{ 'Fn::Equals': [ref('DomainName'), 'unused.invalid'] }] },
      Assertions: dkimTokenParameters.map((name) => ({
        Assert: { 'Fn::Not': [{ 'Fn::Equals': [ref(name), 'unused'] }] },
        AssertDescription: `${name} must be a DKIM token of the domain identity, as in cdk.json portfolio.domain.dkimTokens.`,
      })),
    },
  },
  Conditions: { AssetsFrozen: { 'Fn::Equals': [ref('FreezeAssets'), 'true'] } },
  Resources: {
    StagingBucket: {
      Type: 'AWS::S3::Bucket',
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        BucketName: sub(assetName),
        BucketEncryption: {
          ServerSideEncryptionConfiguration: [
            { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
          ],
        },
        VersioningConfiguration: { Status: 'Enabled' },
        LifecycleConfiguration: {
          Rules: [
            {
              Id: 'CleanupOldVersions',
              Status: 'Enabled',
              NoncurrentVersionExpiration: { NoncurrentDays: 30 },
            },
            {
              Id: 'AbortIncompleteMultipartUploads',
              Status: 'Enabled',
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
            },
          ],
        },
        OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
      },
    },
    StagingBucketPolicy: {
      Type: 'AWS::S3::BucketPolicy',
      Properties: {
        Bucket: ref('StagingBucket'),
        PolicyDocument: document([
          {
            Effect: 'Deny',
            Principal: '*',
            Action: 's3:*',
            Resource: [assetBucket, assetObjects],
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          },
          { 'Fn::If': ['AssetsFrozen', assetFreeze, ref('AWS::NoValue')] },
        ]),
      },
    },
    BootstrapVersion: {
      Type: 'AWS::SSM::Parameter',
      Properties: {
        Name: sub('/cdk-bootstrap/${Qualifier}/version'),
        Type: 'String',
        Value: BOOTSTRAP_VERSION,
      },
    },
    WorkloadBoundary: {
      Type: 'AWS::IAM::ManagedPolicy',
      Properties: {
        ManagedPolicyName: sub('portfolio-${Qualifier}-workload-boundary'),
        PolicyDocument: document(boundary),
      },
    },
    CloudFormationExecutionRole: role(
      cfnRole,
      [assumeRole({ Service: 'cloudformation.amazonaws.com' })],
      [{ PolicyName: 'ApplicationResources', PolicyDocument: executionPolicy }],
    ),
    AlarmProvisioningPolicy: {
      Type: 'AWS::IAM::ManagedPolicy',
      Properties: {
        ManagedPolicyName: sub('portfolio-${Qualifier}-alarms-${AWS::Region}'),
        PolicyDocument: alarmPolicy,
        Roles: [ref('CloudFormationExecutionRole')],
      },
    },
    // The imported SES domain identity and its DKIM, MAIL FROM and DMARC records. A separate policy
    // because the inline application policy is close to IAM's aggregate inline size limit.
    MailDomainProvisioningPolicy: {
      Type: 'AWS::IAM::ManagedPolicy',
      Properties: {
        ManagedPolicyName: sub('portfolio-${Qualifier}-mail-domain-${AWS::Region}'),
        PolicyDocument: mailDomainPolicy,
        Roles: [ref('CloudFormationExecutionRole')],
      },
    },
    // The site's response headers policy and its CloudFront access log delivery (standard logging
    // v2). A separate policy for the same reason as the mail-domain one. The `*` grants are the
    // create and describe calls IAM can't scope: logs:DescribeDeliveries and
    // logs:AllowVendedLogDeliveryForResource have no resource type in the Service Authorization
    // Reference (Amazon CloudWatch Logs, checked 2026-12-04).
    // Only logs:CreateDelivery reaches delivery:* (the ID is generated at create time, and the call
    // still names our source and destination). Reads, updates, deletes and tags use
    // delivery:${LogDeliveryId}. While LogDeliveryId is '*' (possible only with
    // AllowWildcardIds=true), the stack can create, tag and roll back the delivery. Once narrowed,
    // replacing the delivery needs the wildcard window again; unlikely, since its create-only inputs
    // are fixed names.
    SiteEdgeProvisioningPolicy: {
      Type: 'AWS::IAM::ManagedPolicy',
      Properties: {
        ManagedPolicyName: sub('portfolio-${Qualifier}-site-edge-${AWS::Region}'),
        PolicyDocument: siteEdgePolicy,
        Roles: [ref('CloudFormationExecutionRole')],
      },
    },
    PrepareRole: role(
      prepareRole,
      [assumeRole({ AWS: ref('PrepareOperatorArn') }, noExternalId)],
      [policy('Prepare', preparation)],
    ),
    ExecuteRole: role(
      executeRole,
      [assumeRole({ AWS: ref('ExecuteOperatorArn') }, noExternalId)],
      [policy('Execute', execution)],
    ),
    FilePublishingRole: role(
      fileRole,
      [
        assumeRole(filePublisherPrincipal, noExternalId),
        { Effect: 'Allow', Principal: filePublisherPrincipal, Action: 'sts:TagSession' },
      ],
      [policy('PublishFiles', assetWrite)],
    ),
  },
  Outputs: {
    BucketName: { Value: ref('StagingBucket') },
    BootstrapVersion: { Value: BOOTSTRAP_VERSION },
    PrepareRoleArn: { Value: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] } },
    ExecuteRoleArn: { Value: { 'Fn::GetAtt': ['ExecuteRole', 'Arn'] } },
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node toolkit.mjs <output-template.json>');
  writeFileSync(process.argv[2], JSON.stringify(toolkit, null, 2) + '\n');
}
