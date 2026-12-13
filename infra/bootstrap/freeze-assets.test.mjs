import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  ask,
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
const CHANGE_SET_ID = `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/freeze-assets-true-20261212-010203-a1b2c3/5d0b1c2a-1111-2222-3333-444455556666`;
const changeSet = (want, overrides = {}) => ({
  ChangeSetId: CHANGE_SET_ID,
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
  created: { Id: CHANGE_SET_ID, StackId: STACK_ID },
  preflightStackId: STACK_ID,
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
    'change set id: same',
    'stack id: same',
    'template: unchanged',
    'params changed: FreezeAssets=true',
    'row Modify StagingBucketPolicy AWS::S3::BucketPolicy Replacement=False',
  ]);
  assert.equal(freezeGate(gateInput('false')).ok, true);
});

test('the gate binds to the created change set and the preflight stack', () => {
  const other = STACK_ID.replace('aaaa', '9999');
  const describedOther = freezeGate(
    gateInput('true', {
      changeSet: changeSet('true', { ChangeSetId: CHANGE_SET_ID.replace('5d0b', '6e1c') }),
    }),
  );
  assert.equal(describedOther.ok, false, 'a described ChangeSetId other than the created Id');
  assert.ok(describedOther.lines.includes('change set id: DIFFERENT'));
  for (const [name, overrides] of [
    ['the create response StackId', { created: { Id: CHANGE_SET_ID, StackId: other } }],
    ['the preflight StackId', { preflightStackId: other }],
    ['no create response', { created: undefined }],
  ]) {
    const result = freezeGate(gateInput('true', overrides));
    assert.equal(result.ok, false, name);
  }
  assert.ok(
    freezeGate(gateInput('true', { preflightStackId: other })).lines.includes(
      'stack id: DIFFERENT',
    ),
  );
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

/** The ARN CloudFormation issues for a change set created with `name`. */
const arnFor = (name) =>
  `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/${name}/5d0b1c2a-1111-2222-3333-444455556666`;

/**
 * A stub `aws` for one freeze run: it records every call and never reaches AWS. `fail` maps a
 * command (`create-change-set`, `wait change-set-create-complete`, …) to the stderr it fails with:
 * a string fails every call, an array fails the nth call with its nth entry (none: succeeds).
 */
function stubAws({
  status = 'UPDATE_COMPLETE',
  freeze = 'false',
  available = 0,
  summaries = [],
  deployedBody = template,
  proposedBody = JSON.stringify(reordered),
  createResponse,
  describeChangeSet,
  stackId = STACK_ID,
  fail = {},
} = {}) {
  const calls = [];
  const state = { status, freeze, reads: 0, arn: undefined, counts: {} };
  const aws = (args) => {
    calls.push(args);
    const command = args[1] === 'wait' ? `wait ${args[2]}` : args[1];
    const nth = (state.counts[command] = (state.counts[command] ?? 0) + 1) - 1;
    const failure = Array.isArray(fail[command]) ? fail[command][nth] : fail[command];
    if (failure !== undefined) throw cliError(args, failure);
    switch (command) {
      case 'describe-stacks':
        state.reads += 1;
        return JSON.stringify({
          StackId: state.reads === 2 ? stackId : STACK_ID,
          StackStatus: state.status,
          Parameters: currentParameters(state.freeze),
        });
      case 'list-change-sets':
        return JSON.stringify([
          ...Array.from({ length: available + 1 }, (_, index) => ({
            ChangeSetName: `c${index}`,
            Status: 'CREATE_COMPLETE',
            ExecutionStatus: index < available ? 'AVAILABLE' : 'EXECUTE_COMPLETE',
          })),
          ...summaries,
        ]);
      case 'get-template':
        return JSON.stringify(args.includes('--change-set-name') ? proposedBody : deployedBody);
      case 'create-change-set':
        state.arn = arnFor(option(args, '--change-set-name'));
        return createResponse ?? JSON.stringify({ Id: state.arn, StackId: STACK_ID });
      case 'describe-change-set':
        return JSON.stringify(
          describeChangeSet ?? {
            ...changeSet(state.freeze === 'true' ? 'false' : 'true'),
            ChangeSetId: state.arn,
          },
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
/**
 * The owned change set was deleted (`deletes` times) and nothing was executed: by its ARN once
 * the create call returned it, otherwise by the generated name on the toolkit stack.
 */
const assertDeletedNotExecuted = (stub, { by = 'arn', deletes: count = 1 } = {}) => {
  const name = createdName(stub);
  assert.match(name, NAME_PATTERN);
  const deletes = stub.calls.filter((args) => args[1] === 'delete-change-set');
  assert.equal(deletes.length, count, `exactly ${count} delete(s)`);
  for (const args of deletes) {
    if (by === 'arn') {
      assert.equal(option(args, '--change-set-name'), arnFor(name));
      assert.ok(!args.includes('--stack-name'));
    } else {
      assert.equal(option(args, '--change-set-name'), name);
      assert.equal(option(args, '--stack-name'), 'PortfolioToolkit');
    }
  }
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
  // Every call after the create uses the ARN it returned, never the name again.
  const after = stub.calls.slice(commands(stub.calls).indexOf('create-change-set') + 1);
  const bound = after.filter((args) => args.includes('--change-set-name'));
  assert.deepEqual(commands(bound), [
    'wait change-set-create-complete',
    'describe-change-set',
    'get-template',
    'execute-change-set',
  ]);
  for (const args of bound) {
    assert.equal(option(args, '--change-set-name'), arnFor(name), args[1]);
    assert.ok(!args.includes('--stack-name'), args[1]);
  }
  const [deployedRead, proposedRead] = stub.calls.filter((args) => args[1] === 'get-template');
  assert.equal(option(deployedRead, '--template-stage'), 'Original');
  assert.ok(!deployedRead.includes('--change-set-name'));
  assert.equal(option(proposedRead, '--template-stage'), 'Original');
  assert.match(result.output, /change set id: same\nstack id: same\n/);
  assert.ok(result.lines.includes(`Change set ${name}`));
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

test('the preflight refuses a toolkit change set that is pending or in use', async () => {
  for (const [status, executionStatus, condition] of [
    ['CREATE_IN_PROGRESS', 'UNAVAILABLE', 'CREATE_IN_PROGRESS'],
    ['CREATE_PENDING', 'UNAVAILABLE', 'CREATE_PENDING'],
    ['CREATE_COMPLETE', 'AVAILABLE', 'AVAILABLE'],
    ['CREATE_COMPLETE', 'EXECUTE_IN_PROGRESS', 'EXECUTE_IN_PROGRESS'],
  ]) {
    const stub = stubAws({
      summaries: [
        { ChangeSetName: 'freeze-assets-old', Status: status, ExecutionStatus: executionStatus },
      ],
    });
    const result = await run(['true'], stub);
    assert.equal(result.code, 1, condition);
    assert.ok(result.lines.includes(`STOP: a toolkit change set is ${condition}`), result.output);
    assert.ok(!result.output.includes('freeze-assets-old'), 'names the condition, not the set');
    assert.ok(!commands(stub.calls).includes('create-change-set'), condition);
  }
  // Finished or failed sets don't block.
  const stub = stubAws({
    summaries: [
      { ChangeSetName: 'a', Status: 'FAILED', ExecutionStatus: 'UNAVAILABLE' },
      { ChangeSetName: 'b', Status: 'CREATE_COMPLETE', ExecutionStatus: 'EXECUTE_COMPLETE' },
      { ChangeSetName: 'c', Status: 'CREATE_COMPLETE', ExecutionStatus: 'OBSOLETE' },
    ],
  });
  assert.equal((await run(['true'], stub)).code, 0);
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
  assertDeletedNotExecuted(stub, { by: 'name' });
  assert.deepEqual(result.prompts, []);
  assertMasked(result.output);
});

test('a malformed or empty create response stops and deletes by the owned name', async () => {
  for (const createResponse of [
    '',
    'not json',
    '{}',
    JSON.stringify({ StackId: STACK_ID }),
    JSON.stringify({ Id: 'freeze-assets-x', StackId: STACK_ID }),
    JSON.stringify({ Id: arnFor('someone-else'), StackId: STACK_ID }),
    JSON.stringify({ Id: arnFor('x').replace('changeSet/x', 'changeSet/'), StackId: 7 }),
  ]) {
    const stub = stubAws({ createResponse });
    const result = await run(['true'], stub);
    assert.equal(result.code, 1, createResponse);
    assert.match(result.output, /STOP: aws create-change-set returned/, createResponse);
    assert.ok(!commands(stub.calls).includes('wait change-set-create-complete'), createResponse);
    assertDeletedNotExecuted(stub, { by: 'name' });
    assertMasked(result.output);
  }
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
  assertDeletedNotExecuted(stub, { by: 'name' });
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

const STILL_CREATING =
  'An error occurred (InvalidChangeSetStatus) when calling the DeleteChangeSet operation: Cannot delete ChangeSet in status CREATE_IN_PROGRESS';

test('a set still being created is waited for once, then deleted on one retry', async () => {
  const stub = stubAws({
    fail: {
      'wait change-set-create-complete': ['Waiter ChangeSetCreateComplete failed: Max attempts'],
      'delete-change-set': [STILL_CREATING],
    },
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws wait change-set-create-complete failed/);
  assert.match(result.output, /Change set deleted\.$/);
  assert.ok(!/could not delete/.test(result.output));
  assertDeletedNotExecuted(stub, { deletes: 2 });
  // One wait in the run, one in the cleanup, both on the owned ARN.
  const waits = stub.calls.filter((args) => args[2] === 'change-set-create-complete');
  assert.equal(waits.length, 2);
  for (const args of waits)
    assert.equal(option(args, '--change-set-name'), arnFor(createdName(stub)));
  assert.deepEqual(commands(stub.calls).slice(-3), [
    'delete-change-set',
    'wait change-set-create-complete',
    'delete-change-set',
  ]);
  assertMasked(result.output);
});

test('the cleanup wait may fail; the retry result comes from the service', async () => {
  // The cleanup wait fails (the set ended FAILED, say), and the retry finds it gone.
  const gone = stubAws({
    fail: {
      'wait change-set-create-complete': ['Waiter failed', 'Waiter failed again'],
      'delete-change-set': [
        STILL_CREATING,
        'An error occurred (ChangeSetNotFound): ChangeSet does not exist',
      ],
    },
  });
  const result = await run(['true'], gone);
  assert.equal(result.code, 1);
  assert.match(result.output, /No change set to delete\.$/);
  assertDeletedNotExecuted(gone, { deletes: 2 });
});

test('a retry that also fails is reported after the original stop', async () => {
  const stub = stubAws({
    fail: {
      'wait change-set-create-complete': ['Waiter ChangeSetCreateComplete failed'],
      'delete-change-set': STILL_CREATING,
    },
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  const stop = result.lines.findIndex((line) =>
    line.startsWith('STOP: aws wait change-set-create-complete failed'),
  );
  const cleanup = result.lines.findIndex((line) =>
    line.startsWith('STOP: could not delete the change set: '),
  );
  assert.ok(stop >= 0 && cleanup > stop, result.output);
  assert.equal(result.lines.length - 1, cleanup, 'the cleanup line comes last');
  assertDeletedNotExecuted(stub, { deletes: 2 });
  assertMasked(result.output);
});

test('a described ChangeSetId other than the created one is refused and the owned ARN deleted', async () => {
  const stub = stubAws({
    describeChangeSet: changeSet('true', {
      ChangeSetId: arnFor('freeze-assets-true-20261212-000000-ffffff'),
    }),
  });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /change set id: DIFFERENT/);
  assert.match(result.output, /GATE: UNEXPECTED/);
  assertDeletedNotExecuted(stub);
  assert.deepEqual(result.prompts, []);
  assertMasked(result.output);
});

test('a create response for another stack is refused and the owned ARN deleted', async () => {
  const stub = stubAws();
  const aws = stub.aws;
  stub.aws = (args) => {
    const out = aws(args);
    if (args[1] !== 'create-change-set') return out;
    return JSON.stringify({ ...JSON.parse(out), StackId: STACK_ID.replace('aaaa', 'abcd') });
  };
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /stack id: DIFFERENT/);
  assertDeletedNotExecuted(stub);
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

test('the prompt answers, and rejects with a stop when its input closes', async () => {
  const answered = new PassThrough();
  const answer = ask('Type: ', { input: answered, output: new PassThrough() });
  answered.write('execute\n');
  assert.equal(await answer, 'execute');

  const closed = new PassThrough();
  const abandoned = ask('Type: ', { input: closed, output: new PassThrough() });
  closed.end();
  await assert.rejects(abandoned, /no answer at the prompt \(input closed\)/);
});
