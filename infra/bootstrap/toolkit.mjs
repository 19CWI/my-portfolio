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
// GitHub OIDC trust for one environment and one workflow file on main (F1, Decision 2): StringEquals
// on the audience and the full subject, never StringLike. The subject starts with B4's immutable
// sub_claim_prefix. When this stack creates the provider, Ref orders the role after it.
const githubProvider = arn('iam', 'oidc-provider/token.actions.githubusercontent.com', '');
const federatedTrust = (env, file) => ({
  Effect: 'Allow',
  Principal: {
    Federated: { 'Fn::If': ['CreateGitHubOidc', ref('GitHubOidcProvider'), githubProvider] },
  },
  Action: 'sts:AssumeRoleWithWebIdentity',
  Condition: {
    StringEquals: {
      'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
      'token.actions.githubusercontent.com:sub': sub(
        '${GitHubSubjectPrefix}:environment:' +
          env +
          ':job_workflow_ref:${GitHubRepository}/.github/workflows/' +
          file +
          '@refs/heads/main',
      ),
    },
  },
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
// The site bucket's exact physical name, for the GitHub roles only (L-01).
const siteBucket = (suffix = '') => arn('s3', '${SiteBucketName}' + suffix, '', '');
const messages = arn('s3', '${MessagesBucketPattern}/messages/*', '', '');
const distribution = arn('cloudfront', 'distribution/${DistributionId}', '');
const spaRewrite = arn('cloudfront', 'function/${AppStackName}-spa-rewrite', '');
const contactFunction = [
  arn('lambda', 'function:${AppStackName}-ContactFunction*'),
  arn('lambda', 'function:${AppStackName}-ContactFunction*:*'),
];
const stateName = 'portfolio-${Qualifier}-tfstate-${AWS::AccountId}-${AWS::Region}';
const stateBucket = arn('s3', stateName, '', '');
const stateKey = arn('s3', stateName + '/cloudflare/terraform.tfstate', '', '');
const stateLock = arn('s3', stateName + '/cloudflare/terraform.tfstate.tflock', '', '');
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
// Buckets this account owns. The pipeline site grants carry it too, with the exact bucket name.
const ownAccount = { StringEquals: { 'aws:ResourceAccount': ref('AWS::AccountId') } };
const assetAccount = ownAccount;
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
// release:verify runs in the execute session with the freeze required (Decision 14): it reads the
// staged assets and the staging bucket policy, and can change neither.
const execution = [
  readStack,
  allow('cloudformation:ExecuteChangeSet', stackArn),
  ...assetRead,
  allow('s3:GetBucketPolicy', assetBucket, assetAccount),
];

// Pipeline roles (F1, K3). None reaches the PortfolioToolkit stack or FreezeAssets (Decision 14).
// Only gh-backend may read the contact function configuration: its Environment holds the addresses.
const describeStack = allow('cloudformation:DescribeStacks', stackArn);
const githubFrontend = [
  allow('s3:ListBucket', siteBucket(), ownAccount),
  allow('s3:PutObject', siteBucket('/*'), ownAccount),
  allow('s3:DeleteObject', siteBucket('/static/*'), ownAccount),
  // A Deny stays as broad as possible, so the media deny has no account condition. It names the
  // exact bucket too, so it holds even if SiteBucketPattern doesn't match SiteBucketName.
  {
    Effect: 'Deny',
    Action: ['s3:PutObject*', 's3:DeleteObject*'],
    Resource: [site('/assets/*'), siteBucket('/assets/*')],
  },
  allow(['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'], distribution),
  allow(['cloudfront:GetFunction', 'cloudfront:DescribeFunction'], spaRewrite),
  describeStack,
];
const githubBackend = [
  allow(
    [
      'lambda:GetFunction',
      'lambda:GetFunctionConfiguration',
      'lambda:UpdateFunctionCode',
      'lambda:PublishVersion',
      'lambda:GetAlias',
      'lambda:UpdateAlias',
      'lambda:InvokeFunction',
      'lambda:ListVersionsByFunction',
      // With GetDistribution: backend CD writes only once CloudFront calls the alias's URL.
      'lambda:GetFunctionUrlConfig',
    ],
    contactFunction,
  ),
  allow('cloudfront:GetDistribution', distribution),
  describeStack,
];
// I1b's deployment state, read-only. GetAlias returns the version, description and revision only.
const githubInfraPlan = [
  allow('sts:AssumeRole', roleArn(prepareRole)),
  allow(['cloudformation:DescribeStacks', 'cloudformation:DescribeStackResource'], stackArn),
  allow('lambda:GetAlias', contactFunction),
  allow('cloudfront:GetFunction', spaRewrite),
  allow('s3:GetObject', siteBucket('/_release/*'), ownAccount),
];
const githubInfraExecute = [allow('sts:AssumeRole', roleArn(executeRole))];
// The S3 backend: plan runs with -lock=false; apply also writes the state and its .tflock object.
const listState = allow('s3:ListBucket', stateBucket, {
  StringEquals: { 's3:prefix': 'cloudflare/terraform.tfstate' },
});
const terraformPlan = [listState, allow('s3:GetObject', stateKey)];
const terraformApply = [
  listState,
  allow(['s3:GetObject', 's3:PutObject'], stateKey),
  allow(['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], stateLock),
];
const pipelineRole = (Condition, name, env, file, statements) => ({
  Condition,
  ...role(
    'portfolio-${Qualifier}-' + name,
    [federatedTrust(env, file)],
    [policy('Deploy', statements)],
  ),
});
// The operator stays first; the chaining GitHub role is added only when GitHubDeploy is on.
const operatorTrust = (operatorArn, pipelineRoleName) =>
  assumeRole(
    {
      AWS: [
        ref(operatorArn),
        {
          'Fn::If': [
            'GitHubDeploy',
            { 'Fn::GetAtt': [pipelineRoleName, 'Arn'] },
            ref('AWS::NoValue'),
          ],
        },
      ],
    },
    noExternalId,
  );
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
// The two ACM validation CNAME tokens (the label before the first dot, without the leading
// underscore) of the site certificate's apex and www names. They pin the certificate validation
// record names the execution role may change; 'unused' is the inert default.
export const CERT_VALIDATION_TOKEN_PARAMETERS = ['CertValidationToken1', 'CertValidationToken2'];
const certValidationTokenParameters = CERT_VALIDATION_TOKEN_PARAMETERS;
const certValidationToken = stringParameter('[a-f0-9]{32}|unused', 'unused');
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
    ...Object.fromEntries(certValidationTokenParameters.map((name) => [name, certValidationToken])),
    FreezeAssets: { Type: 'String', AllowedValues: ['true', 'false'], Default: 'false' },
    // GitHub deployment (F1): the repo's immutable OIDC sub_claim_prefix, read from
    // `gh api repos/<owner>/<repo>/actions/oidc/customization/sub`, never typed by hand.
    GitHubSubjectPrefix: stringParameter(
      'repo:[A-Za-z0-9-]+@[0-9]+/[A-Za-z0-9._-]+@[0-9]+|unused',
      'unused',
    ),
    GitHubRepository: stringParameter('[A-Za-z0-9-]+/[A-Za-z0-9._-]+|unused', 'unused'),
    // The site bucket's physical name: the GitHub roles' only site grant (L-01). No wildcard, and
    // only a stack site bucket's generated name; GitHubDeployInputs rejects the default.
    SiteBucketName: {
      ...stringParameter('[a-z0-9][a-z0-9-]*-sitesitebucket[a-z0-9-]*[a-z0-9]|unused', 'unused'),
      MaxLength: 63,
    },
    CreateGitHubOidcProvider: {
      Type: 'String',
      AllowedValues: ['true', 'false'],
      Default: 'false',
    },
    TerraformState: { Type: 'String', AllowedValues: ['true', 'false'], Default: 'false' },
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
    CertValidationTokens: {
      RuleCondition: { 'Fn::Not': [{ 'Fn::Equals': [ref('DomainName'), 'unused.invalid'] }] },
      Assertions: certValidationTokenParameters.map((name) => ({
        Assert: { 'Fn::Not': [{ 'Fn::Equals': [ref(name), 'unused'] }] },
        AssertDescription: `${name} must be an ACM validation record token of the site certificate.`,
      })),
    },
    GitHubDeployInputs: {
      RuleCondition: { 'Fn::Not': [{ 'Fn::Equals': [ref('GitHubSubjectPrefix'), 'unused'] }] },
      Assertions: [
        {
          Assert: { 'Fn::Not': [{ 'Fn::Equals': [ref('GitHubRepository'), 'unused'] }] },
          AssertDescription: 'Set GitHubRepository to owner/repo when GitHubSubjectPrefix is set.',
        },
        {
          Assert: { 'Fn::Not': [{ 'Fn::Equals': [ref('SiteBucketName'), 'unused'] }] },
          AssertDescription:
            "Set SiteBucketName to the site bucket's physical name when GitHubSubjectPrefix is set.",
        },
      ],
    },
    TerraformStateNeedsGitHub: {
      RuleCondition: { 'Fn::Equals': [ref('TerraformState'), 'true'] },
      Assertions: [
        {
          Assert: { 'Fn::Not': [{ 'Fn::Equals': [ref('GitHubSubjectPrefix'), 'unused'] }] },
          AssertDescription: 'Set GitHubSubjectPrefix when TerraformState is true.',
        },
      ],
    },
  },
  Conditions: {
    AssetsFrozen: { 'Fn::Equals': [ref('FreezeAssets'), 'true'] },
    GitHubDeploy: { 'Fn::Not': [{ 'Fn::Equals': [ref('GitHubSubjectPrefix'), 'unused'] }] },
    CreateGitHubOidc: {
      'Fn::And': [
        { Condition: 'GitHubDeploy' },
        { 'Fn::Equals': [ref('CreateGitHubOidcProvider'), 'true'] },
      ],
    },
    TerraformStateEnabled: {
      'Fn::And': [{ Condition: 'GitHubDeploy' }, { 'Fn::Equals': [ref('TerraformState'), 'true'] }],
    },
  },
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
      [operatorTrust('PrepareOperatorArn', 'GitHubInfraPlanRole')],
      [policy('Prepare', preparation)],
    ),
    ExecuteRole: role(
      executeRole,
      [operatorTrust('ExecuteOperatorArn', 'GitHubInfraExecuteRole')],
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
    // GitHub deployment roles (F1). Only an account without the provider sets
    // CreateGitHubOidcProvider=true.
    GitHubOidcProvider: {
      Type: 'AWS::IAM::OIDCProvider',
      Condition: 'CreateGitHubOidc',
      Properties: {
        Url: 'https://token.actions.githubusercontent.com',
        ClientIdList: ['sts.amazonaws.com'],
      },
    },
    GitHubFrontendRole: pipelineRole(
      'GitHubDeploy',
      'gh-frontend',
      'prod',
      'cd-frontend.yml',
      githubFrontend,
    ),
    GitHubBackendRole: pipelineRole(
      'GitHubDeploy',
      'gh-backend',
      'prod',
      'cd-backend.yml',
      githubBackend,
    ),
    GitHubInfraPlanRole: pipelineRole(
      'GitHubDeploy',
      'gh-infra-plan',
      'prod-plan',
      'cd-infra.yml',
      githubInfraPlan,
    ),
    GitHubInfraExecuteRole: pipelineRole(
      'GitHubDeploy',
      'gh-infra-execute',
      'prod',
      'cd-infra.yml',
      githubInfraExecute,
    ),
    // Terraform state for the Cloudflare component (K3).
    TerraformStateBucket: {
      Type: 'AWS::S3::Bucket',
      Condition: 'TerraformStateEnabled',
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        BucketName: sub(stateName),
        BucketEncryption: {
          ServerSideEncryptionConfiguration: [
            { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
          ],
        },
        VersioningConfiguration: { Status: 'Enabled' },
        LifecycleConfiguration: {
          Rules: [
            {
              Id: 'ExpireOldStateVersions',
              Status: 'Enabled',
              NoncurrentVersionExpiration: { NoncurrentDays: 90 },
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
    TerraformStateBucketPolicy: {
      Type: 'AWS::S3::BucketPolicy',
      Condition: 'TerraformStateEnabled',
      // Kept with the retained bucket, so the bucket never loses its SSL-only deny.
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        Bucket: ref('TerraformStateBucket'),
        PolicyDocument: document([
          {
            Effect: 'Deny',
            Principal: '*',
            Action: 's3:*',
            Resource: [stateBucket, arn('s3', stateName + '/*', '', '')],
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          },
        ]),
      },
    },
    GitHubTerraformPlanRole: pipelineRole(
      'TerraformStateEnabled',
      'gh-tf-plan',
      'cloudflare-plan',
      'terraform.yml',
      terraformPlan,
    ),
    GitHubTerraformApplyRole: pipelineRole(
      'TerraformStateEnabled',
      'gh-tf-apply',
      'cloudflare',
      'terraform.yml',
      terraformApply,
    ),
  },
  Outputs: {
    BucketName: { Value: ref('StagingBucket') },
    BootstrapVersion: { Value: BOOTSTRAP_VERSION },
    PrepareRoleArn: { Value: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] } },
    ExecuteRoleArn: { Value: { 'Fn::GetAtt': ['ExecuteRole', 'Arn'] } },
    TerraformStateBucketName: {
      Condition: 'TerraformStateEnabled',
      Value: ref('TerraformStateBucket'),
    },
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node toolkit.mjs <output-template.json>');
  writeFileSync(process.argv[2], JSON.stringify(toolkit, null, 2) + '\n');
}
