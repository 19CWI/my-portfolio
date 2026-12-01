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
