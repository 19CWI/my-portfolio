import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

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
const trust = (Principal) => document([{ Effect: 'Allow', Principal, Action: 'sts:AssumeRole' }]);
const role = (RoleName, Principal, Policies) => ({
  Type: 'AWS::IAM::Role',
  Properties: { RoleName: sub(RoleName), AssumeRolePolicyDocument: trust(Principal), Policies },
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
    'cloudformation:ListStackResources',
  ],
  stackArn,
);
const assetRead = [
  allow(['s3:GetBucketLocation', 's3:ListBucket'], assetBucket),
  allow(['s3:GetObject', 's3:GetObjectVersion'], assetObjects),
];
const assetWrite = [...assetRead, allow(['s3:PutObject', 's3:AbortMultipartUpload'], assetObjects)];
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
  allow('ssm:GetParameter', arn('ssm', 'parameter/cdk-bootstrap/${Qualifier}/version')),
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

const idPattern = '[A-Za-z0-9-]+|\\*';
const operator = stringParameter('arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+');
const email = { ...stringParameter('[^@\\s*?]+@[^@\\s*?]+'), NoEcho: true };
const grantFileRole = { 'Fn::GetAtt': ['PrepareRole', 'Arn'] };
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
    Qualifier: stringParameter('[a-z0-9]{1,10}', 'portfolio'),
    AppStackName: {
      Type: 'String',
      AllowedValues: ['PortfolioStack', 'PortfolioSecurityValidationStack'],
    },
    PrepareOperatorArn: operator,
    ExecuteOperatorArn: operator,
    SiteBucketPattern: stringParameter('[a-z0-9][a-z0-9-]+-sitesitebucket[a-z0-9*-]+'),
    MessagesBucketPattern: stringParameter('[a-z0-9][a-z0-9-]+-contactmessagesbucket[a-z0-9*-]+'),
    OwnerEmail: email,
    SenderEmail: email,
    // Newly allocated resource IDs may require '*' for an isolated initial rehearsal.
    DistributionId: stringParameter(idPattern),
    OriginRequestPolicyId: stringParameter(idPattern),
    SiteOacId: stringParameter(idPattern),
    ContactOacId: stringParameter(idPattern),
    CertificateId: stringParameter(idPattern),
    HostedZoneId: stringParameter('[A-Z0-9]+', 'UNUSED'),
    DomainName: stringParameter('[a-z0-9][a-z0-9.-]+', 'unused.invalid'),
    LegacyHttpApiId: stringParameter('[a-z0-9]+', 'unused'),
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
        Value: '6',
      },
    },
    WorkloadBoundary: {
      Type: 'AWS::IAM::ManagedPolicy',
      Properties: {
        ManagedPolicyName: sub('portfolio-${Qualifier}-workload-boundary'),
        PolicyDocument: document(boundary),
      },
    },
    CloudFormationExecutionRole: role(cfnRole, { Service: 'cloudformation.amazonaws.com' }, [
      { PolicyName: 'ApplicationResources', PolicyDocument: executionPolicy },
    ]),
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
    PrepareRole: role(prepareRole, { AWS: ref('PrepareOperatorArn') }, [
      policy('Prepare', preparation),
    ]),
    ExecuteRole: role(executeRole, { AWS: ref('ExecuteOperatorArn') }, [
      policy('Execute', execution),
    ]),
    FilePublishingRole: role(fileRole, { AWS: grantFileRole }, [
      policy('PublishFiles', assetWrite),
    ]),
  },
  Outputs: {
    BucketName: { Value: ref('StagingBucket') },
    BootstrapVersion: { Value: '6' },
    PrepareRoleArn: { Value: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] } },
    ExecuteRoleArn: { Value: { 'Fn::GetAtt': ['ExecuteRole', 'Arn'] } },
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node toolkit.mjs <output-template.json>');
  writeFileSync(process.argv[2], JSON.stringify(toolkit, null, 2) + '\n');
}
