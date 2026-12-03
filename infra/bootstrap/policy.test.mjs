import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolkit } from './toolkit.mjs';

const resources = toolkit.Resources;
const statements = (role) =>
  resources[role].Properties.Policies.flatMap((policy) => policy.PolicyDocument.Statement);
const actions = (role) => statements(role).flatMap((statement) => statement.Action);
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
  })) {
    const grant = execution.find((statement) => statement.Sid === sid);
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
  assert.deepEqual(principal('PrepareRole'), { AWS: { Ref: 'PrepareOperatorArn' } });
  assert.deepEqual(principal('ExecuteRole'), { AWS: { Ref: 'ExecuteOperatorArn' } });
  assert.deepEqual(principal('FilePublishingRole'), {
    AWS: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] },
  });
  assert.deepEqual(principal('CloudFormationExecutionRole'), {
    Service: 'cloudformation.amazonaws.com',
  });
  assert.ok(actions('PrepareRole').includes('cloudformation:CreateChangeSet'));
  // On updates CDK deletes its earlier change sets before creating a new one.
  assert.ok(actions('PrepareRole').includes('cloudformation:DeleteChangeSet'));
  for (const action of ['ExecuteChangeSet', 'CreateStack', 'UpdateStack', 'DeleteStack']) {
    assert.ok(!actions('PrepareRole').includes('cloudformation:' + action));
  }
  assert.ok(actions('ExecuteRole').includes('cloudformation:ExecuteChangeSet'));
  for (const action of [
    'cloudformation:CreateChangeSet',
    's3:PutObject',
    'iam:PassRole',
    'sts:AssumeRole',
  ]) {
    assert.ok(!actions('ExecuteRole').includes(action));
  }
  assert.ok(actions('FilePublishingRole').includes('s3:PutObject'));
  assert.ok(!actions('FilePublishingRole').includes('s3:DeleteObject'));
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

test('the execution role can publish the BucketDeployment CLI layers it creates', () => {
  // CloudFormation names an unnamed LayerVersion after its logical ID, e.g.
  // SiteDeployStaticAwsCliLayer354EE0C7, without the stack-name prefix.
  const layers = statements('CloudFormationExecutionRole').find(
    (statement) => statement.Sid === 'DeploymentLayers',
  );
  const patterns = layers.Resource.map((value) => value['Fn::Sub'].split(':layer:')[1]);
  const matches = (name) =>
    patterns.some((pattern) =>
      new RegExp('^' + pattern.replaceAll('*', '.*').replaceAll('$', '\\$') + '$').test(name),
    );
  assert.ok(layers.Action.includes('lambda:PublishLayerVersion'));
  for (const name of [
    'SiteDeployStaticAwsCliLayer354EE0C7',
    'SiteDeployShellAwsCliLayer033F91C4',
  ]) {
    assert.ok(matches(name), name);
    assert.ok(matches(name + ':3'), name + ':3');
  }
  assert.ok(!matches('SomeOtherLayer'));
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
