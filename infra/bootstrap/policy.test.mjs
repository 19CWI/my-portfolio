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

test('mail DNS changes are limited to DKIM, MAIL FROM and DMARC names and types', () => {
  const domain = 'example.com';
  const resolve = (value) =>
    (typeof value === 'string' ? value : (value['Fn::Sub'] ?? `\${${value.Ref}}`)).replaceAll(
      '${DomainName}',
      domain,
    );
  const recordStatements = [
    ...statements('CloudFormationExecutionRole'),
    ...alarmStatements,
    ...mailStatements,
  ].filter((statement) => [statement.Action].flat().includes('route53:ChangeResourceRecordSets'));
  const allowed = (name, type) =>
    recordStatements.some((statement) => {
      const names =
        statement.Condition['ForAllValues:StringLike'][
          'route53:ChangeResourceRecordSetsNormalizedRecordNames'
        ].map(resolve);
      const types =
        statement.Condition['ForAllValues:StringEquals'][
          'route53:ChangeResourceRecordSetsRecordTypes'
        ];
      return (
        names.some((pattern) =>
          new RegExp('^' + pattern.replaceAll('.', '\\.').replaceAll('*', '.*') + '$').test(name),
        ) && types.includes(type)
      );
    });
  for (const [name, type] of [
    ['abc123._domainkey.example.com', 'CNAME'],
    ['mail.example.com', 'MX'],
    ['mail.example.com', 'TXT'],
    ['_dmarc.example.com', 'TXT'],
    ['example.com', 'A'],
    ['_x.example.com', 'CNAME'],
  ]) {
    assert.ok(allowed(name, type), `${name} ${type} must be allowed`);
  }
  for (const [name, type] of [
    ['example.com', 'TXT'],
    ['example.com', 'MX'],
    ['www.example.com', 'MX'],
    ['mail.example.com', 'CNAME'],
    ['abc._domainkey.example.com', 'TXT'],
    ['other.example.com', 'TXT'],
  ]) {
    assert.ok(!allowed(name, type), `${name} ${type} must be denied`);
  }
});

test('the resolved mail-domain policy stays within the managed policy size limit', () => {
  const values = {
    'AWS::Partition': 'aws',
    'AWS::Region': 'us-east-1',
    'AWS::AccountId': '123456789012',
    DomainName: 'iwamototech.ca',
    HostedZoneId: 'Z0123456789ABCDEFGHIJ',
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
