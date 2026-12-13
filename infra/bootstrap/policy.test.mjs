import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CDK_CLI_VERSION } from '../../scripts/prepare-release.mjs';
import { dkimTokenOverrides, readCdkJson } from './dkim-token-overrides.mjs';
import * as toolkitTemplate from './toolkit.mjs';

const { toolkit } = toolkitTemplate;
const resources = toolkit.Resources;
const statements = (role) =>
  resources[role].Properties.Policies.flatMap((policy) => policy.PolicyDocument.Statement);
const actions = (role) => statements(role).flatMap((statement) => statement.Action);
/** A role's inline statements as one policy document. */
const roleDocument = (role) => ({ Version: '2012-10-17', Statement: statements(role) });
const siteEdgeStatements = () =>
  resources.SiteEdgeProvisioningPolicy?.Properties.PolicyDocument.Statement ?? [];
const principal = (role) =>
  resources[role].Properties.AssumeRolePolicyDocument.Statement[0].Principal;

test('the toolkit has no legacy HTTP API parameter or permissions', () => {
  assert.ok(!Object.hasOwn(toolkit.Parameters, 'LegacyHttpApiId'));
  assert.doesNotMatch(JSON.stringify(toolkit), /LegacyHttpApiId|"apigateway:/i);
});

test('every template reference names a declared parameter, resource or pseudo parameter', () => {
  const names = new Set([...Object.keys(toolkit.Parameters), ...Object.keys(resources)]);
  function checkName(name) {
    assert.ok(names.has(name) || name.startsWith('AWS::'), `Unknown template reference: ${name}`);
  }

  function checkReferences(value) {
    if (typeof value !== 'object' || value === null) return;
    if (value.Ref) checkName(value.Ref);
    if (value['Fn::Sub']) {
      const [template, substitutions = {}] = [value['Fn::Sub']].flat();
      for (const [, name] of template.matchAll(/\$\{([^}!]+)\}/g)) {
        if (!Object.hasOwn(substitutions, name)) checkName(name.split('.')[0]);
      }
    }
    for (const child of Object.values(value)) checkReferences(child);
  }

  checkReferences(toolkit);
});

test('production resource IDs cannot be wildcards unless explicitly allowed', () => {
  const ids = [
    'DistributionId',
    'OriginRequestPolicyId',
    'SiteOacId',
    'ContactOacId',
    'CertificateId',
    'ResponseHeadersPolicyId',
    'LogDeliveryId',
  ];
  assert.deepEqual(toolkit.Parameters.AllowWildcardIds, {
    Type: 'String',
    AllowedValues: ['true', 'false'],
    Default: 'false',
  });
  const rule = toolkit.Rules.NarrowResourceIds;
  assert.deepEqual(rule.RuleCondition, { 'Fn::Equals': [{ Ref: 'AllowWildcardIds' }, 'false'] });
  assert.deepEqual(
    rule.Assertions.map(({ Assert }) => Assert),
    ids.map((id) => ({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: id }, '*'] }] })),
  );
  for (const id of ids) assert.ok(!Object.hasOwn(toolkit.Parameters[id], 'Default'), id);
  assert.deepEqual(
    toolkit.Rules.SeparateOperators.Assertions.map(({ Assert }) => Assert),
    [
      {
        'Fn::Not': [
          { 'Fn::Equals': [{ Ref: 'PrepareOperatorArn' }, { Ref: 'ExecuteOperatorArn' }] },
        ],
      },
    ],
  );
});

test('CloudFront and ACM management is scoped to the ID parameters', () => {
  const execution = statements('CloudFormationExecutionRole');
  const grants = [...execution, ...siteEdgeStatements()];
  const cloudFront = 'arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:';
  const distribution = cloudFront + 'distribution/${DistributionId}';
  for (const [sid, arns] of Object.entries({
    Distribution: [distribution],
    OriginRequestPolicy: [cloudFront + 'origin-request-policy/${OriginRequestPolicyId}'],
    OriginAccessControls: [
      cloudFront + 'origin-access-control/${SiteOacId}',
      cloudFront + 'origin-access-control/${ContactOacId}',
    ],
    ManageCertificate: [
      'arn:${AWS::Partition}:acm:${AWS::Region}:${AWS::AccountId}:certificate/${CertificateId}',
    ],
    SiteHeadersPolicy: [cloudFront + 'response-headers-policy/${ResponseHeadersPolicyId}'],
  })) {
    const grant = grants.find((statement) => statement.Sid === sid);
    assert.deepEqual(
      [grant.Resource].flat().map((resource) => resource['Fn::Sub']),
      arns,
      sid,
    );
  }
  const invalidate = resources.WorkloadBoundary.Properties.PolicyDocument.Statement.find(
    ({ Action }) => [Action].flat().includes('cloudfront:CreateInvalidation'),
  );
  assert.deepEqual(invalidate.Resource, { 'Fn::Sub': distribution });
  assert.deepEqual(
    execution
      .filter(({ Resource }) => [Resource].flat().includes('*'))
      .map(({ Sid }) => Sid)
      .toSorted(),
    ['CreateCloudFrontResources', 'FindLogGroups', 'RequestCertificate'],
  );
});

test('separates prepare, execute and file publisher trust and permissions', () => {
  // Each toolkit role keeps its operator first; the pipeline principal is conditional (F1).
  assert.deepEqual(principal('PrepareRole').AWS[0], { Ref: 'PrepareOperatorArn' });
  assert.deepEqual(principal('ExecuteRole').AWS[0], { Ref: 'ExecuteOperatorArn' });
  assert.deepEqual(principal('FilePublishingRole'), {
    AWS: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] },
  });
  assert.deepEqual(principal('CloudFormationExecutionRole'), {
    Service: 'cloudformation.amazonaws.com',
  });
  assert.ok(actions('PrepareRole').includes('cloudformation:CreateChangeSet'));
  // On updates CDK deletes its earlier change sets before creating a new one.
  assert.ok(actions('PrepareRole').includes('cloudformation:DeleteChangeSet'));
  for (const action of ['ExecuteChangeSet', 'CreateStack', 'UpdateStack']) {
    assert.ok(!actions('PrepareRole').includes('cloudformation:' + action));
  }
  for (const role of ['PrepareRole', 'ExecuteRole']) {
    for (const action of [
      'DeleteStack',
      'RollbackStack',
      'ContinueUpdateRollback',
      'UpdateTerminationProtection',
      'CreateStackRefactor',
      'ExecuteStackRefactor',
    ]) {
      assert.ok(!actions(role).includes('cloudformation:' + action), `${role}: ${action}`);
    }
  }
  const readVersion = statements('PrepareRole').find(({ Action }) =>
    [Action].flat().includes('ssm:GetParameter'),
  );
  assert.deepEqual(readVersion.Action, ['ssm:GetParameter', 'ssm:GetParameters']);
  assert.deepEqual(readVersion.Resource, {
    'Fn::Sub':
      'arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:parameter/cdk-bootstrap/${Qualifier}/version',
  });
  assert.ok(actions('ExecuteRole').includes('cloudformation:ExecuteChangeSet'));
  for (const action of [
    'cloudformation:CreateChangeSet',
    's3:PutObject',
    's3:PutBucketPolicy',
    's3:DeleteBucketPolicy',
    'iam:PassRole',
    'sts:AssumeRole',
  ]) {
    assert.ok(!actions('ExecuteRole').includes(action), action);
  }
  // The pipeline execute job runs release:verify with the freeze required (Decision 14): it reads
  // the staged assets and the staging bucket policy, and can change neither.
  for (const action of ['s3:GetObject', 's3:GetBucketPolicy']) {
    assert.ok(actions('ExecuteRole').includes(action), action);
  }
  assert.ok(actions('FilePublishingRole').includes('s3:PutObject'));
  assert.ok(!actions('FilePublishingRole').includes('s3:DeleteObject'));
});

test('publishes the bootstrap version of the pinned CDK CLI standard template', () => {
  const infra = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(infra.devDependencies['aws-cdk'], CDK_CLI_VERSION);
  const cli = fileURLToPath(new URL('../node_modules/aws-cdk/bin/cdk', import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), 'portfolio-bootstrap-'));
  let standardTemplate;
  try {
    standardTemplate = execFileSync(
      process.execPath,
      [cli, 'bootstrap', '--show-template', '--no-notices'],
      {
        cwd,
        env: {
          ...process.env,
          AWS_CONFIG_FILE: devNull,
          AWS_SHARED_CREDENTIALS_FILE: devNull,
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_PROFILE: '',
        },
        encoding: 'utf8',
      },
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  const version = standardTemplate.match(/CdkBootstrapVersion:[\s\S]*?Value: "(\d+)"/)?.[1];
  assert.ok(version, 'standard toolkit template has a bootstrap version');
  assert.equal(resources.BootstrapVersion.Properties.Value, version);
  assert.equal(toolkitTemplate.BOOTSTRAP_VERSION, version);
  assert.equal(toolkit.Outputs.BootstrapVersion.Value, version);
});

test('declares a custom bootstrap variant so cdk bootstrap will not overwrite it', () => {
  const variant = 'Portfolio: prepare/execute split with scoped execution policy';
  assert.deepEqual(toolkit.Parameters.BootstrapVariant, {
    Type: 'String',
    Default: variant,
    AllowedValues: [variant],
  });
  assert.notEqual(variant, 'AWS CDK: Default Resources');
});

test('every human or CDK assumed role rejects external IDs', () => {
  for (const role of ['PrepareRole', 'ExecuteRole', 'FilePublishingRole']) {
    assert.deepEqual(resources[role].Properties.AssumeRolePolicyDocument.Statement[0].Condition, {
      Null: { 'sts:ExternalId': 'true' },
    });
  }
  assert.deepEqual(
    resources.CloudFormationExecutionRole.Properties.AssumeRolePolicyDocument.Statement,
    [
      {
        Effect: 'Allow',
        Principal: { Service: 'cloudformation.amazonaws.com' },
        Action: 'sts:AssumeRole',
      },
    ],
  );
});

test('the file publishing role lets only the prepare role tag its session', () => {
  const trust = resources.FilePublishingRole.Properties.AssumeRolePolicyDocument.Statement;
  assert.deepEqual(
    trust.map(({ Action }) => Action),
    ['sts:AssumeRole', 'sts:TagSession'],
  );
  for (const statement of trust) {
    assert.deepEqual(statement.Principal, { AWS: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] } });
  }
});

test('asset bucket access is limited to buckets this account owns', () => {
  for (const policy of [
    statements('PrepareRole'),
    statements('ExecuteRole'),
    statements('FilePublishingRole'),
    resources.WorkloadBoundary.Properties.PolicyDocument.Statement,
    statements('CloudFormationExecutionRole'),
  ]) {
    const assets = policy.filter(({ Resource }) =>
      [Resource].flat().some((value) => value['Fn::Sub']?.includes('cdk-${Qualifier}-assets-')),
    );
    assert.ok(assets.length > 0, 'expected asset bucket grants');
    for (const statement of assets) {
      assert.deepEqual(statement.Condition?.StringEquals?.['aws:ResourceAccount'], {
        Ref: 'AWS::AccountId',
      });
    }
  }
});

test('the staging bucket expires old versions and incomplete uploads like the standard template', () => {
  assert.deepEqual(resources.StagingBucket.Properties.LifecycleConfiguration?.Rules, [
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
  ]);
});

test('both operator roles can read early-validation events for the app stack only', () => {
  for (const role of ['PrepareRole', 'ExecuteRole']) {
    const [events, ...others] = statements(role).filter(({ Action }) =>
      [Action].flat().includes('cloudformation:DescribeEvents'),
    );
    assert.ok(events, role);
    assert.deepEqual(events.Resource, {
      'Fn::Sub':
        'arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:stack/${AppStackName}/*',
    });
    assert.equal(others.length, 0, role);
    assert.ok(!actions(role).includes('cloudformation:GetHookResult'), role);
  }
});

test('allows the asset bucket to be frozen before change-set review', () => {
  const bucketStatements = resources.StagingBucketPolicy.Properties.PolicyDocument.Statement;
  const [, frozen] = bucketStatements.find((statement) => statement['Fn::If'])['Fn::If'];
  assert.equal(frozen.Effect, 'Deny');
  assert.equal(frozen.Principal, '*');
  assert.ok(frozen.Action.includes('s3:PutObject*'));
  assert.ok(frozen.Action.includes('s3:DeleteObject*'));
  assert.equal(resources.StagingBucket.Properties.VersioningConfiguration.Status, 'Enabled');
});

test('the stack execution role creates only bounded workload roles and has no admin attachment', () => {
  const execution = statements('CloudFormationExecutionRole');
  assert.ok(!resources.CloudFormationExecutionRole.Properties.ManagedPolicyArns);
  for (const statement of execution) {
    assert.ok(![statement.Action].flat().includes('*'));
  }
  const createsRole = execution.find((statement) => statement.Sid === 'BoundedWorkloadRoles');
  assert.ok(createsRole.Action.includes('iam:CreateRole'));
  assert.ok(
    createsRole.Condition.StringEquals['iam:PermissionsBoundary']['Fn::Sub'].endsWith(
      'policy/portfolio-${Qualifier}-workload-boundary',
    ),
  );
  assert.ok(!actions('CloudFormationExecutionRole').includes('iam:DeleteRolePermissionsBoundary'));
});

test('the stack execution role can resolve only its own bootstrap version parameter', () => {
  // CloudFormation resolves the template's BootstrapVersion SSM parameter with the stack role
  // while it creates a change set.
  const statement = statements('CloudFormationExecutionRole').find((candidate) =>
    [candidate.Action].flat().includes('ssm:GetParameters'),
  );
  assert.ok(statement, 'ssm:GetParameters is required to create change sets');
  assert.deepEqual([statement.Action].flat(), ['ssm:GetParameters']);
  assert.equal(
    statement.Resource['Fn::Sub'],
    'arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:parameter/cdk-bootstrap/${Qualifier}/version',
  );
});

test('the execution role can manage the contact alias and versions', () => {
  // F0's handler union for AWS::Lambda::Function, Version, Alias, Url and Permission, without the
  // provisioned-concurrency, scaling, runtime-management and CodeDeploy actions: the stack sets
  // none of those properties. A Version's delete calls DeleteFunction on its qualified ARN, which
  // the same ${AppStackName}-* pattern covers.
  const execution = statements('CloudFormationExecutionRole');
  const functions = execution.find((statement) => statement.Sid === 'ContactFunctions');
  assert.ok(functions, 'ContactFunctions');
  assert.deepEqual([functions.Action].flat().toSorted(), [
    'lambda:AddPermission',
    'lambda:CreateAlias',
    'lambda:CreateFunction',
    'lambda:CreateFunctionUrlConfig',
    'lambda:DeleteAlias',
    'lambda:DeleteFunction',
    'lambda:DeleteFunctionConcurrency',
    'lambda:DeleteFunctionUrlConfig',
    'lambda:GetAlias',
    'lambda:GetFunction',
    'lambda:GetFunctionConcurrency',
    'lambda:GetFunctionConfiguration',
    'lambda:GetFunctionUrlConfig',
    'lambda:GetPolicy',
    'lambda:ListTags',
    'lambda:ListVersionsByFunction',
    'lambda:PublishVersion',
    'lambda:PutFunctionConcurrency',
    'lambda:RemovePermission',
    'lambda:TagResource',
    'lambda:UntagResource',
    'lambda:UpdateAlias',
    'lambda:UpdateFunctionCode',
    'lambda:UpdateFunctionConfiguration',
    'lambda:UpdateFunctionUrlConfig',
  ]);
  assert.equal(
    functions.Resource['Fn::Sub'],
    'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:${AppStackName}-*',
  );
  // No other statement grants these Lambda actions.
  const others = execution
    .filter((statement) => statement !== functions)
    .flatMap((statement) => [statement.Action].flat());
  assert.ok(!others.some((action) => action.startsWith('lambda:')), others.join(', '));
});

test('the execution role has no BucketDeployment permissions', () => {
  // Frontend CD uploads the site (G3), so the stack has no BucketDeployment provider to invoke and
  // no Lambda layers to publish. The G1 release removed both from the live stack.
  const execution = statements('CloudFormationExecutionRole');
  const text = JSON.stringify(execution);
  for (const sid of ['InvokeDeploymentProvider', 'DeploymentLayers']) {
    assert.ok(!execution.some((statement) => statement.Sid === sid), sid);
  }
  for (const fragment of ['CustomCDKBucketDeploy', 'AwsCliLayer', ':layer:']) {
    assert.ok(!text.includes(fragment), fragment);
  }
  const granted = execution.flatMap((statement) => [statement.Action].flat());
  for (const action of [
    'lambda:InvokeFunction',
    'lambda:PublishLayerVersion',
    'lambda:GetLayerVersion',
    'lambda:DeleteLayerVersion',
    'lambda:ListLayerVersions',
  ]) {
    assert.ok(!granted.includes(action), action);
  }
});

test('viewer functions and the web ACL are scoped to the explicit <stack>- names', () => {
  const execution = statements('CloudFormationExecutionRole');
  const resource = (sid) =>
    [execution.find((statement) => statement.Sid === sid).Resource]
      .flat()
      .map((value) => value['Fn::Sub']);
  assert.ok(resource('ViewerFunctions').some((arn) => arn.endsWith(':function/${AppStackName}-*')));
  assert.ok(
    resource('ContactWebAcl').every((arn) => arn.endsWith(':global/webacl/${AppStackName}-*/*')),
  );
});

// The exact set ContactService creates. Configuration sets share an account-wide namespace, so a
// <stack>-* prefix could reach sets other workloads own.
const contactMailSet =
  'arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:configuration-set/${AppStackName}-contact-mail';

test('the workload boundary allows SendEmail through the stack configuration set only', () => {
  const send = resources.WorkloadBoundary.Properties.PolicyDocument.Statement.find(
    (statement) => statement.Action === 'ses:SendEmail',
  );
  assert.deepEqual(
    [send.Resource].flat().map((value) => value['Fn::Sub']),
    ['arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:identity/*', contactMailSet],
  );
  assert.deepEqual(send.Condition, {
    StringEquals: { 'ses:FromAddress': { Ref: 'SenderEmail' } },
    'ForAllValues:StringEquals': { 'ses:Recipients': { Ref: 'OwnerEmail' } },
    Null: { 'ses:Recipients': 'false' },
  });
});

test('the stack execution role manages only the stack contact configuration set', () => {
  // The union of the AWS::SES::ConfigurationSet create, read, update and delete handler permissions.
  const execution = statements('CloudFormationExecutionRole');
  const sets = execution.find((statement) => statement.Sid === 'ContactConfigurationSet');
  assert.ok(sets, 'ContactConfigurationSet statement is required');
  // Update and rollback need every Put*Options action, even ones this stack does not set today.
  assert.deepEqual(sets.Action.toSorted(), [
    'ses:CreateConfigurationSet',
    'ses:DeleteConfigurationSet',
    'ses:DescribeConfigurationSet',
    'ses:GetConfigurationSet',
    'ses:PutConfigurationSetArchivingOptions',
    'ses:PutConfigurationSetDeliveryOptions',
    'ses:PutConfigurationSetReputationOptions',
    'ses:PutConfigurationSetSendingOptions',
    'ses:PutConfigurationSetSuppressionOptions',
    'ses:PutConfigurationSetTrackingOptions',
    'ses:PutConfigurationSetVdmOptions',
    'ses:TagResource',
    'ses:UntagResource',
  ]);
  assert.ok(sets.Action.every((action) => !action.includes('*')));
  assert.deepEqual(
    [sets.Resource].flat().map((value) => value['Fn::Sub']),
    [contactMailSet],
  );
  const others = execution.filter((statement) => statement !== sets);
  assert.ok(
    !others.some((statement) =>
      [statement.Action].flat().some((action) => /^ses:.*ConfigurationSet/.test(action)),
    ),
  );
});

const alarmStatements =
  resources.AlarmProvisioningPolicy?.Properties.PolicyDocument.Statement ?? [];

function assertExecutionGrant(sid, allowedActions, arns) {
  const inline = statements('CloudFormationExecutionRole');
  const grant = alarmStatements.find((statement) => statement.Sid === sid);
  assert.ok(grant, `${sid} statement is required`);
  assert.equal(grant.Effect, 'Allow');
  assert.deepEqual([grant.Action].flat().toSorted(), allowedActions);
  assert.deepEqual(
    [grant.Resource].flat().map((resource) => resource['Fn::Sub']),
    arns,
  );
  assert.ok(
    [...inline, ...alarmStatements]
      .filter((statement) => statement !== grant)
      .every((statement) =>
        [statement.Action].flat().every((action) => !allowedActions.includes(action)),
      ),
  );
}

test('attaches only the four scoped alarm grants to the CloudFormation execution role', () => {
  const policy = resources.AlarmProvisioningPolicy;
  assert.equal(policy?.Type, 'AWS::IAM::ManagedPolicy');
  assert.deepEqual(policy.Properties.Roles, [{ Ref: 'CloudFormationExecutionRole' }]);
  assert.equal(policy.Properties.Users, undefined);
  assert.equal(policy.Properties.Groups, undefined);
  assert.deepEqual(alarmStatements.map((statement) => statement.Sid).toSorted(), [
    'AlarmTopic',
    'ContactConfigurationSetEvents',
    'ContactMetricFilters',
    'OperationalAlarms',
  ]);
});

test('the resolved alarm policy stays within the independent managed IAM policy size limit', () => {
  const values = {
    'AWS::Partition': 'aws',
    'AWS::Region': 'us-east-1',
    'AWS::AccountId': '123456789012',
    AppStackName: 'PortfolioSecurityValidationStack',
  };
  const document = resources.AlarmProvisioningPolicy?.Properties.PolicyDocument;
  assert.ok(document, 'alarm permissions must have their own IAM policy');
  const resolved = JSON.stringify(
    document,
    (key, value) =>
      value?.['Fn::Sub']?.replace(/\$\{([^}]+)\}/g, (_, name) => {
        assert.ok(Object.hasOwn(values, name), `Missing policy test value: ${name}`);
        return values[name];
      }) ?? value,
  );
  assert.ok(resolved.length <= 6144, `Managed policy rendered to ${resolved.length} characters`);
});

test('the stack execution role manages only the alarm topic and its subscriptions', () => {
  const topic = 'arn:${AWS::Partition}:sns:${AWS::Region}:${AWS::AccountId}:${AppStackName}-alarms';
  assertExecutionGrant(
    'AlarmTopic',
    [
      'sns:CreateTopic',
      'sns:DeleteTopic',
      'sns:GetDataProtectionPolicy',
      'sns:GetSubscriptionAttributes',
      'sns:GetTopicAttributes',
      'sns:ListSubscriptionsByTopic',
      'sns:ListTagsForResource',
      'sns:PutDataProtectionPolicy',
      'sns:SetSubscriptionAttributes',
      'sns:SetTopicAttributes',
      'sns:Subscribe',
      'sns:TagResource',
      'sns:Unsubscribe',
      'sns:UntagResource',
    ],
    [topic, topic + ':*'],
  );
});

test('the stack execution role manages only stack-prefixed metric alarms', () => {
  assertExecutionGrant(
    'OperationalAlarms',
    [
      'cloudwatch:DeleteAlarms',
      'cloudwatch:DescribeAlarms',
      'cloudwatch:ListTagsForResource',
      'cloudwatch:PutMetricAlarm',
      'cloudwatch:TagResource',
      'cloudwatch:UntagResource',
    ],
    ['arn:${AWS::Partition}:cloudwatch:${AWS::Region}:${AWS::AccountId}:alarm:${AppStackName}-*'],
  );
});

test('the stack execution role manages event destinations only on its contact configuration set', () => {
  assertExecutionGrant(
    'ContactConfigurationSetEvents',
    [
      'ses:CreateConfigurationSetEventDestination',
      'ses:DeleteConfigurationSetEventDestination',
      'ses:GetConfigurationSetEventDestinations',
      'ses:UpdateConfigurationSetEventDestination',
    ],
    [contactMailSet],
  );
});

test('the stack execution role manages metric filters only in its own log groups', () => {
  const logGroup =
    'arn:${AWS::Partition}:logs:${AWS::Region}:${AWS::AccountId}:log-group:${AppStackName}-*';
  assertExecutionGrant(
    'ContactMetricFilters',
    ['logs:DeleteMetricFilter', 'logs:DescribeMetricFilters', 'logs:PutMetricFilter'],
    [logGroup, logGroup + ':*'],
  );
});

test('alarm provisioning adds no workload or role-passing permissions', () => {
  const execution = [...statements('CloudFormationExecutionRole'), ...alarmStatements];
  assert.deepEqual(
    execution
      .filter((statement) =>
        [statement.Action]
          .flat()
          .some((action) => /^iam:(GetRole|PassRole|CreateServiceLinkedRole)$/.test(action)),
      )
      .map((statement) => statement.Sid),
    ['WorkloadRolePolicies', 'PassWorkloadRolesOnlyToLambda'],
  );
  const passRole = execution.find((statement) => statement.Sid === 'PassWorkloadRolesOnlyToLambda');
  assert.deepEqual(passRole.Condition, {
    StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' },
  });
  const boundary = resources.WorkloadBoundary.Properties.PolicyDocument.Statement;
  assert.ok(
    boundary.every((statement) =>
      [statement.Action]
        .flat()
        .every(
          (action) =>
            !/^(sns:|cloudwatch:|logs:.*MetricFilter|ses:.*EventDestination)/.test(action),
        ),
    ),
  );
});

const mailPolicy = resources.MailDomainProvisioningPolicy;
const mailStatements = mailPolicy?.Properties.PolicyDocument.Statement ?? [];
const domainIdentity =
  'arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:identity/${DomainName}';
const dkimTokenParameters = ['DkimToken1', 'DkimToken2', 'DkimToken3'];
const dkimTokens = ['a'.repeat(31) + '1', 'b'.repeat(31) + '2', 'c'.repeat(31) + '3'];
const certTokenParameters = ['CertValidationToken1', 'CertValidationToken2'];
const certTokens = ['d'.repeat(31) + '1', 'e'.repeat(31) + '2'];
const mailValues = {
  DomainName: 'example.com',
  ...Object.fromEntries(certTokenParameters.map((name, index) => [name, certTokens[index]])),
  ...Object.fromEntries(dkimTokenParameters.map((name, index) => [name, dkimTokens[index]])),
};
// Evaluates the Fn::Equals, Fn::Not, Fn::And and Ref forms the toolkit's rules use.
const evaluate = (expression, values) => {
  if (typeof expression === 'string') return expression;
  if (expression.Ref) {
    assert.ok(Object.hasOwn(values, expression.Ref), `Missing rule test value: ${expression.Ref}`);
    return values[expression.Ref];
  }
  if (expression['Fn::Equals']) {
    const [left, right] = expression['Fn::Equals'].map((value) => evaluate(value, values));
    return left === right;
  }
  if (expression['Fn::Not']) return !evaluate(expression['Fn::Not'][0], values);
  if (expression['Fn::And']) return expression['Fn::And'].every((value) => evaluate(value, values));
  throw new Error(`Unsupported rule expression: ${JSON.stringify(expression)}`);
};
const failedAssertions = (rule, values) =>
  rule.RuleCondition && !evaluate(rule.RuleCondition, values)
    ? []
    : rule.Assertions.filter(({ Assert }) => !evaluate(Assert, values));

test('the mail-domain policy is a separate managed policy on the execution role', () => {
  assert.ok(mailPolicy, 'MailDomainProvisioningPolicy is required');
  assert.equal(mailPolicy.Type, 'AWS::IAM::ManagedPolicy');
  assert.deepEqual(mailPolicy.Properties.ManagedPolicyName, {
    'Fn::Sub': 'portfolio-${Qualifier}-mail-domain-${AWS::Region}',
  });
  assert.deepEqual(mailPolicy.Properties.Roles, [{ Ref: 'CloudFormationExecutionRole' }]);
  assert.deepEqual(
    mailStatements.map((statement) => statement.Sid),
    [
      'ContactDomainIdentity',
      'MailDkimRecords',
      'MailFromRecords',
      'DmarcRecord',
      'FindHostedZonesForRecordImport',
    ],
  );
  // The inline application policy is close to IAM's 10,240-character aggregate limit.
  const inline = JSON.stringify(statements('CloudFormationExecutionRole'));
  for (const fragment of ['identity/${DomainName}', '_domainkey', 'mail.${DomainName}', '_dmarc']) {
    assert.ok(!inline.includes(fragment), fragment);
  }
});

test('the stack execution role reads and updates only the domain SES identity', () => {
  // The union of the AWS::SES::EmailIdentity read and update handler permissions. The identity is
  // imported with DeletionPolicy Retain, so CloudFormation never creates or deletes it.
  const identity = mailStatements.find((statement) => statement.Sid === 'ContactDomainIdentity');
  assert.ok(identity, 'ContactDomainIdentity statement is required');
  assert.equal(identity.Effect, 'Allow');
  assert.deepEqual(identity.Action.toSorted(), [
    'ses:GetEmailIdentity',
    'ses:ListTagsForResource',
    'ses:PutEmailIdentityConfigurationSetAttributes',
    'ses:PutEmailIdentityDkimAttributes',
    'ses:PutEmailIdentityDkimSigningAttributes',
    'ses:PutEmailIdentityFeedbackAttributes',
    'ses:PutEmailIdentityMailFromAttributes',
    'ses:TagResource',
    'ses:UntagResource',
  ]);
  assert.ok(identity.Action.every((action) => !action.includes('*')));
  assert.deepEqual(
    [identity.Resource].flat().map((value) => value['Fn::Sub']),
    [domainIdentity],
  );
  const everyExecutionStatement = [
    ...statements('CloudFormationExecutionRole'),
    ...alarmStatements,
    ...mailStatements,
  ];
  assert.ok(
    !everyExecutionStatement.some(
      (statement) =>
        [statement.Action]
          .flat()
          .some((action) => /^ses:(Create|Delete)EmailIdentity$/.test(action)) &&
        [statement.Resource].flat().some((value) => value?.['Fn::Sub'] === domainIdentity),
    ),
  );
});

const resolveMailName = (value, values = mailValues) =>
  (typeof value === 'string' ? value : (value['Fn::Sub'] ?? `\${${value.Ref}}`)).replace(
    /\$\{(DomainName|DkimToken[1-3]|CertValidationToken[12])\}/g,
    (_, name) => values[name],
  );

const recordChangeStatements = (list) =>
  list.filter((statement) =>
    [statement.Action].flat().includes('route53:ChangeResourceRecordSets'),
  );

/**
 * Whether any of `recordStatements` allows changing the record `name` of `type`, with the
 * parameters taken from `values`. Route 53's normalized names carry no trailing dot.
 */
const recordChangeAllowed =
  (recordStatements, values = mailValues) =>
  (name, type) =>
    recordStatements.some((statement) => {
      const names = statement.Condition['ForAllValues:StringLike'][
        'route53:ChangeResourceRecordSetsNormalizedRecordNames'
      ].map((value) => resolveMailName(value, values));
      const types =
        statement.Condition['ForAllValues:StringEquals'][
          'route53:ChangeResourceRecordSetsRecordTypes'
        ];
      return (
        names.some((pattern) =>
          new RegExp('^' + pattern.replaceAll('.', '\\.').replaceAll('*', '.*') + '$').test(
            name.replace(/\.$/, ''),
          ),
        ) && types.includes(type)
      );
    });

test('Route 53 changes are limited to the site, certificate-validation and mail names and types', () => {
  const allowed = recordChangeAllowed(
    recordChangeStatements([
      ...statements('CloudFormationExecutionRole'),
      ...alarmStatements,
      ...mailStatements,
    ]),
  );
  for (const [name, type] of [
    ...dkimTokens.map((token) => [`${token}._domainkey.example.com`, 'CNAME']),
    ['mail.example.com', 'MX'],
    ['mail.example.com', 'TXT'],
    ['_dmarc.example.com', 'TXT'],
    ['example.com', 'A'],
    ['www.example.com', 'AAAA'],
    [`_${certTokens[0]}.example.com`, 'CNAME'],
    [`_${certTokens[1]}.www.example.com`, 'CNAME'],
  ]) {
    assert.ok(allowed(name, type), `${name} ${type} must be allowed`);
  }
  for (const [name, type] of [
    ['_x.example.com', 'CNAME'],
    ['_x._domainkey.example.com', 'CNAME'],
    [`_${certTokens[0]}._domainkey.example.com`, 'CNAME'],
    [`_${certTokens[1]}.example.com`, 'CNAME'],
    ['www.example.com', 'TXT'],
    // Step W withdrew the apex TXT grant once the stack's `v=spf1 -all` record existed.
    ['example.com', 'TXT'],
    ['example.com', 'MX'],
    ['example.com', 'CNAME'],
    ['www.example.com', 'CNAME'],
    [`_${certTokens[0]}.example.com`, 'A'],
    [`_${certTokens[1]}.www.example.com`, 'AAAA'],
    ['www.example.com', 'MX'],
    ['mail.example.com', 'CNAME'],
    [`${dkimTokens[0]}._domainkey.example.com`, 'TXT'],
    ['other._domainkey.example.com', 'CNAME'],
    ['*._domainkey.example.com', 'CNAME'],
    [`x.${dkimTokens[0]}._domainkey.example.com`, 'CNAME'],
    [`${dkimTokens[0]}._domainkey.other.example.com`, 'CNAME'],
    ['other.example.com', 'TXT'],
  ]) {
    assert.ok(!allowed(name, type), `${name} ${type} must be denied`);
  }
});

test('the mail-domain policy alone grants no TXT change at the apex', () => {
  // The stack retains its apex SPF record (RetainExceptOnCreate / Retain), so later updates make
  // no Route 53 call for it. Changing it needs the grant re-added by a reviewed toolkit update.
  const allowed = recordChangeAllowed(recordChangeStatements(mailStatements), {
    ...mailValues,
    DomainName: 'iwamototech.ca',
  });
  assert.ok(!allowed('iwamototech.ca.', 'TXT'), 'iwamototech.ca. TXT must be denied');
  assert.ok(allowed('_dmarc.iwamototech.ca.', 'TXT'), '_dmarc.iwamototech.ca. TXT stays allowed');
  assert.ok(!mailStatements.some((statement) => statement.Sid === 'ApexSpfRecord'));
});

test('the resolved mail-domain policy stays within the managed policy size limit', () => {
  const values = {
    'AWS::Partition': 'aws',
    'AWS::Region': 'us-east-1',
    'AWS::AccountId': '123456789012',
    DomainName: 'iwamototech.ca',
    HostedZoneId: 'Z0123456789ABCDEFGHIJ',
    DkimToken1: 'p2n5nimbwfxokkcwqvvqz2fpka5osr3t',
    DkimToken2: 'onbjsy2ipyzjkcvvqv4l3nw3n7aqyet3',
    DkimToken3: '2kyhtfs3lgjq6yl4baio2ksxpe7xs23q',
  };
  const document = mailPolicy?.Properties.PolicyDocument;
  assert.ok(document, 'mail-domain permissions must have their own IAM policy');
  const resolved = JSON.stringify(
    document,
    (key, value) =>
      value?.['Fn::Sub']?.replace(/\$\{([^}]+)\}/g, (_, name) => {
        assert.ok(Object.hasOwn(values, name), `Missing policy test value: ${name}`);
        return values[name];
      }) ?? value,
  );
  assert.ok(resolved.length <= 6144, `Managed policy rendered to ${resolved.length} characters`);
});

test('the stack execution role can read the mail records it imports', () => {
  // The AWS::Route53::RecordSet read handler (used by import and drift detection) needs
  // route53:ListHostedZones, route53:GetHostedZone and route53:ListResourceRecordSets.
  // ListHostedZones has no resource-level permissions, so it needs "*"; it only lists zones.
  const find = mailStatements.find(
    (statement) => statement.Sid === 'FindHostedZonesForRecordImport',
  );
  assert.deepEqual(find, {
    Sid: 'FindHostedZonesForRecordImport',
    Effect: 'Allow',
    Action: ['route53:ListHostedZones'],
    Resource: '*',
  });
  const zoneRead = statements('CloudFormationExecutionRole').find(
    (statement) => statement.Sid === 'ReadHostedZone',
  );
  assert.deepEqual(zoneRead.Action.toSorted(), [
    'route53:GetHostedZone',
    'route53:ListResourceRecordSets',
  ]);
  assert.deepEqual(zoneRead.Resource, {
    'Fn::Sub': 'arn:${AWS::Partition}:route53:::hostedzone/${HostedZoneId}',
  });
});

test('DKIM record grants name exactly the three token parameters, never a wildcard selector', () => {
  const dkim = mailStatements.find((statement) => statement.Sid === 'MailDkimRecords');
  assert.deepEqual(
    dkim.Condition['ForAllValues:StringLike'][
      'route53:ChangeResourceRecordSetsNormalizedRecordNames'
    ],
    dkimTokenParameters.map((name) => ({ 'Fn::Sub': `\${${name}}._domainkey.\${DomainName}` })),
  );
  assert.ok(!JSON.stringify(mailStatements).includes('*._domainkey'));
});

test('DKIM token parameters accept only SES Easy DKIM tokens or the inert default', () => {
  for (const name of dkimTokenParameters) {
    const parameter = toolkit.Parameters[name];
    assert.equal(parameter.Type, 'String', name);
    assert.equal(parameter.Default, 'unused', name);
    const pattern = new RegExp(`^(?:${parameter.AllowedPattern})$`);
    for (const value of [dkimTokens[0], 'p2n5nimbwfxokkcwqvvqz2fpka5osr3t', 'unused']) {
      assert.ok(pattern.test(value), `${name} must accept ${value}`);
    }
    for (const value of [
      '*',
      '',
      'a'.repeat(31),
      'a'.repeat(33),
      'A'.repeat(32),
      '?',
      'a'.repeat(31) + '*',
      'a'.repeat(31) + '?',
      '*'.repeat(32),
      'a'.repeat(31) + '.',
      'a'.repeat(30) + '.b',
      'unused1',
      'none',
    ]) {
      assert.ok(!pattern.test(value), `${name} must reject ${JSON.stringify(value)}`);
    }
  }
});

test('a real domain requires the three DKIM tokens, so the defaults grant nothing usable', () => {
  const rule = toolkit.Rules.MailDomainDkimTokens;
  assert.ok(rule, 'MailDomainDkimTokens rule is required');
  const defaults = Object.fromEntries(dkimTokenParameters.map((name) => [name, 'unused']));
  // The validation toolkit keeps every default: the grants then name only unused.invalid.
  assert.equal(toolkit.Parameters.DomainName.Default, 'unused.invalid');
  assert.deepEqual(failedAssertions(rule, { ...defaults, DomainName: 'unused.invalid' }), []);
  // A real domain with any default token is rejected before anything is deployed.
  assert.equal(failedAssertions(rule, { ...defaults, DomainName: 'example.com' }).length, 3);
  for (const name of dkimTokenParameters) {
    assert.equal(
      failedAssertions(rule, { ...mailValues, [name]: 'unused' }).length,
      1,
      `${name} left at its default must be rejected`,
    );
  }
  assert.deepEqual(failedAssertions(rule, mailValues), []);
});

test('a real domain requires both certificate validation tokens', () => {
  const rule = toolkit.Rules.CertValidationTokens;
  assert.ok(rule, 'CertValidationTokens rule is required');
  assert.deepEqual(rule.RuleCondition, toolkit.Rules.MailDomainDkimTokens.RuleCondition);
  const defaults = Object.fromEntries(certTokenParameters.map((name) => [name, 'unused']));
  assert.deepEqual(failedAssertions(rule, { ...defaults, DomainName: 'unused.invalid' }), []);
  assert.equal(failedAssertions(rule, { ...defaults, DomainName: 'example.com' }).length, 2);
  for (const name of certTokenParameters) {
    assert.equal(failedAssertions(rule, { ...mailValues, [name]: 'unused' }).length, 1, name);
    const parameter = toolkit.Parameters[name];
    assert.equal(parameter.Default, 'unused', name);
    const pattern = new RegExp(`^(?:${parameter.AllowedPattern})$`);
    for (const value of ['0123456789abcdef0123456789abcdef', 'unused'])
      assert.ok(pattern.test(value));
    for (const value of [
      '*',
      '',
      'a'.repeat(31),
      'A'.repeat(32),
      'g'.repeat(32),
      'a'.repeat(31) + '*',
    ])
      assert.ok(!pattern.test(value), value);
  }
  assert.deepEqual(failedAssertions(rule, mailValues), []);
  assert.deepEqual(toolkitTemplate.CERT_VALIDATION_TOKEN_PARAMETERS, certTokenParameters);
});

test('toolkit DKIM token overrides come from cdk.json and fit the parameters', () => {
  const cdkJson = readCdkJson();
  const tokens = cdkJson.context.portfolio.domain.dkimTokens;
  const overrides = dkimTokenOverrides(cdkJson);
  assert.deepEqual(
    overrides,
    dkimTokenParameters.map((name, index) => `${name}=${tokens[index]}`),
  );
  assert.equal(new Set(tokens).size, tokens.length);
  for (const override of overrides) {
    const [name, value] = override.split('=');
    const pattern = new RegExp(`^(?:${toolkit.Parameters[name].AllowedPattern})$`);
    assert.ok(pattern.test(value) && value !== 'unused', override);
  }
  // The rule accepts the derived values for the configured domain.
  const values = Object.fromEntries(overrides.map((override) => override.split('=')));
  assert.deepEqual(
    failedAssertions(toolkit.Rules.MailDomainDkimTokens, {
      ...values,
      DomainName: cdkJson.context.portfolio.domain.domainName,
    }),
    [],
  );
});

const cdkJsonWithTokens = (tokens) => ({
  context: { portfolio: { domain: { dkimTokens: tokens } } },
});

test('toolkit DKIM token overrides refuse missing, placeholder or malformed tokens', () => {
  const withTokens = cdkJsonWithTokens;
  assert.throws(() => dkimTokenOverrides({ context: { portfolio: { domain: {} } } }));
  assert.throws(() => dkimTokenOverrides(withTokens(dkimTokens.slice(0, 2))));
  for (const bad of ['unused', '*', 'a'.repeat(31) + '?', 'A'.repeat(32), 'a'.repeat(31)]) {
    assert.throws(
      () => dkimTokenOverrides(withTokens([bad, ...dkimTokens.slice(1)])),
      /not an Easy DKIM token/,
      bad,
    );
  }
  assert.deepEqual(dkimTokenOverrides(withTokens(dkimTokens)), [
    `DkimToken1=${dkimTokens[0]}`,
    `DkimToken2=${dkimTokens[1]}`,
    `DkimToken3=${dkimTokens[2]}`,
  ]);
});

test('the toolkit exports the DKIM token parameter names the overrides use', () => {
  assert.deepEqual(toolkitTemplate.DKIM_TOKEN_PARAMETERS, dkimTokenParameters);
});

// Site headers policy and access log delivery (CSP and access-logs plan, Task 7). Actions come
// from the CloudFormation handler permissions recorded in the plan's Task 0 results.
const siteEdgePolicy = resources.SiteEdgeProvisioningPolicy;
const logsArn = 'arn:${AWS::Partition}:logs:${AWS::Region}:${AWS::AccountId}:';
const cloudFrontArn = 'arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:';
const deliverySourceArn = logsArn + 'delivery-source:${AppStackName}-site-access';
const deliveryDestinationArn = logsArn + 'delivery-destination:${AppStackName}-site-access-s3';
const deliveryArn = logsArn + 'delivery:${LogDeliveryId}';
const logDeliverySids = [
  'SiteAccessLogDelivery',
  'CreateSiteAccessLogDelivery',
  'UpdateSiteAccessLogDelivery',
  'SiteAccessLogDeliveryById',
];
const siteEdgeGrants = {
  SiteHeadersPolicy: {
    actions: [
      'cloudfront:DeleteResponseHeadersPolicy',
      'cloudfront:GetResponseHeadersPolicy',
      'cloudfront:UpdateResponseHeadersPolicy',
    ],
    resources: [cloudFrontArn + 'response-headers-policy/${ResponseHeadersPolicyId}'],
  },
  CreateSiteHeadersPolicy: {
    actions: ['cloudfront:CreateResponseHeadersPolicy'],
    resources: ['*'],
  },
  AllowDistributionLogDelivery: {
    actions: ['cloudfront:AllowVendedLogDeliveryForResource'],
    resources: [cloudFrontArn + 'distribution/${DistributionId}'],
  },
  SiteAccessLogDelivery: {
    actions: [
      'logs:DeleteDeliveryDestination',
      'logs:DeleteDeliveryDestinationPolicy',
      'logs:DeleteDeliverySource',
      'logs:GetDeliveryDestination',
      'logs:GetDeliveryDestinationPolicy',
      'logs:GetDeliverySource',
      'logs:ListTagsForResource',
      'logs:PutDeliveryDestination',
      'logs:PutDeliveryDestinationPolicy',
      'logs:PutDeliverySource',
      'logs:TagResource',
      'logs:UntagResource',
    ],
    resources: [deliverySourceArn, deliveryDestinationArn],
  },
  // The delivery ID is generated at create time; authorization still names our source and
  // destination, and no other action reaches delivery:*.
  CreateSiteAccessLogDelivery: {
    actions: ['logs:CreateDelivery'],
    resources: [deliverySourceArn, deliveryDestinationArn, logsArn + 'delivery:*'],
  },
  // UpdateDeliveryConfiguration authorizes against the delivery, its source and its destination.
  UpdateSiteAccessLogDelivery: {
    actions: ['logs:UpdateDeliveryConfiguration'],
    resources: [deliveryArn, deliverySourceArn, deliveryDestinationArn],
  },
  SiteAccessLogDeliveryById: {
    actions: [
      'logs:DeleteDelivery',
      'logs:GetDelivery',
      'logs:ListTagsForResource',
      'logs:TagResource',
      'logs:UntagResource',
    ],
    resources: [deliveryArn],
  },
  AllowVendedLogDelivery: {
    actions: ['logs:AllowVendedLogDeliveryForResource'],
    resources: ['*'],
  },
  DescribeLogDeliveries: { actions: ['logs:DescribeDeliveries'], resources: ['*'] },
};
const resolveWith = (document, values) =>
  JSON.stringify(
    document,
    (key, value) =>
      value?.['Fn::Sub']?.replace(/\$\{([^}]+)\}/g, (_, name) => {
        assert.ok(Object.hasOwn(values, name), `Missing policy test value: ${name}`);
        return values[name];
      }) ?? value,
  );
const validationValues = {
  'AWS::Partition': 'aws',
  'AWS::Region': 'us-east-1',
  'AWS::AccountId': '123456789012',
  Qualifier: 'portval',
  AppStackName: 'PortfolioSecurityValidationStack',
  SiteBucketPattern: 'portfoliosecurityvalidationstack-sitesitebucket7ca177d5-abcdefghijkl',
  // CloudFormation shortens generated bucket names to S3's 63 characters.
  SiteBucketName: 'portfoliosecurityvalidationsta-sitesitebucket7ca177d5-abcdefgh',
  MessagesBucketPattern:
    'portfoliosecurityvalidationstack-contactmessagesbucketa5e125be-abcdefghijkl',
  LogsBucketPattern: 'portfoliosecurityvalidationstack-sitelogsbucket3c1a7f2e-abcdefghijkl',
  DistributionId: 'E1ABCDEFGHIJKL',
  OriginRequestPolicyId: '0123abcd-4567-89ef-0123-456789abcdef',
  SiteOacId: 'E2ABCDEFGHIJKL',
  ContactOacId: 'E3ABCDEFGHIJKL',
  CertificateId: '01234567-89ab-cdef-0123-456789abcdef',
  ResponseHeadersPolicyId: '89abcdef-0123-4567-89ab-cdef01234567',
  LogDeliveryId: 'gEdQzE4sSZOyrLBv',
  HostedZoneId: 'Z0123456789ABCDEFGHIJ',
  DomainName: 'iwamototech.ca',
  CertValidationToken1: '0123456789abcdef0123456789abcdef',
  CertValidationToken2: 'fedcba9876543210fedcba9876543210',
  OwnerEmail: 'portfolio-owner@example.com',
  SenderEmail: 'portfolio-contact@example.com',
};

test('the site-edge policy is a separate managed policy on the execution role', () => {
  assert.ok(siteEdgePolicy, 'SiteEdgeProvisioningPolicy is required');
  assert.equal(siteEdgePolicy.Type, 'AWS::IAM::ManagedPolicy');
  assert.deepEqual(siteEdgePolicy.Properties.ManagedPolicyName, {
    'Fn::Sub': 'portfolio-${Qualifier}-site-edge-${AWS::Region}',
  });
  assert.deepEqual(siteEdgePolicy.Properties.Roles, [{ Ref: 'CloudFormationExecutionRole' }]);
  assert.equal(siteEdgePolicy.Properties.Users, undefined);
  assert.equal(siteEdgePolicy.Properties.Groups, undefined);
  assert.deepEqual(
    siteEdgeStatements().map((statement) => statement.Sid),
    Object.keys(siteEdgeGrants),
  );
});

for (const [sid, grant] of Object.entries(siteEdgeGrants)) {
  test(`the site-edge ${sid} grant has exactly its actions and resources`, () => {
    const statement = siteEdgeStatements().find((candidate) => candidate.Sid === sid);
    assert.ok(statement, `${sid} statement is required`);
    assert.equal(statement.Effect, 'Allow');
    assert.equal(statement.Condition, undefined);
    assert.deepEqual([statement.Action].flat().toSorted(), grant.actions);
    assert.deepEqual(
      [statement.Resource].flat().map((resource) => resource['Fn::Sub'] ?? resource),
      grant.resources,
    );
    // No other statement grants these actions. The logs tag actions are shared with ContactLogs,
    // which scopes them to the stack's log groups, never to a delivery resource.
    const others = [
      ...statements('CloudFormationExecutionRole'),
      ...alarmStatements,
      ...mailStatements,
      ...siteEdgeStatements(),
    ].filter((candidate) => candidate !== statement);
    const shared = ['logs:ListTagsForResource', 'logs:TagResource', 'logs:UntagResource'];
    for (const action of grant.actions.filter((name) => !shared.includes(name))) {
      assert.ok(
        others.every((other) => ![other.Action].flat().includes(action)),
        action,
      );
    }
    for (const other of others.filter(({ Sid }) => !logDeliverySids.includes(Sid))) {
      assert.doesNotMatch(
        JSON.stringify(other.Resource ?? null),
        /:delivery(-source|-destination)?:/,
        other.Sid,
      );
    }
  });
}

test('the site-edge policy has no wildcard actions, bucket policy grants or broader deliveries', () => {
  const site = JSON.stringify(siteEdgePolicy?.Properties.PolicyDocument ?? {});
  for (const action of siteEdgeStatements().flatMap(({ Action }) => [Action].flat())) {
    assert.ok(!action.includes('*'), action);
  }
  assert.doesNotMatch(site, /s3:(Get|Put)BucketPolicy|codewhisperer:|autoloop:|workmail:/);
  // delivery:* appears once in the whole toolkit: CreateDelivery only, for the generated ID.
  assert.equal(JSON.stringify(toolkit).match(/:delivery:\*/g)?.length, 1);
  const wildcardDelivery = siteEdgeStatements().filter(({ Resource }) =>
    JSON.stringify(Resource).includes(':delivery:*'),
  );
  assert.deepEqual(
    wildcardDelivery.map(({ Sid, Action }) => [Sid, [Action].flat()]),
    [['CreateSiteAccessLogDelivery', ['logs:CreateDelivery']]],
  );
  assert.deepEqual(
    siteEdgeStatements()
      .filter(({ Resource }) => [Resource].flat().includes('*'))
      .map(({ Sid }) => Sid)
      .toSorted(),
    ['AllowVendedLogDelivery', 'CreateSiteHeadersPolicy', 'DescribeLogDeliveries'],
  );
});

test('the resolved site-edge policy stays within the managed policy size limit', () => {
  const document = siteEdgePolicy?.Properties.PolicyDocument;
  assert.ok(document, 'site-edge permissions must have their own IAM policy');
  const resolved = resolveWith(document, validationValues);
  assert.ok(resolved.length <= 6144, `Managed policy rendered to ${resolved.length} characters`);
});

test('the inline application policy keeps a 500-character margin', () => {
  // IAM's aggregate inline limit is 10,240 characters; a new grant that would cross 9,740 goes to a
  // managed policy instead.
  const { Policies } = resources.CloudFormationExecutionRole.Properties;
  const resolved = Policies.map(({ PolicyName, PolicyDocument }) =>
    resolveWith({ PolicyName, PolicyDocument }, validationValues),
  ).join('');
  assert.ok(resolved.length <= 9740, `Inline policies rendered to ${resolved.length} characters`);
});

test('the log bucket joins ApplicationBuckets last, with the same actions', () => {
  const buckets = statements('CloudFormationExecutionRole').find(
    ({ Sid }) => Sid === 'ApplicationBuckets',
  );
  assert.deepEqual(
    buckets.Resource.map((resource) => resource['Fn::Sub']),
    [
      'arn:${AWS::Partition}:s3:::${SiteBucketPattern}',
      'arn:${AWS::Partition}:s3:::${MessagesBucketPattern}',
      'arn:${AWS::Partition}:s3:::${LogsBucketPattern}',
    ],
  );
  assert.deepEqual(buckets.Action, [
    's3:CreateBucket',
    's3:DeleteBucket',
    's3:GetBucketLocation',
    's3:ListBucket',
    's3:GetBucketPolicy',
    's3:PutBucketPolicy',
    's3:DeleteBucketPolicy',
    's3:GetBucketPublicAccessBlock',
    's3:PutBucketPublicAccessBlock',
    's3:GetEncryptionConfiguration',
    's3:PutEncryptionConfiguration',
    's3:GetBucketOwnershipControls',
    's3:PutBucketOwnershipControls',
    's3:GetBucketVersioning',
    's3:PutBucketVersioning',
    's3:GetLifecycleConfiguration',
    's3:PutLifecycleConfiguration',
    's3:GetBucketTagging',
    's3:PutBucketTagging',
    's3:GetBucketAcl',
    's3:GetBucketNotification',
    's3:GetBucketCors',
    's3:GetBucketLogging',
    's3:GetBucketWebsite',
    's3:GetBucketObjectLockConfiguration',
    's3:GetReplicationConfiguration',
    's3:GetAccelerateConfiguration',
    's3:GetBucketRequestPayment',
    's3:GetBucketPolicyStatus',
  ]);
  const parameter = toolkit.Parameters.LogsBucketPattern;
  assert.deepEqual(parameter, {
    Type: 'String',
    AllowedPattern: '[a-z0-9][a-z0-9-]+-sitelogsbucket[a-z0-9*-]+',
  });
  const pattern = new RegExp(`^(?:${parameter.AllowedPattern})$`);
  for (const name of [
    'portfoliostack-sitelogsbucket*',
    'portfoliosecurityvalidationstack-sitelogsbucket*',
    validationValues.LogsBucketPattern,
  ]) {
    assert.match(name, pattern);
  }
  for (const name of ['*', 'portfoliostack-sitesitebucket*', 'other-bucket']) {
    assert.doesNotMatch(name, pattern);
  }
});

for (const id of ['ResponseHeadersPolicyId', 'LogDeliveryId']) {
  test(`${id} follows the narrowed ID pattern`, () => {
    assert.deepEqual(toolkit.Parameters[id], {
      Type: 'String',
      AllowedPattern: '[A-Za-z0-9-]+|\\*',
    });
    const rule = toolkit.Rules.NarrowResourceIds;
    const narrow = { ...validationValues, AllowWildcardIds: 'false' };
    assert.deepEqual(failedAssertions(rule, narrow), []);
    assert.equal(failedAssertions(rule, { ...narrow, [id]: '*' }).length, 1);
    assert.deepEqual(
      failedAssertions(rule, { ...narrow, AllowWildcardIds: 'true', [id]: '*' }),
      [],
    );
  });
}

const deliveryIn = (id) => `arn:aws:logs:us-east-1:123456789012:delivery:${id}`;

/** IAM resource matching: `*` matches any run of characters, `?` any one character. */
function globMatches(pattern, text) {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p;
      p += 1;
      mark = t;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      t = mark;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p += 1;
  return p === pattern.length;
}

/** Whether the resolved policy allows `action` on `arn`. */
function allows(document, action, arn) {
  const matches = (pattern) => globMatches(pattern, arn);
  return document.Statement.some(
    ({ Effect, Action, Resource }) =>
      Effect === 'Allow' && [Action].flat().includes(action) && [Resource].flat().some(matches),
  );
}

/** Whether the resolved policy explicitly denies `action` on `arn` (Deny actions may be globs). */
function denies(document, action, arn) {
  const matches = (pattern) => globMatches(pattern, arn);
  const named = (pattern) => globMatches(pattern, action);
  return document.Statement.some(
    ({ Effect, Action, Resource }) =>
      Effect === 'Deny' && [Action].flat().some(named) && [Resource].flat().some(matches),
  );
}

test('delivery reads, changes and tags reach only the stack delivery, not another one', () => {
  const document = JSON.parse(
    resolveWith(siteEdgePolicy?.Properties.PolicyDocument ?? {}, validationValues),
  );
  for (const action of [
    'logs:DeleteDelivery',
    'logs:GetDelivery',
    'logs:TagResource',
    'logs:UntagResource',
    'logs:ListTagsForResource',
    'logs:UpdateDeliveryConfiguration',
  ]) {
    assert.equal(allows(document, action, deliveryIn('OTHER123')), false, `${action} on OTHER123`);
    assert.equal(
      allows(document, action, deliveryIn(validationValues.LogDeliveryId)),
      true,
      action,
    );
  }
  // Only creation reaches a delivery whose ID isn't known yet.
  assert.equal(allows(document, 'logs:CreateDelivery', deliveryIn('OTHER123')), true);
});

test('the site-edge change leaves the workload boundary and the template size in bounds', () => {
  // The workload boundary doesn't change: its rendered value is pinned by hash.
  assert.equal(
    createHash('sha256').update(JSON.stringify(resources.WorkloadBoundary)).digest('hex'),
    'e18871503a958ce9ade27b8abc70a1f9877d2efbd041e6c947f4deda3c995bf5',
  );
  // CloudFormation's limit for a template sent inline (write_inline_toolkit), measured with every
  // GitHub (F1) and Terraform (K3) resource present: 31,403 bytes before F1.
  for (const name of ['GitHubOidcProvider', ...Object.keys(githubRoles), 'TerraformStateBucket']) {
    assert.ok(resources[name], name);
  }
  const bytes = Buffer.byteLength(JSON.stringify(toolkit), 'utf8');
  assert.ok(bytes <= 51200, `Toolkit template is ${bytes} bytes`);
});

// F1/K3: GitHub OIDC deploy roles and the Terraform state bucket (H-01 relaxation, Decision 14).
const partition = 'arn:${AWS::Partition}:';
const stackSub =
  partition + 'cloudformation:${AWS::Region}:${AWS::AccountId}:stack/${AppStackName}/*';
const siteSub = (suffix = '') => partition + 's3:::${SiteBucketPattern}' + suffix;
// L-01: the pipeline roles name the site bucket's exact physical name.
const siteBucketSub = (suffix = '') => partition + 's3:::${SiteBucketName}' + suffix;
const spaRewriteSub =
  partition + 'cloudfront::${AWS::AccountId}:function/${AppStackName}-spa-rewrite';
const distributionSub = partition + 'cloudfront::${AWS::AccountId}:distribution/${DistributionId}';
const contactFunctionSub =
  partition + 'lambda:${AWS::Region}:${AWS::AccountId}:function:${AppStackName}-ContactFunction*';
const contactSubs = [contactFunctionSub, contactFunctionSub + ':*'];
const roleSub = (name) => partition + 'iam::${AWS::AccountId}:role/' + name;
const githubProviderSub =
  partition + 'iam::${AWS::AccountId}:oidc-provider/token.actions.githubusercontent.com';
const stateBucketSub =
  partition + 's3:::portfolio-${Qualifier}-tfstate-${AWS::AccountId}-${AWS::Region}';
const stateKeySub = stateBucketSub + '/cloudflare/terraform.tfstate';
const lockKeySub = stateKeySub + '.tflock';
const githubRoles = {
  GitHubFrontendRole: ['gh-frontend', 'prod', 'cd-frontend.yml'],
  GitHubBackendRole: ['gh-backend', 'prod', 'cd-backend.yml'],
  GitHubInfraPlanRole: ['gh-infra-plan', 'prod-plan', 'cd-infra.yml'],
  GitHubInfraExecuteRole: ['gh-infra-execute', 'prod', 'cd-infra.yml'],
  GitHubTerraformPlanRole: ['gh-tf-plan', 'cloudflare-plan', 'terraform.yml'],
  GitHubTerraformApplyRole: ['gh-tf-apply', 'cloudflare', 'terraform.yml'],
};
const githubDeployResources = [
  'GitHubOidcProvider',
  'GitHubFrontendRole',
  'GitHubBackendRole',
  'GitHubInfraPlanRole',
  'GitHubInfraExecuteRole',
];
const terraformResources = [
  'TerraformStateBucket',
  'TerraformStateBucketPolicy',
  'GitHubTerraformPlanRole',
  'GitHubTerraformApplyRole',
];
const pipelineRoles = [...Object.keys(githubRoles), 'PrepareRole', 'ExecuteRole'];
// B4's live immutable subject prefix (owner and repo IDs are public) and the repository.
const githubValues = {
  GitHubSubjectPrefix: 'repo:19CWI@70977642/my-portfolio@1478693279',
  GitHubRepository: '19CWI/my-portfolio',
  SiteBucketName: 'portfoliostack-sitesitebucket7ca177d5-abcdefghijkl',
};
// SiteBucketPattern is a prefix wildcard, so pipeline site grants also require this account's bucket.
const siteAccount = { StringEquals: { 'aws:ResourceAccount': { Ref: 'AWS::AccountId' } } };
const trust = (name) => resources[name].Properties.AssumeRolePolicyDocument.Statement;
const resourceText = (value) => value?.['Fn::Sub'] ?? value;
/** Every `<action> <resource>` pair one effect grants, sorted, with Fn::Sub strings unwrapped. */
const pairs = (name, effect = 'Allow') =>
  statements(name)
    .filter(({ Effect }) => Effect === effect)
    .flatMap(({ Action, Resource }) =>
      [Action]
        .flat()
        .flatMap((action) => [Resource].flat().map((value) => `${action} ${resourceText(value)}`)),
    )
    .toSorted();

test('each GitHub role trusts exactly its environment and workflow', () => {
  for (const [name, [suffix, env, file]] of Object.entries(githubRoles)) {
    assert.ok(resources[name], name);
    assert.deepEqual(resources[name].Properties.RoleName, {
      'Fn::Sub': 'portfolio-${Qualifier}-' + suffix,
    });
    const statementsOfTrust = trust(name);
    assert.equal(statementsOfTrust.length, 1, name);
    const [statement] = statementsOfTrust;
    assert.equal(statement.Effect, 'Allow', name);
    assert.equal(statement.Action, 'sts:AssumeRoleWithWebIdentity', name);
    // The provider ARN, through the provider resource when the toolkit creates it.
    assert.deepEqual(
      statement.Principal,
      {
        Federated: {
          'Fn::If': [
            'CreateGitHubOidc',
            { Ref: 'GitHubOidcProvider' },
            { 'Fn::Sub': githubProviderSub },
          ],
        },
      },
      name,
    );
    assert.deepEqual(Object.keys(statement.Condition), ['StringEquals'], name);
    const conditions = statement.Condition.StringEquals;
    assert.deepEqual(
      Object.keys(conditions).toSorted(),
      ['token.actions.githubusercontent.com:aud', 'token.actions.githubusercontent.com:sub'],
      name,
    );
    assert.equal(conditions['token.actions.githubusercontent.com:aud'], 'sts.amazonaws.com', name);
    const subject = conditions['token.actions.githubusercontent.com:sub'];
    assert.deepEqual(
      subject,
      {
        'Fn::Sub': `\${GitHubSubjectPrefix}:environment:${env}:job_workflow_ref:\${GitHubRepository}/.github/workflows/${file}@refs/heads/main`,
      },
      name,
    );
    // Resolved with B4's prefix, the subject is exactly what GitHub sends for that job.
    assert.equal(
      JSON.parse(resolveWith(subject, githubValues)),
      `repo:19CWI@70977642/my-portfolio@1478693279:environment:${env}:job_workflow_ref:19CWI/my-portfolio/.github/workflows/${file}@refs/heads/main`,
      name,
    );
  }
});

test('no GitHub role trust uses StringLike, ForAnyValue or ForAllValues', () => {
  for (const name of Object.keys(githubRoles)) {
    const text = JSON.stringify(trust(name));
    assert.doesNotMatch(text, /StringLike|ForAnyValue|ForAllValues|\*/, name);
  }
});

test('the GitHub subject and repository parameters accept only exact values or unused', () => {
  const prefix = toolkit.Parameters.GitHubSubjectPrefix;
  const repository = toolkit.Parameters.GitHubRepository;
  for (const parameter of [prefix, repository]) {
    assert.equal(parameter.Type, 'String');
    assert.equal(parameter.Default, 'unused');
  }
  const prefixPattern = new RegExp(`^(?:${prefix.AllowedPattern})$`);
  for (const value of [githubValues.GitHubSubjectPrefix, 'unused']) {
    assert.ok(prefixPattern.test(value), value);
  }
  for (const value of [
    '',
    '*',
    'repo:19CWI/my-portfolio',
    'repo:19CWI@70977642/my-portfolio@1478693279:',
    'repo:19CWI@70977642/my-portfolio@1478693279:environment:prod',
    'repo:19CWI@*/my-portfolio@1478693279',
    'repo:19CWI@70977642/my-portfolio@*',
    'repo:19CWI@70977642/*@1478693279',
  ]) {
    assert.ok(!prefixPattern.test(value), JSON.stringify(value));
  }
  const repositoryPattern = new RegExp(`^(?:${repository.AllowedPattern})$`);
  for (const value of ['19CWI/my-portfolio', 'unused'])
    assert.ok(repositoryPattern.test(value), value);
  for (const value of ['', '*', '19CWI/*', '19CWI', '19CWI/my-portfolio/x', '19CWI/my portfolio']) {
    assert.ok(!repositoryPattern.test(value), JSON.stringify(value));
  }
  for (const name of ['CreateGitHubOidcProvider', 'TerraformState']) {
    assert.deepEqual(toolkit.Parameters[name], {
      Type: 'String',
      AllowedValues: ['true', 'false'],
      Default: 'false',
    });
  }
});

test('the frontend role cannot write or delete media', () => {
  assert.deepEqual(pairs('GitHubFrontendRole'), [
    `cloudformation:DescribeStacks ${stackSub}`,
    `cloudfront:CreateInvalidation ${distributionSub}`,
    `cloudfront:DescribeFunction ${spaRewriteSub}`,
    `cloudfront:GetFunction ${spaRewriteSub}`,
    `cloudfront:GetInvalidation ${distributionSub}`,
    `s3:DeleteObject ${siteBucketSub('/static/*')}`,
    `s3:ListBucket ${siteBucketSub()}`,
    `s3:PutObject ${siteBucketSub('/*')}`,
  ]);
  assert.deepEqual(pairs('GitHubFrontendRole', 'Deny'), [
    `s3:DeleteObject* ${siteBucketSub('/assets/*')}`,
    `s3:DeleteObject* ${siteSub('/assets/*')}`,
    `s3:PutObject* ${siteBucketSub('/assets/*')}`,
    `s3:PutObject* ${siteSub('/assets/*')}`,
  ]);
  assert.ok(!actions('GitHubFrontendRole').some((action) => action === 's3:*' || action === '*'));
});

/** Whether a statement names the site bucket or its objects. */
const onSite = ({ Resource }) =>
  [Resource].flat().some((value) => /\$\{SiteBucket(?:Pattern|Name)\}/.test(resourceText(value)));

test('pipeline site-bucket grants reach only buckets this account owns', () => {
  for (const name of ['GitHubFrontendRole', 'GitHubInfraPlanRole']) {
    const grants = statements(name).filter(
      (statement) => statement.Effect === 'Allow' && onSite(statement),
    );
    assert.ok(grants.length > 0, name);
    for (const grant of grants)
      assert.deepEqual(grant.Condition, siteAccount, `${name}: ${grant.Action}`);
  }
  assert.equal(
    statements('GitHubFrontendRole')
      .filter(({ Effect }) => Effect === 'Allow')
      .filter(onSite).length,
    3,
  );
  // A Deny stays as broad as possible: the media deny has no condition.
  const [mediaDeny, ...otherDenies] = statements('GitHubFrontendRole').filter(
    ({ Effect }) => Effect === 'Deny',
  );
  assert.equal(otherDenies.length, 0);
  assert.ok(!Object.hasOwn(mediaDeny, 'Condition'));
});

test('SiteBucketName accepts only an exact site bucket name or unused', () => {
  const parameter = toolkit.Parameters.SiteBucketName;
  assert.equal(parameter.Type, 'String');
  assert.equal(parameter.Default, 'unused');
  assert.equal(parameter.MaxLength, 63);
  const pattern = new RegExp(`^(?:${parameter.AllowedPattern})$`);
  const fits = (value) => pattern.test(value) && value.length <= parameter.MaxLength;
  const longest = 'portfoliostack-sitesitebucket7ca177d5-' + 'a'.repeat(63 - 38);
  assert.equal(longest.length, 63);
  for (const value of [
    'unused',
    githubValues.SiteBucketName,
    validationValues.SiteBucketName,
    longest,
  ]) {
    assert.ok(fits(value), value);
  }
  for (const value of [
    '',
    '*',
    '?',
    'portfoliostack-sitesitebucket*',
    'portfoliostack-sitesitebucket7ca177d5-*',
    'portfoliostack-sitesitebucket7ca177d5-abc?',
    'PortfolioStack-SiteSiteBucket7CA177D5-ABC',
    'portfoliostack-sitesitebucket7ca177d5-abc-',
    'portfoliostack-contactmessagesbucketa5e125be-abcdefghijkl',
    'cdk-portfolio-assets-123456789012-us-east-1',
    'portfolio-portfolio-tfstate-123456789012-us-east-1',
    'portfoliostack-sitesitebucket7ca177d5-' + 'a'.repeat(30),
  ]) {
    assert.ok(!fits(value), JSON.stringify(value));
  }
});

test('the frontend roles reach only the exact site bucket, never another pattern match', () => {
  const values = {
    ...validationValues,
    SiteBucketPattern: 'portfoliostack-sitesitebucket*',
    SiteBucketName: githubValues.SiteBucketName,
  };
  const exact = 'arn:aws:s3:::' + githubValues.SiteBucketName;
  const other = 'arn:aws:s3:::portfoliostack-sitesitebucket7ca177d5-otherbucket1';
  for (const name of ['GitHubFrontendRole', 'GitHubInfraPlanRole']) {
    const grants = statements(name).filter(
      (statement) => statement.Effect === 'Allow' && onSite(statement),
    );
    assert.ok(grants.length > 0, name);
    for (const { Resource } of grants) {
      for (const value of [Resource].flat()) {
        assert.ok(resourceText(value).includes('${SiteBucketName}'), name);
        assert.doesNotMatch(resourceText(value), /SiteBucketPattern/, name);
      }
    }
  }
  const frontend = JSON.parse(resolveWith(roleDocument('GitHubFrontendRole'), values));
  const plan = JSON.parse(resolveWith(roleDocument('GitHubInfraPlanRole'), values));
  assert.ok(allows(frontend, 's3:ListBucket', exact));
  assert.ok(allows(frontend, 's3:PutObject', exact + '/index.html'));
  assert.ok(allows(frontend, 's3:DeleteObject', exact + '/static/app.js'));
  assert.ok(allows(plan, 's3:GetObject', exact + '/_release/frontend.json'));
  // A second bucket that matches SiteBucketPattern isn't covered.
  assert.ok(globMatches(values.SiteBucketPattern, other.slice('arn:aws:s3:::'.length)));
  assert.ok(!allows(frontend, 's3:ListBucket', other));
  assert.ok(!allows(frontend, 's3:PutObject', other + '/index.html'));
  assert.ok(!allows(frontend, 's3:DeleteObject', other + '/static/app.js'));
  assert.ok(!allows(plan, 's3:GetObject', other + '/_release/frontend.json'));
  // The media deny covers the broader pattern and the exact bucket, unconditioned.
  const [deny] = frontend.Statement.filter(({ Effect }) => Effect === 'Deny');
  assert.deepEqual(deny.Resource, [
    'arn:aws:s3:::portfoliostack-sitesitebucket*/assets/*',
    exact + '/assets/*',
  ]);
  assert.ok(!Object.hasOwn(deny, 'Condition'));
  // Every other role keeps the pattern.
  for (const name of ['WorkloadBoundary', 'CloudFormationExecutionRole', 'PrepareRole']) {
    assert.doesNotMatch(JSON.stringify(resources[name]), /SiteBucketName/, name);
  }
});

test('the frontend media deny holds on the exact bucket even when the pattern misses it', () => {
  // A SiteBucketName that SiteBucketPattern doesn't match: the Allow reaches it, so must the Deny.
  const values = {
    ...validationValues,
    SiteBucketPattern: 'portfoliostack-sitesitebucket*',
    SiteBucketName: 'otherstack-sitesitebucket0123abcd-abcdefghijkl',
  };
  const exact = 'arn:aws:s3:::' + values.SiteBucketName;
  assert.ok(!globMatches(values.SiteBucketPattern, values.SiteBucketName));
  const frontend = JSON.parse(resolveWith(roleDocument('GitHubFrontendRole'), values));
  assert.ok(allows(frontend, 's3:PutObject', exact + '/assets/photo.jpg'));
  for (const action of ['s3:PutObject', 's3:DeleteObject']) {
    assert.ok(denies(frontend, action, exact + '/assets/photo.jpg'), action);
    assert.ok(denies(frontend, action, exact + '/assets/nested/clip.mp4'), action);
    assert.ok(!denies(frontend, action, exact + '/index.html'), action);
    assert.ok(!denies(frontend, action, exact + '/static/app.js'), action);
  }
});

test('the backend role reaches only the contact function and its versions', () => {
  const lambda = [
    'lambda:GetAlias',
    'lambda:GetFunction',
    'lambda:GetFunctionConfiguration',
    'lambda:GetFunctionUrlConfig',
    'lambda:InvokeFunction',
    'lambda:ListVersionsByFunction',
    'lambda:PublishVersion',
    'lambda:UpdateAlias',
    'lambda:UpdateFunctionCode',
  ];
  assert.deepEqual(
    pairs('GitHubBackendRole'),
    [
      `cloudformation:DescribeStacks ${stackSub}`,
      // Reads the origin CloudFront calls (H2-01 follow-up).
      `cloudfront:GetDistribution ${distributionSub}`,
      ...lambda.flatMap((action) => contactSubs.map((value) => `${action} ${value}`)),
    ].toSorted(),
  );
  assert.deepEqual(pairs('GitHubBackendRole', 'Deny'), []);
});

test('the infra execute role can only assume the toolkit execute role', () => {
  assert.deepEqual(statements('GitHubInfraExecuteRole'), [
    {
      Effect: 'Allow',
      Action: 'sts:AssumeRole',
      Resource: { 'Fn::Sub': roleSub('portfolio-${Qualifier}-execute-${AWS::Region}') },
    },
  ]);
});

test('the infra plan role has exactly its allowlist', () => {
  assert.deepEqual(
    pairs('GitHubInfraPlanRole'),
    [
      `sts:AssumeRole ${roleSub('portfolio-${Qualifier}-prepare-${AWS::Region}')}`,
      `cloudformation:DescribeStacks ${stackSub}`,
      `cloudformation:DescribeStackResource ${stackSub}`,
      ...contactSubs.map((value) => `lambda:GetAlias ${value}`),
      `cloudfront:GetFunction ${spaRewriteSub}`,
      `s3:GetObject ${siteBucketSub('/_release/*')}`,
    ].toSorted(),
  );
  // Only the site-bucket read carries a condition: the bucket must be this account's.
  assert.deepEqual(
    statements('GitHubInfraPlanRole').map(({ Condition }) => Condition ?? null),
    [null, null, null, null, siteAccount],
  );
});

test('no plan or execute role can read the contact function configuration', () => {
  // GetFunction, GetFunctionConfiguration and ListVersionsByFunction return the Environment block,
  // which holds the owner and sender addresses. Only gh-backend, behind the prod reviewer, has them.
  const roles = [...pipelineRoles, 'FilePublishingRole'].filter(
    (name) => name !== 'GitHubBackendRole',
  );
  for (const name of roles) {
    for (const action of actions(name)) {
      assert.doesNotMatch(
        action,
        /^lambda:(GetFunction|ListVersionsByFunction|\*|Get\*|List\*)|^\*$/,
        `${name}: ${action}`,
      );
    }
  }
});

test('toolkit roles keep their operator and add the pipeline principal only when enabled', () => {
  for (const [name, operatorArn, pipelineRole] of [
    ['PrepareRole', 'PrepareOperatorArn', 'GitHubInfraPlanRole'],
    ['ExecuteRole', 'ExecuteOperatorArn', 'GitHubInfraExecuteRole'],
  ]) {
    const statementsOfTrust = trust(name);
    assert.equal(statementsOfTrust.length, 1, name);
    assert.deepEqual(statementsOfTrust[0], {
      Effect: 'Allow',
      Principal: {
        AWS: [
          { Ref: operatorArn },
          {
            'Fn::If': [
              'GitHubDeploy',
              { 'Fn::GetAtt': [pipelineRole, 'Arn'] },
              { Ref: 'AWS::NoValue' },
            ],
          },
        ],
      },
      Action: 'sts:AssumeRole',
      // configure-aws-credentials sends no external ID when chaining.
      Condition: { Null: { 'sts:ExternalId': 'true' } },
    });
  }
});

test('GitHub resources exist only under the GitHubDeploy condition', () => {
  assert.deepEqual(toolkit.Conditions.GitHubDeploy, {
    'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'GitHubSubjectPrefix' }, 'unused'] }],
  });
  assert.deepEqual(toolkit.Conditions.CreateGitHubOidc, {
    'Fn::And': [
      { Condition: 'GitHubDeploy' },
      { 'Fn::Equals': [{ Ref: 'CreateGitHubOidcProvider' }, 'true'] },
    ],
  });
  const provider = resources.GitHubOidcProvider;
  assert.equal(provider.Type, 'AWS::IAM::OIDCProvider');
  assert.equal(provider.Condition, 'CreateGitHubOidc');
  assert.deepEqual(provider.Properties, {
    Url: 'https://token.actions.githubusercontent.com',
    ClientIdList: ['sts.amazonaws.com'],
  });
  const conditioned = Object.entries(resources)
    .filter(([, resource]) => ['GitHubDeploy', 'CreateGitHubOidc'].includes(resource.Condition))
    .map(([name]) => name)
    .toSorted();
  assert.deepEqual(conditioned, githubDeployResources.toSorted());
  for (const name of githubDeployResources.filter((value) => value !== 'GitHubOidcProvider')) {
    assert.equal(resources[name].Condition, 'GitHubDeploy', name);
  }
  // Every reference to a GitHub resource outside it sits behind Fn::If on its condition.
  const unconditioned = Object.entries(resources).filter(([, resource]) => !resource.Condition);
  for (const [name, resource] of unconditioned) {
    const text = JSON.stringify(resource).replaceAll(/\{"Fn::If":\["GitHubDeploy".*?\]\}/g, '');
    assert.doesNotMatch(text, /GitHub|Terraform/, name);
  }
});

test('GitHubRepository is required when GitHubSubjectPrefix is set', () => {
  const rule = toolkit.Rules.GitHubDeployInputs;
  assert.ok(rule, 'GitHubDeployInputs rule is required');
  assert.deepEqual(
    rule.Assertions.map(({ AssertDescription }) => AssertDescription),
    [
      'Set GitHubRepository to owner/repo when GitHubSubjectPrefix is set.',
      "Set SiteBucketName to the site bucket's physical name when GitHubSubjectPrefix is set.",
    ],
  );
  const unset = {
    GitHubSubjectPrefix: 'unused',
    GitHubRepository: 'unused',
    SiteBucketName: 'unused',
  };
  assert.deepEqual(failedAssertions(rule, unset), []);
  assert.equal(failedAssertions(rule, { ...githubValues, GitHubRepository: 'unused' }).length, 1);
  // The GitHub roles never fall back to SiteBucketPattern: the default can't deploy with them.
  assert.equal(failedAssertions(rule, { ...githubValues, SiteBucketName: 'unused' }).length, 1);
  assert.deepEqual(failedAssertions(rule, githubValues), []);
});

test('no pipeline role can update the toolkit or lift the freeze', () => {
  for (const name of pipelineRoles) {
    for (const { Action, Resource } of statements(name)) {
      const actionList = [Action].flat();
      if (actionList.some((action) => action.startsWith('cloudformation:'))) {
        assert.deepEqual([Resource].flat().map(resourceText), [stackSub], name);
      }
      for (const action of actionList) {
        assert.ok(!['s3:PutBucketPolicy', 's3:DeleteBucketPolicy'].includes(action), name);
        assert.ok(!action.includes('*') || name === 'GitHubFrontendRole', `${name}: ${action}`);
      }
    }
    assert.doesNotMatch(JSON.stringify(resources[name]), /PortfolioToolkit|FreezeAssets/, name);
  }
});

test('each GitHub role inline policy stays within the IAM inline size limit', () => {
  for (const name of Object.keys(githubRoles)) {
    const resolved = resources[name].Properties.Policies.map(({ PolicyName, PolicyDocument }) =>
      resolveWith({ PolicyName, PolicyDocument }, validationValues),
    ).join('');
    assert.ok(resolved.length <= 10240, `${name}: ${resolved.length} characters`);
  }
});

test('the Terraform plan role reads only the state object', () => {
  assert.deepEqual(pairs('GitHubTerraformPlanRole'), [
    `s3:GetObject ${stateKeySub}`,
    `s3:ListBucket ${stateBucketSub}`,
  ]);
  const list = statements('GitHubTerraformPlanRole').find(
    ({ Action }) => Action === 's3:ListBucket',
  );
  assert.deepEqual(list.Condition, {
    StringEquals: { 's3:prefix': 'cloudflare/terraform.tfstate' },
  });
  assert.doesNotMatch(JSON.stringify(resources.GitHubTerraformPlanRole), /tflock|s3:PutObject/);
});

test('the Terraform apply role writes only the state object and its lock file', () => {
  // The S3 backend with use_lockfile: list the key, read and write the state, and read, write and
  // delete the .tflock object. Never delete the state itself.
  assert.deepEqual(
    pairs('GitHubTerraformApplyRole'),
    [
      `s3:ListBucket ${stateBucketSub}`,
      `s3:GetObject ${stateKeySub}`,
      `s3:PutObject ${stateKeySub}`,
      `s3:GetObject ${lockKeySub}`,
      `s3:PutObject ${lockKeySub}`,
      `s3:DeleteObject ${lockKeySub}`,
    ].toSorted(),
  );
  const list = statements('GitHubTerraformApplyRole').find(
    ({ Action }) => Action === 's3:ListBucket',
  );
  assert.deepEqual(list.Condition, {
    StringEquals: { 's3:prefix': 'cloudflare/terraform.tfstate' },
  });
});

test('the state bucket is private, versioned, encrypted, SSL-only and retained', () => {
  const bucket = resources.TerraformStateBucket;
  assert.equal(bucket.Type, 'AWS::S3::Bucket');
  assert.equal(bucket.DeletionPolicy, 'Retain');
  assert.equal(bucket.UpdateReplacePolicy, 'Retain');
  const { Properties } = bucket;
  assert.deepEqual(Properties.BucketName, {
    'Fn::Sub': 'portfolio-${Qualifier}-tfstate-${AWS::AccountId}-${AWS::Region}',
  });
  assert.deepEqual(Properties.BucketEncryption, {
    ServerSideEncryptionConfiguration: [
      { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
    ],
  });
  assert.deepEqual(Properties.VersioningConfiguration, { Status: 'Enabled' });
  assert.deepEqual(Properties.LifecycleConfiguration.Rules, [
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
  ]);
  assert.deepEqual(Properties.OwnershipControls, {
    Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }],
  });
  assert.deepEqual(Properties.PublicAccessBlockConfiguration, {
    BlockPublicAcls: true,
    BlockPublicPolicy: true,
    IgnorePublicAcls: true,
    RestrictPublicBuckets: true,
  });
  const policy = resources.TerraformStateBucketPolicy;
  assert.equal(policy.Type, 'AWS::S3::BucketPolicy');
  // Removing or disabling the Terraform resources keeps the bucket, so it keeps its SSL-only policy.
  assert.equal(policy.DeletionPolicy, 'Retain');
  assert.equal(policy.UpdateReplacePolicy, 'Retain');
  assert.deepEqual(policy.Properties.Bucket, { Ref: 'TerraformStateBucket' });
  assert.deepEqual(policy.Properties.PolicyDocument.Statement, [
    {
      Effect: 'Deny',
      Principal: '*',
      Action: 's3:*',
      Resource: [{ 'Fn::Sub': stateBucketSub }, { 'Fn::Sub': stateBucketSub + '/*' }],
      Condition: { Bool: { 'aws:SecureTransport': 'false' } },
    },
  ]);
  assert.deepEqual(toolkit.Outputs.TerraformStateBucketName, {
    Condition: 'TerraformStateEnabled',
    Value: { Ref: 'TerraformStateBucket' },
  });
});

test('Terraform resources exist only under TerraformStateEnabled', () => {
  assert.deepEqual(toolkit.Conditions.TerraformStateEnabled, {
    'Fn::And': [
      { Condition: 'GitHubDeploy' },
      { 'Fn::Equals': [{ Ref: 'TerraformState' }, 'true'] },
    ],
  });
  const conditioned = Object.entries(resources)
    .filter(([, resource]) => resource.Condition === 'TerraformStateEnabled')
    .map(([name]) => name)
    .toSorted();
  assert.deepEqual(conditioned, terraformResources.toSorted());
});

test('TerraformState requires the GitHub subject prefix', () => {
  const rule = toolkit.Rules.TerraformStateNeedsGitHub;
  assert.ok(rule, 'TerraformStateNeedsGitHub rule is required');
  assert.deepEqual(
    failedAssertions(rule, { TerraformState: 'false', GitHubSubjectPrefix: 'unused' }),
    [],
  );
  assert.equal(
    failedAssertions(rule, { TerraformState: 'true', GitHubSubjectPrefix: 'unused' }).length,
    1,
  );
  assert.deepEqual(failedAssertions(rule, { TerraformState: 'true', ...githubValues }), []);
});
