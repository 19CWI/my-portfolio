import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  changeSetName,
  cliOptions,
  decodeTemplate,
  freezeGate,
  main,
  redact,
} from './freeze-assets.mjs';

const ACCOUNT = '123456789012';
const STACK_ID = `arn:aws:cloudformation:us-east-1:${ACCOUNT}:stack/PortfolioToolkit/0f4c1e2a-aaaa-bbbb-cccc-444455556666`;
const NAME_PATTERN = /^freeze-assets-(true|false)-\d{8}-\d{6}-[0-9a-f]{6}$/;
const template = {
  Parameters: { FreezeAssets: { Type: 'String' } },
  Resources: {
    WorkloadBoundary: { Type: 'AWS::IAM::ManagedPolicy', Properties: {} },
    StagingBucketPolicy: {
      Type: 'AWS::S3::BucketPolicy',
      Properties: { PolicyDocument: { Statement: [{ Sid: 'A' }, { Sid: 'B' }] } },
    },
  },
};
/** The same template with its keys in another order: structurally equal. */
const reordered = {
  Resources: {
    StagingBucketPolicy: {
      Properties: { PolicyDocument: { Statement: [{ Sid: 'A' }, { Sid: 'B' }] } },
      Type: 'AWS::S3::BucketPolicy',
    },
    WorkloadBoundary: { Properties: {}, Type: 'AWS::IAM::ManagedPolicy' },
  },
  Parameters: { FreezeAssets: { Type: 'String' } },
};
/** The bucket policy document itself changed: the same single row, a different template. */
const tampered = structuredClone(template);
tampered.Resources.StagingBucketPolicy.Properties.PolicyDocument.Statement.push({ Sid: 'Allow' });

const currentParameters = (freeze) => [
  { ParameterKey: 'FreezeAssets', ParameterValue: freeze },
  { ParameterKey: 'Qualifier', ParameterValue: 'portfolio' },
  { ParameterKey: 'PrepareOperatorArn', ParameterValue: `arn:aws:iam::${ACCOUNT}:role/prepare` },
];
const stack = (freeze, overrides = {}) => ({
  StackId: STACK_ID,
  StackStatus: 'UPDATE_COMPLETE',
  Parameters: currentParameters(freeze),
  ...overrides,
});
const stagingRow = (overrides = {}) => ({
  Type: 'Resource',
  ResourceChange: {
    Action: 'Modify',
    LogicalResourceId: 'StagingBucketPolicy',
    PhysicalResourceId: 'cdk-portfolio-assets-' + ACCOUNT,
    ResourceType: 'AWS::S3::BucketPolicy',
    Replacement: 'False',
    Scope: ['Properties'],
    Details: [],
    ...overrides,
  },
});
/** The shape `describe-change-set` returned for the live freezes. */
const changeSet = (want, overrides = {}) => ({
  ChangeSetId: `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/freeze-assets-x/y`,
  StackName: 'PortfolioToolkit',
  StackId: STACK_ID,
  Status: 'CREATE_COMPLETE',
  ExecutionStatus: 'AVAILABLE',
  Parameters: currentParameters(want),
  Changes: [stagingRow()],
  ...overrides,
});
const gateInput = (want, overrides = {}) => ({
  changeSet: changeSet(want),
  stack: stack(want === 'true' ? 'false' : 'true'),
  want,
  deployedTemplate: template,
  proposedTemplate: reordered,
  ...overrides,
});

test('the gate passes the real freeze shape and prints its lines', () => {
  const { ok, lines } = freezeGate(gateInput('true'));
  assert.equal(ok, true);
  assert.deepEqual(lines, [
    'change set PortfolioToolkit CREATE_COMPLETE AVAILABLE',
    'stack id: same',
    'template: unchanged',
    'params changed: FreezeAssets=true',
    'row Modify StagingBucketPolicy AWS::S3::BucketPolicy Replacement=False',
  ]);
  assert.equal(freezeGate(gateInput('false')).ok, true);
});

test('the gate fails on any other change set', () => {
  const extraParameter = changeSet('true');
  extraParameter.Parameters[1] = { ParameterKey: 'Qualifier', ParameterValue: 'other' };
  const otherArn = changeSet('true');
  otherArn.Parameters[2] = {
    ParameterKey: 'PrepareOperatorArn',
    ParameterValue: `arn:aws:iam::${ACCOUNT}:role/other`,
  };
  const cases = {
    'an extra parameter change': extraParameter,
    'a second row': changeSet('true', {
      Changes: [
        stagingRow(),
        stagingRow({
          LogicalResourceId: 'WorkloadBoundary',
          ResourceType: 'AWS::IAM::ManagedPolicy',
        }),
      ],
    }),
    'no row': changeSet('true', { Changes: [] }),
    'a replacement': changeSet('true', { Changes: [stagingRow({ Replacement: 'True' })] }),
    'a conditional replacement': changeSet('true', {
      Changes: [stagingRow({ Replacement: 'Conditional' })],
    }),
    'another resource': changeSet('true', {
      Changes: [stagingRow({ LogicalResourceId: 'StagingBucket' })],
    }),
    'a wrong stack': changeSet('true', { StackName: 'PortfolioStack' }),
    'another stack ID': changeSet('true', { StackId: STACK_ID.replace('aaaa', 'dddd') }),
    'an unavailable change set': changeSet('true', { ExecutionStatus: 'UNAVAILABLE' }),
    'a failed change set': changeSet('true', { Status: 'FAILED' }),
    'a truncated change set': changeSet('true', { NextToken: 'more' }),
  };
  for (const [name, candidate] of Object.entries(cases)) {
    assert.equal(freezeGate(gateInput('true', { changeSet: candidate })).ok, false, name);
  }
  assert.equal(freezeGate(gateInput('true', { want: 'false' })).ok, false, 'a wrong target');
  assert.equal(
    freezeGate(gateInput('true', { stack: stack('true') })).ok,
    false,
    'no parameter change',
  );
  const changed = freezeGate(gateInput('true', { proposedTemplate: tampered }));
  assert.equal(changed.ok, false, 'a changed template with the expected single row');
  assert.ok(changed.lines.includes('template: CHANGED'));
  const otherId = freezeGate(
    gateInput('true', { stack: stack('false', { StackId: STACK_ID.replace('aaaa', 'eeee') }) }),
  );
  assert.equal(otherId.ok, false, 'a stack ID other than the stack read');
  assert.ok(otherId.lines.includes('stack id: DIFFERENT'));
  const { lines } = freezeGate(gateInput('true', { changeSet: otherArn }));
  assert.ok(lines.includes('params changed: FreezeAssets=true PrepareOperatorArn=<changed>'));
  assert.ok(!lines.join('\n').includes('arn:'));
});

test('a template decodes from a JSON string or an object', () => {
  assert.deepEqual(decodeTemplate(JSON.stringify(template, null, 2)), template);
  assert.deepEqual(decodeTemplate(template), template);
  assert.throws(() => decodeTemplate('Resources: {}'), /not JSON/);
  assert.throws(() => decodeTemplate(null), /no template/);
});

test('the change-set name is unique, caller-owned and valid for CloudFormation', () => {
  const name = changeSetName('true', new Date(Date.UTC(2026, 11, 11, 9, 5, 7)), 'a1b2c3');
  assert.equal(name, 'freeze-assets-true-20261211-090507-a1b2c3');
  assert.match(changeSetName('false'), NAME_PATTERN);
  assert.notEqual(changeSetName('true'), changeSetName('true'));
  // CloudFormation: [a-zA-Z][-a-zA-Z0-9]*, at most 128 characters.
  assert.match(changeSetName('false'), /^[a-zA-Z][-a-zA-Z0-9]{0,127}$/);
});

test('redact masks ARNs and account IDs', () => {
  assert.equal(redact(`account ${ACCOUNT} ${STACK_ID}`), 'account <account> <arn>');
});

test('the options are the target and the profile and region', () => {
  assert.deepEqual(cliOptions(['true']), { want: 'true', profile: 'admin', region: 'us-east-1' });
  assert.deepEqual(cliOptions(['false', '--profile', 'ops', '--region', 'ca-central-1']), {
    want: 'false',
    profile: 'ops',
    region: 'ca-central-1',
  });
  for (const argv of [
    [],
    ['yes'],
    ['true', 'false'],
    ['true', '--profile'],
    ['true', '--x', 'y'],
  ]) {
    assert.equal(cliOptions(argv), undefined, argv.join(' '));
  }
});

const cliError = (args, stderr) => {
  const error = new Error(`Command failed: aws ${args.join(' ')}`);
  error.status = 255;
  error.stdout = '';
  error.stderr = stderr;
  return error;
};

/**
 * A stub `aws` for one freeze run: it records every call and never reaches AWS. `fail` maps a
 * command (`create-change-set`, `wait change-set-create-complete`, …) to the stderr it fails with.
 */
function stubAws({
  status = 'UPDATE_COMPLETE',
  freeze = 'false',
  available = 0,
  deployedBody = template,
  proposedBody = JSON.stringify(reordered),
  describeChangeSet,
  stackId = STACK_ID,
  fail = {},
} = {}) {
  const calls = [];
  const state = { status, freeze, reads: 0 };
  const aws = (args) => {
    calls.push(args);
    const command = args[1] === 'wait' ? `wait ${args[2]}` : args[1];
    if (fail[command] !== undefined) throw cliError(args, fail[command]);
    switch (command) {
      case 'describe-stacks':
        state.reads += 1;
        return JSON.stringify({
          StackId: state.reads === 2 ? stackId : STACK_ID,
          StackStatus: state.status,
          Parameters: currentParameters(state.freeze),
        });
      case 'list-change-sets':
        return JSON.stringify(
          Array.from({ length: available + 1 }, (_, index) => ({
            ChangeSetName: `c${index}`,
            ExecutionStatus: index < available ? 'AVAILABLE' : 'EXECUTE_COMPLETE',
          })),
        );
      case 'get-template':
        return JSON.stringify(args.includes('--change-set-name') ? proposedBody : deployedBody);
      case 'create-change-set':
        return JSON.stringify({
          Id: `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/x/y`,
          StackId: STACK_ID,
        });
      case 'describe-change-set':
        return JSON.stringify(
          describeChangeSet ?? changeSet(state.freeze === 'true' ? 'false' : 'true'),
        );
      case 'execute-change-set':
        state.freeze = state.freeze === 'true' ? 'false' : 'true';
        return '';
      case 'wait change-set-create-complete':
      case 'wait stack-update-complete':
      case 'delete-change-set':
        return '';
      default:
        throw new Error('unexpected call ' + command);
    }
  };
  return { aws, calls };
}

async function run(argv, stub, answer = 'execute') {
  const lines = [];
  const prompts = [];
  let code;
  let error;
  try {
    code = await main(argv, {
      aws: stub.aws,
      log: (line) => lines.push(line),
      prompt: async (question) => {
        prompts.push(question);
        return typeof answer === 'function' ? answer() : answer;
      },
    });
  } catch (thrown) {
    error = thrown;
  }
  return { code, error, lines, prompts, output: lines.join('\n') };
}

const commands = (calls) => calls.map((args) => (args[1] === 'wait' ? `wait ${args[2]}` : args[1]));
const option = (args, name) => args[args.indexOf(name) + 1];
const createdName = (stub) =>
  option(
    stub.calls.find((args) => args[1] === 'create-change-set'),
    '--change-set-name',
  );
const assertMasked = (output) => {
  assert.ok(!output.includes('arn:'), output);
  assert.ok(!/\d{12}/.test(output), output);
};
/** The owned change set was deleted by name and stack, and nothing was executed. */
const assertDeletedNotExecuted = (stub) => {
  const name = createdName(stub);
  assert.match(name, NAME_PATTERN);
  const deletes = stub.calls.filter((args) => args[1] === 'delete-change-set');
  assert.equal(deletes.length, 1, 'exactly one delete');
  assert.equal(option(deletes[0], '--change-set-name'), name);
  assert.equal(option(deletes[0], '--stack-name'), 'PortfolioToolkit');
  assert.ok(!commands(stub.calls).includes('execute-change-set'));
};

test('usage exits 2 without calling AWS', async () => {
  for (const argv of [[], ['maybe']]) {
    const stub = stubAws();
    const { code, output } = await run(argv, stub);
    assert.equal(code, 2);
    assert.match(output, /Usage: node infra\/bootstrap\/freeze-assets\.mjs true\|false/);
    assert.deepEqual(stub.calls, []);
  }
});

test('a confirmed freeze creates, gates and executes its own change set', async () => {
  const stub = stubAws();
  const result = await run(['true'], stub);
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(commands(stub.calls), [
    'describe-stacks',
    'list-change-sets',
    'get-template',
    'create-change-set',
    'wait change-set-create-complete',
    'describe-change-set',
    'describe-stacks',
    'get-template',
    'execute-change-set',
    'wait stack-update-complete',
    'describe-stacks',
  ]);
  const create = stub.calls.find((args) => args[1] === 'create-change-set');
  const name = createdName(stub);
  assert.match(name, /^freeze-assets-true-\d{8}-\d{6}-[0-9a-f]{6}$/);
  for (const flag of ['--use-previous-template', 'CAPABILITY_NAMED_IAM']) {
    assert.ok(create.includes(flag), flag);
  }
  assert.equal(option(create, '--stack-name'), 'PortfolioToolkit');
  assert.equal(option(create, '--change-set-type'), 'UPDATE');
  assert.ok(!create.includes('--template-body') && !create.includes('--template-url'));
  // FreezeAssets is the only value sent: every other key keeps its previous value.
  const parameters = create.slice(create.indexOf('--parameters') + 1, create.indexOf('--profile'));
  assert.deepEqual(parameters, [
    'ParameterKey=FreezeAssets,ParameterValue=true',
    'ParameterKey=Qualifier,UsePreviousValue=true',
    'ParameterKey=PrepareOperatorArn,UsePreviousValue=true',
  ]);
  assert.ok(!parameters.join(' ').includes('portfolio'));
  for (const command of [
    'wait change-set-create-complete',
    'describe-change-set',
    'execute-change-set',
  ]) {
    const args = stub.calls[commands(stub.calls).indexOf(command)];
    assert.equal(option(args, '--change-set-name'), name, command);
    assert.equal(option(args, '--stack-name'), 'PortfolioToolkit', command);
  }
  const [deployedRead, proposedRead] = stub.calls.filter((args) => args[1] === 'get-template');
  assert.equal(option(deployedRead, '--template-stage'), 'Original');
  assert.ok(!deployedRead.includes('--change-set-name'));
  assert.equal(option(proposedRead, '--template-stage'), 'Original');
  assert.equal(option(proposedRead, '--change-set-name'), name);
  for (const args of stub.calls) {
    assert.deepEqual(args.slice(args.indexOf('--profile'), args.indexOf('--profile') + 4), [
      '--profile',
      'admin',
      '--region',
      'us-east-1',
    ]);
  }
  assert.deepEqual(result.prompts, ["Type 'execute' to set FreezeAssets=true: "]);
  assert.match(result.output, /template: unchanged\n/);
  assert.match(result.output, /GATE: ok/);
  assert.match(result.output, /PortfolioToolkit: UPDATE_COMPLETE, FreezeAssets=true$/);
  assertMasked(result.output);
});

test('the preflight refuses an unsettled toolkit, the current value or a waiting change set', async () => {
  for (const [name, options, argv] of [
    ['in progress', { status: 'UPDATE_IN_PROGRESS' }, ['true']],
    ['rolled back', { status: 'UPDATE_ROLLBACK_COMPLETE' }, ['true']],
    ['already frozen', { freeze: 'true' }, ['true']],
    ['already open', { freeze: 'false' }, ['false']],
    ['a change set is available', { available: 1 }, ['true']],
  ]) {
    const stub = stubAws(options);
    const result = await run(argv, stub);
    assert.equal(result.code, 1, name);
    assert.match(result.output, /^STOP: /m, name);
    assert.ok(!commands(stub.calls).includes('create-change-set'), name);
    assert.ok(!commands(stub.calls).includes('delete-change-set'), name);
  }
});

test('a deployed template that is not the toolkit stops before any change set', async () => {
  const stub = stubAws({ deployedBody: JSON.stringify({ Resources: { Other: {} } }) });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: Expected the PortfolioToolkit template/);
  assert.ok(!commands(stub.calls).includes('create-change-set'));
});

test('an error from create-change-set stops and deletes by the owned name', async () => {
  const stub = stubAws({
    fail: { 'create-change-set': `An error occurred (Throttling) for ${ACCOUNT}` },
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws create-change-set failed: .*Throttling/);
  assertDeletedNotExecuted(stub);
  assert.deepEqual(result.prompts, []);
  assertMasked(result.output);
});

test('a change set that was never created is fine to fail deleting', async () => {
  const stub = stubAws({
    fail: {
      'create-change-set': 'An error occurred (ValidationError)',
      'delete-change-set': `An error occurred (ChangeSetNotFound) when calling the DeleteChangeSet operation: ChangeSet [freeze-assets-x] does not exist`,
    },
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /No change set to delete\.$/);
  assert.ok(!/could not delete/.test(result.output));
  assertDeletedNotExecuted(stub);
});

test('a name that already exists belongs to another run, so it is never deleted', async () => {
  const stub = stubAws({
    fail: {
      'create-change-set':
        'An error occurred (AlreadyExistsException) when calling the CreateChangeSet operation',
    },
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws create-change-set failed: .*AlreadyExists/);
  const ran = commands(stub.calls);
  assert.ok(!ran.includes('delete-change-set'));
  assert.ok(!ran.includes('execute-change-set'));
});

test('a failing create waiter stops and deletes the owned change set', async () => {
  const stub = stubAws({
    fail: {
      'wait change-set-create-complete':
        'Waiter ChangeSetCreateComplete failed: Waiter encountered a terminal failure state',
    },
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws wait change-set-create-complete failed/);
  assert.match(result.output, /Change set deleted\.$/);
  assertDeletedNotExecuted(stub);
  assert.ok(!commands(stub.calls).includes('describe-change-set'));
  assert.deepEqual(result.prompts, []);
});

test('a proposed template other than the deployed one is refused and deleted', async () => {
  // The change set still shows the single expected StagingBucketPolicy row.
  const stub = stubAws({ proposedBody: tampered });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /template: CHANGED/);
  assert.match(
    result.output,
    /row Modify StagingBucketPolicy AWS::S3::BucketPolicy Replacement=False/,
  );
  assert.match(result.output, /GATE: UNEXPECTED/);
  assertDeletedNotExecuted(stub);
  assert.deepEqual(result.prompts, []);
});

test('a change set for another stack ID is refused and deleted', async () => {
  const stub = stubAws({ stackId: STACK_ID.replace('aaaa', 'ffff') });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /stack id: DIFFERENT/);
  assertDeletedNotExecuted(stub);
  assert.deepEqual(result.prompts, []);
  assertMasked(result.output);
});

test('an unexpected change set is deleted and never executed', async () => {
  const stub = stubAws({
    describeChangeSet: changeSet('true', {
      Changes: [stagingRow(), stagingRow({ LogicalResourceId: 'Other' })],
    }),
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /GATE: UNEXPECTED/);
  assert.match(
    result.output,
    /STOP: unexpected change set \(not executed\)\nChange set deleted\.$/,
  );
  assertDeletedNotExecuted(stub);
  assert.deepEqual(result.prompts, []);
  assertMasked(result.output);
});

test('anything but "execute" at the prompt deletes the change set', async () => {
  for (const answer of ['', 'yes', 'Execute', 'execute it']) {
    const stub = stubAws();
    const result = await run(['true'], stub, answer);
    assert.equal(result.code, 1, answer);
    assert.match(result.output, /STOP: not confirmed\nChange set deleted\.$/);
    assertDeletedNotExecuted(stub);
  }
});

test('a failing describe-change-set or stack re-read deletes the change set', async () => {
  for (const fail of [
    { 'describe-change-set': `An error occurred (Throttling) for ${ACCOUNT}` },
    { 'get-template': 'An error occurred (Throttling)' },
  ]) {
    const stub = stubAws({ fail });
    const result = await run(['true'], stub);
    assert.equal(result.code, 1, Object.keys(fail)[0]);
    // A deployed-template read failure stops before the change set exists.
    if (fail['get-template']) {
      assert.ok(!commands(stub.calls).includes('create-change-set'));
      continue;
    }
    assert.match(result.output, /STOP: aws describe-change-set failed: .*Throttling/);
    assertDeletedNotExecuted(stub);
    assertMasked(result.output);
  }
  const stub = stubAws();
  const aws = stub.aws;
  let reads = 0;
  stub.aws = (args) => {
    if (args[1] === 'describe-stacks' && ++reads === 2) {
      stub.calls.push(args);
      throw cliError(args, `An error occurred (Throttling) for ${ACCOUNT}`);
    }
    return aws(args);
  };
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws describe-stacks failed/);
  assertDeletedNotExecuted(stub);
  assertMasked(result.output);
});

test('a failing proposed-template read deletes the change set', async () => {
  const stub = stubAws();
  const aws = stub.aws;
  stub.aws = (args) => {
    if (args[1] === 'get-template' && args.includes('--change-set-name')) {
      stub.calls.push(args);
      throw cliError(args, 'An error occurred (Throttling)');
    }
    return aws(args);
  };
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws get-template failed/);
  assertDeletedNotExecuted(stub);
});

test('a rejected prompt deletes the change set and keeps the error', async () => {
  const stub = stubAws();
  const result = await run(['true'], stub, () => Promise.reject(new Error('stdin closed')));
  assert.equal(result.error?.message, 'stdin closed');
  assertDeletedNotExecuted(stub);
  assert.match(result.output, /Change set deleted\.$/);
  assertMasked(result.output);
});

test('a failed delete is reported without masking the original stop', async () => {
  const stub = stubAws({
    fail: {
      'describe-change-set': 'An error occurred (Throttling)',
      'delete-change-set': `An error occurred (AccessDenied) for ${ACCOUNT}`,
    },
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws describe-change-set failed/);
  assert.match(
    result.output,
    /STOP: could not delete the change set: aws delete-change-set failed: .*AccessDenied/,
  );
  assert.ok(!commands(stub.calls).includes('execute-change-set'));
  assertMasked(result.output);

  const rejected = stubAws({ fail: { 'delete-change-set': 'An error occurred (AccessDenied)' } });
  const thrown = await run(['true'], rejected, () => Promise.reject(new Error('stdin closed')));
  assert.equal(thrown.error?.message, 'stdin closed');
  assert.match(thrown.output, /STOP: could not delete the change set/);
});

test('after the execute call the change set is never deleted', async () => {
  for (const fail of [
    { 'execute-change-set': 'An error occurred (Throttling)' },
    { 'wait stack-update-complete': 'Waiter StackUpdateComplete failed' },
  ]) {
    const stub = stubAws({ fail });
    const result = await run(['true'], stub);
    assert.equal(result.code, 1, Object.keys(fail)[0]);
    assert.ok(!commands(stub.calls).includes('delete-change-set'), Object.keys(fail)[0]);
  }
});
