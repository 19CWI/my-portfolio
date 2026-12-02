import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolkit } from './toolkit.mjs';

const resources = toolkit.Resources;
const statements = (role) =>
  resources[role].Properties.Policies.flatMap((policy) => policy.PolicyDocument.Statement);
const actions = (role) => statements(role).flatMap((statement) => statement.Action);
const principal = (role) =>
  resources[role].Properties.AssumeRolePolicyDocument.Statement[0].Principal;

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
