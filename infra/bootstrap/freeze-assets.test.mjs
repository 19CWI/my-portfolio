import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  changeSetArns,
  cliOptions,
  decodeTemplate,
  freezeGate,
  main,
  MAX_TEMPLATE_BYTES,
  redact,
} from './freeze-assets.mjs';

const ACCOUNT = '123456789012';
const ARN = `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/awscli-cloudformation-package-deploy-1765000000/0f4c1e2a-1111-2222-3333-444455556666`;
const template = {
  Parameters: { FreezeAssets: { Type: 'String' } },
  Resources: {
    WorkloadBoundary: { Type: 'AWS::IAM::ManagedPolicy', Properties: {} },
    StagingBucketPolicy: { Type: 'AWS::S3::BucketPolicy', Properties: {} },
  },
};
const currentParameters = (freeze) => [
  { ParameterKey: 'FreezeAssets', ParameterValue: freeze },
  { ParameterKey: 'Qualifier', ParameterValue: 'portfolio' },
  { ParameterKey: 'PrepareOperatorArn', ParameterValue: `arn:aws:iam::${ACCOUNT}:role/prepare` },
];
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
  ChangeSetId: ARN,
  StackName: 'PortfolioToolkit',
  StackId: `arn:aws:cloudformation:us-east-1:${ACCOUNT}:stack/PortfolioToolkit/x`,
  Status: 'CREATE_COMPLETE',
  ExecutionStatus: 'AVAILABLE',
  Parameters: currentParameters(want).map((parameter) =>
    parameter.ParameterKey === 'FreezeAssets' ? parameter : { ...parameter },
  ),
  Changes: [stagingRow()],
  ...overrides,
});

test('the gate passes the real freeze shape and prints its lines', () => {
  const { ok, lines } = freezeGate(changeSet('true'), currentParameters('false'), 'true');
  assert.equal(ok, true);
  assert.deepEqual(lines, [
    'change set PortfolioToolkit CREATE_COMPLETE AVAILABLE',
    'params changed: FreezeAssets=true',
    'row Modify StagingBucketPolicy AWS::S3::BucketPolicy Replacement=False',
  ]);
  assert.equal(freezeGate(changeSet('false'), currentParameters('true'), 'false').ok, true);
});

test('the gate fails on any other change set', () => {
  const current = currentParameters('false');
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
    'an unavailable change set': changeSet('true', { ExecutionStatus: 'UNAVAILABLE' }),
    'a failed change set': changeSet('true', { Status: 'FAILED' }),
    'a truncated change set': changeSet('true', { NextToken: 'more' }),
  };
  for (const [name, candidate] of Object.entries(cases)) {
    assert.equal(freezeGate(candidate, current, 'true').ok, false, name);
  }
  assert.equal(freezeGate(changeSet('true'), current, 'false').ok, false, 'a wrong target');
  assert.equal(
    freezeGate(changeSet('true'), currentParameters('true'), 'true').ok,
    false,
    'no parameter change',
  );
  const { lines } = freezeGate(otherArn, current, 'true');
  assert.ok(lines.includes('params changed: FreezeAssets=true PrepareOperatorArn=<changed>'));
  assert.ok(!lines.join('\n').includes('arn:'));
});

test('the live template decodes from a JSON string or an object and is compacted', () => {
  const compact = JSON.stringify(template);
  assert.equal(decodeTemplate(JSON.stringify(template, null, 2)), compact);
  assert.equal(decodeTemplate(template), compact);
  assert.throws(
    () => decodeTemplate({ Resources: { StagingBucketPolicy: {} } }),
    /Expected the PortfolioToolkit template/,
  );
  assert.throws(() => decodeTemplate('Resources: {}'), /not JSON/);
  const big = structuredClone(template);
  big.Metadata = { padding: 'x'.repeat(MAX_TEMPLATE_BYTES) };
  assert.throws(() => decodeTemplate(big), /exceeds 51,200 bytes/);
  assert.equal(MAX_TEMPLATE_BYTES, 51200);
});

test('the change-set ARN comes from the deploy output, once', () => {
  const out = `Waiting for changeset to be created..\nChangeset created successfully. Run the following command to review changes:\naws cloudformation describe-change-set --change-set-name ${ARN}\n`;
  assert.deepEqual(changeSetArns(out), [ARN]);
  assert.deepEqual(changeSetArns(out + out), [ARN]);
  assert.deepEqual(changeSetArns('No changes to deploy. Stack PortfolioToolkit is up to date'), []);
  assert.equal(changeSetArns(out + out.replace('-1765000000/', '-1765000001/')).length, 2);
  assert.equal(redact(`account ${ACCOUNT} ${ARN}`), 'account <account> <arn>');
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

/** A stub `aws` for one freeze run: it records every call and never reaches AWS. */
function stubAws({
  status = 'UPDATE_COMPLETE',
  freeze = 'false',
  available = 0,
  body = template,
  deployOutput = `Changeset created successfully.\naws cloudformation describe-change-set --change-set-name ${ARN}\n`,
  describeChangeSet,
} = {}) {
  const calls = [];
  const state = { status, freeze };
  const aws = (args) => {
    calls.push(args);
    const command = args.slice(0, 2).join(' ');
    switch (command) {
      case 'cloudformation describe-stacks':
        return JSON.stringify({
          StackStatus: state.status,
          Parameters: currentParameters(state.freeze),
        });
      case 'cloudformation list-change-sets':
        return JSON.stringify(
          Array.from({ length: available + 1 }, (_, index) => ({
            ChangeSetName: `c${index}`,
            ExecutionStatus: index < available ? 'AVAILABLE' : 'EXECUTE_COMPLETE',
          })),
        );
      case 'cloudformation get-template':
        return JSON.stringify(body);
      case 'cloudformation deploy':
        return deployOutput;
      case 'cloudformation describe-change-set':
        return JSON.stringify(
          describeChangeSet ?? changeSet(state.freeze === 'true' ? 'false' : 'true'),
        );
      case 'cloudformation execute-change-set':
        state.freeze = state.freeze === 'true' ? 'false' : 'true';
        return '';
      case 'cloudformation wait':
      case 'cloudformation delete-change-set':
        return '';
      default:
        throw new Error('unexpected call ' + command);
    }
  };
  return { aws, calls };
}

async function run(argv, stub, answer = 'execute') {
  const workDir = mkdtempSync(join(tmpdir(), 'freeze-assets-test-'));
  const lines = [];
  const prompts = [];
  try {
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
        workDir,
      });
    } catch (thrown) {
      error = thrown;
    }
    const written = (() => {
      try {
        return readFileSync(join(workDir, 'toolkit-freeze-live.json'), 'utf8');
      } catch {
        return undefined;
      }
    })();
    return { code, error, lines, prompts, written, output: lines.join('\n') };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const commands = (calls) => calls.map((args) => args[1]);
const assertMasked = (output) => {
  assert.ok(!output.includes('arn:'), output);
  assert.ok(!/\d{12}/.test(output), output);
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

test('a confirmed freeze executes the gated change set', async () => {
  const stub = stubAws();
  const result = await run(['true'], stub);
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(commands(stub.calls), [
    'describe-stacks',
    'list-change-sets',
    'get-template',
    'deploy',
    'describe-change-set',
    'describe-stacks',
    'execute-change-set',
    'wait',
    'describe-stacks',
  ]);
  assert.equal(result.written, JSON.stringify(template));
  const deploy = stub.calls.find((args) => args[1] === 'deploy');
  for (const flag of [
    '--no-execute-changeset',
    'CAPABILITY_NAMED_IAM',
    'FreezeAssets=true',
    'PortfolioToolkit',
  ]) {
    assert.ok(deploy.includes(flag), flag);
  }
  assert.ok(deploy[deploy.indexOf('--template-file') + 1].endsWith('toolkit-freeze-live.json'));
  for (const args of stub.calls) {
    assert.deepEqual(args.slice(args.indexOf('--profile'), args.indexOf('--profile') + 4), [
      '--profile',
      'admin',
      '--region',
      'us-east-1',
    ]);
  }
  const execute = stub.calls.find((args) => args[1] === 'execute-change-set');
  assert.equal(execute[execute.indexOf('--change-set-name') + 1], ARN);
  assert.deepEqual(stub.calls.find((args) => args[1] === 'wait').slice(2, 5), [
    'stack-update-complete',
    '--stack-name',
    'PortfolioToolkit',
  ]);
  assert.deepEqual(result.prompts, ["Type 'execute' to set FreezeAssets=true: "]);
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
    assert.ok(!commands(stub.calls).includes('deploy'), name);
    assert.equal(result.written, undefined, name);
  }
});

test('a template that is not the toolkit stops before any change set', async () => {
  const stub = stubAws({ body: JSON.stringify({ Resources: { Other: {} } }) });
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: Expected the PortfolioToolkit template/);
  assert.ok(!commands(stub.calls).includes('deploy'));
});

test('a deploy output without exactly one change set prints it masked and stops', async () => {
  for (const deployOutput of [
    `Account ${ACCOUNT}: No changes to deploy. Stack PortfolioToolkit is up to date`,
    `${ARN}\n${ARN.replace('-1765000000', '-1765000001')}`,
  ]) {
    const stub = stubAws({ deployOutput });
    const result = await run(['true'], stub);
    assert.equal(result.code, 1);
    assert.match(result.output, /STOP: no single new change-set ARN/);
    assertMasked(result.output);
    assert.ok(!commands(stub.calls).includes('execute-change-set'));
  }
  const failing = stubAws();
  const aws = failing.aws;
  failing.aws = (args) => {
    if (args[1] !== 'deploy') return aws(args);
    const error = new Error(`Command failed: aws ${args.join(' ')}`);
    error.stdout = '';
    error.stderr = `An error occurred (ValidationError) for ${ACCOUNT}`;
    throw error;
  };
  const result = await run(['true'], failing);
  assert.equal(result.code, 1);
  assert.match(result.output, /\(ValidationError\) for <account>/);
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
  assert.ok(commands(stub.calls).includes('delete-change-set'));
  assert.ok(!commands(stub.calls).includes('execute-change-set'));
  assert.deepEqual(result.prompts, []);
  assertMasked(result.output);
});

test('anything but "execute" at the prompt deletes the change set', async () => {
  for (const answer of ['', 'yes', 'Execute', 'execute it']) {
    const stub = stubAws();
    const result = await run(['true'], stub, answer);
    assert.equal(result.code, 1, answer);
    assert.match(result.output, /STOP: not confirmed\nChange set deleted\.$/);
    const deleted = stub.calls.find((args) => args[1] === 'delete-change-set');
    assert.equal(deleted[deleted.indexOf('--change-set-name') + 1], ARN);
    assert.ok(!commands(stub.calls).includes('execute-change-set'), answer);
  }
});

/** The stub, with one command made to fail the way the AWS CLI does. */
function withFailing(stub, command) {
  const aws = stub.aws;
  stub.aws = (args) => {
    if (args[1] !== command) return aws(args);
    stub.calls.push(args);
    const error = new Error(`Command failed: aws ${args.join(' ')}`);
    error.stdout = '';
    error.stderr = `An error occurred (Throttling) on ${ARN}`;
    throw error;
  };
  return stub;
}

const assertDeletedNotExecuted = (stub) => {
  const deleted = stub.calls.find((args) => args[1] === 'delete-change-set');
  assert.ok(deleted, 'delete-change-set must be called');
  assert.equal(deleted[deleted.indexOf('--change-set-name') + 1], ARN);
  assert.ok(!commands(stub.calls).includes('execute-change-set'));
};

test('a failing describe-change-set deletes the change set', async () => {
  const stub = withFailing(stubAws(), 'describe-change-set');
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws describe-change-set failed: .*Throttling/);
  assert.match(result.output, /Change set deleted\.$/);
  assertDeletedNotExecuted(stub);
  assert.deepEqual(result.prompts, []);
  assertMasked(result.output);
});

test('a failing re-read of the stack parameters deletes the change set', async () => {
  // The first describe-stacks is the preflight; the second is the gate's re-read.
  const stub = stubAws();
  const aws = stub.aws;
  let reads = 0;
  stub.aws = (args) => {
    if (args[1] === 'describe-stacks' && ++reads === 2) {
      const error = new Error('Command failed');
      error.stderr = `An error occurred (Throttling) for ${ACCOUNT}`;
      throw error;
    }
    return aws(args);
  };
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws describe-stacks failed/);
  assertDeletedNotExecuted(stub);
  assertMasked(result.output);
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
  const stub = withFailing(withFailing(stubAws(), 'describe-change-set'), 'delete-change-set');
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.match(result.output, /STOP: aws describe-change-set failed/);
  assert.match(
    result.output,
    /STOP: could not delete the change set: aws delete-change-set failed/,
  );
  assert.ok(!commands(stub.calls).includes('execute-change-set'));
  assertMasked(result.output);

  const rejected = withFailing(stubAws(), 'delete-change-set');
  const thrown = await run(['true'], rejected, () => Promise.reject(new Error('stdin closed')));
  assert.equal(thrown.error?.message, 'stdin closed');
  assert.match(thrown.output, /STOP: could not delete the change set/);
  assertMasked(thrown.output);
});

test('a failed execute call never deletes the change set', async () => {
  const stub = withFailing(stubAws(), 'execute-change-set');
  const result = await run(['true'], stub);
  assert.equal(result.code, 1);
  assert.ok(!commands(stub.calls).includes('delete-change-set'));
});
