import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { guardCli, lambdaChanged, siteEdgeChanged } from './prepare-release.mjs';
import {
  cliOptions,
  decodeTemplateBody,
  main,
  rowLines,
  templateDiff,
} from './review-change-set.mjs';

const ACCOUNT = '123456789012';
const REF = 'portfolio-release-1/0f4c1e2a-1111-2222-3333-444455556666';
const ARN = `arn:aws:cloudformation:us-east-1:${ACCOUNT}:changeSet/${REF}`;
const fixture = () => ({
  ...JSON.parse(
    readFileSync(new URL('./fixtures/change-set-owner-email-probe.json', import.meta.url), 'utf8'),
  ),
  StackName: 'PortfolioStack',
  StackId: `arn:aws:cloudformation:us-east-1:${ACCOUNT}:stack/PortfolioStack/x`,
  ChangeSetId: ARN,
});
const deployed = {
  Resources: {
    Kept: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'kept' } },
    Gone: { Type: 'AWS::SNS::Topic' },
    Fn: { Type: 'AWS::Lambda::Function', Properties: { Environment: { Variables: { A: '1' } } } },
  },
};
const proposed = {
  Resources: {
    Fn: { Properties: { Environment: { Variables: { A: '2' } } }, Type: 'AWS::Lambda::Function' },
    Kept: { Properties: { BucketName: 'kept' }, Type: 'AWS::S3::Bucket' },
    Added: { Type: 'AWS::SNS::Topic', Properties: { TopicName: `owner-${ACCOUNT}` } },
  },
};

describe('templateDiff', () => {
  it('reports added, removed and changed paths, ignoring key order', () => {
    assert.deepEqual(templateDiff(deployed, proposed), [
      '+ /Resources/Added',
      '~ /Resources/Fn/Properties/Environment/Variables/A',
      '- /Resources/Gone',
    ]);
    assert.deepEqual(templateDiff({ a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } }), []);
  });

  it('compares arrays in order and reports a changed array at its path', () => {
    assert.deepEqual(templateDiff({ a: [1, 2] }, { a: [2, 1] }), ['~ /a']);
    assert.deepEqual(templateDiff({ a: [{ x: 1, y: 2 }] }, { a: [{ y: 2, x: 1 }] }), []);
    assert.deepEqual(templateDiff({ a: [1] }, { a: [1, 2] }), ['~ /a']);
    assert.deepEqual(templateDiff({ a: { b: 1 } }, { a: [1] }), ['~ /a']);
    assert.deepEqual(templateDiff({ 'a/b~c': 1 }, { 'a/b~c': 2 }), ['~ /a~1b~0c']);
  });
});

describe('decodeTemplateBody', () => {
  it('accepts a JSON string or an object body', () => {
    assert.deepEqual(decodeTemplateBody({ TemplateBody: JSON.stringify(deployed) }), deployed);
    assert.deepEqual(decodeTemplateBody({ TemplateBody: deployed }), deployed);
    assert.throws(() => decodeTemplateBody({ TemplateBody: 'Resources: {}' }), /not JSON/);
    assert.throws(() => decodeTemplateBody({}), /no TemplateBody/);
  });
});

describe('rowLines', () => {
  it('prints every row and detail, with - for missing values', () => {
    const lines = rowLines({
      Changes: [
        {
          ResourceChange: {
            Action: 'Modify',
            ResourceType: 'AWS::Lambda::Function',
            LogicalResourceId: 'Fn',
            Replacement: 'False',
            Details: [
              {
                Target: {
                  Attribute: 'Properties',
                  Name: 'Environment',
                  RequiresRecreation: 'Never',
                },
                Evaluation: 'Static',
                ChangeSource: 'DirectModification',
              },
            ],
          },
        },
        {
          ResourceChange: {
            Action: 'Add',
            ResourceType: 'AWS::SNS::Topic',
            LogicalResourceId: 'T',
          },
        },
      ],
    });
    assert.deepEqual(lines, [
      'row Modify AWS::Lambda::Function Fn Replacement=False',
      '    Properties Environment Never Static DirectModification -',
      'row Add AWS::SNS::Topic T Replacement=-',
    ]);
  });
});

describe('cliOptions', () => {
  it('takes the reference, a label and the session options', () => {
    assert.deepEqual(cliOptions([REF]), {
      ref: REF,
      label: 'portfolio-release-1',
      profile: 'portfolio-execute',
      region: 'us-east-1',
      stack: 'PortfolioStack',
    });
    assert.deepEqual(
      cliOptions([REF, '--label', 'A2', '--profile', 'p', '--region', 'r', '--stack', 'S']),
      { ref: REF, label: 'A2', profile: 'p', region: 'r', stack: 'S' },
    );
    for (const argv of [
      [],
      [ARN],
      ['name'],
      ['name/not-a-uuid'],
      [REF, REF],
      [REF, '--label'],
      [REF, '--label', '../up'],
      [REF, '--label', 'a/b'],
      [REF, '--other', 'x'],
    ]) {
      assert.equal(cliOptions(argv), undefined, argv.join(' '));
    }
  });
});

/** A stub `aws` for one review: it records every call and never reaches AWS. */
function stubAws({ pages = [fixture()], deployedBody = deployed, proposedBody = proposed } = {}) {
  const calls = [];
  const aws = (args) => {
    calls.push(args);
    const command = args.slice(0, 2).join(' ');
    if (command === 'sts get-caller-identity') return ACCOUNT + '\n';
    if (command === 'cloudformation describe-change-set') {
      const token = args.includes('--starting-token')
        ? args[args.indexOf('--starting-token') + 1]
        : undefined;
      return JSON.stringify(pages[token === undefined ? 0 : Number(token)]);
    }
    if (command === 'cloudformation get-template') {
      return JSON.stringify({
        TemplateBody: args.includes('--change-set-name') ? proposedBody : deployedBody,
        StagesAvailable: ['Original', 'Processed'],
      });
    }
    throw new Error('unexpected call ' + command);
  };
  return { aws, calls };
}

async function review(argv, stub) {
  const workRoot = mkdtempSync(join(tmpdir(), 'review-change-set-test-'));
  const lines = [];
  try {
    const code = await main(argv, { aws: stub.aws, log: (line) => lines.push(line), workRoot });
    const read = (name) => {
      try {
        return JSON.parse(readFileSync(join(workRoot, 'run', name), 'utf8'));
      } catch {
        return undefined;
      }
    };
    return {
      code,
      lines,
      output: lines.join('\n'),
      saved: { changeSet: read('change-set.json'), proposed: read('proposed.json') },
    };
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

const assertMasked = (output) => {
  assert.ok(!output.includes('arn:'), output);
  assert.ok(!/\d{12}/.test(output), output);
};

describe('main', () => {
  it('prints usage and exits 2 without calling AWS', async () => {
    for (const argv of [[], ['nope'], [REF, '--label', '../x']]) {
      const stub = stubAws();
      const { code, output } = await review(argv, stub);
      assert.equal(code, 2);
      assert.match(output, /^Usage: node scripts\/review-change-set\.mjs <name>\/<uuid>/);
      assert.deepEqual(stub.calls, []);
    }
  });

  it('reviews the change set built from the caller account, without printing values', async () => {
    const stub = stubAws({ deployedBody: JSON.stringify(deployed) });
    const result = await review([REF, '--label', 'run'], stub);
    assert.equal(result.code, 0, result.output);
    const describeCall = stub.calls.find((args) => args[1] === 'describe-change-set');
    assert.equal(describeCall[describeCall.indexOf('--change-set-name') + 1], ARN);
    assert.ok(!describeCall.includes('--include-property-values'));
    for (const args of stub.calls) {
      assert.equal(args[args.indexOf('--profile') + 1], 'portfolio-execute');
      assert.equal(args[args.indexOf('--region') + 1], 'us-east-1');
    }
    const templates = stub.calls.filter((args) => args[1] === 'get-template');
    assert.equal(templates.length, 2);
    for (const args of templates) {
      assert.equal(args[args.indexOf('--template-stage') + 1], 'Original');
      assert.equal(args[args.indexOf('--stack-name') + 1], 'PortfolioStack');
    }
    assert.equal(result.lines[0], 'change set PortfolioStack CREATE_COMPLETE AVAILABLE rows: 12');
    for (const line of [
      '+ /Resources/Added',
      '~ /Resources/Fn/Properties/Environment/Variables/A',
      '- /Resources/Gone',
      'row Modify AWS::Lambda::Function ContactFunction1CFEEAD3 Replacement=False',
      'lambda-changed=true site-edge-changed=false',
    ]) {
      assert.ok(result.lines.includes(line), line);
    }
    assert.deepEqual(result.saved.proposed, proposed);
    assertMasked(result.output);
    assert.ok(!result.output.includes('owner-'));
  });

  it('replays the guard exactly as guardCli does for the same files', async () => {
    const stub = stubAws();
    const result = await review([REF, '--label', 'run'], stub);
    const scratch = mkdtempSync(join(tmpdir(), 'review-change-set-guard-'));
    try {
      const changeSetFile = join(scratch, 'change-set.json');
      const templateFile = join(scratch, 'proposed.json');
      writeFileSync(changeSetFile, JSON.stringify(fixture()));
      writeFileSync(templateFile, JSON.stringify(proposed));
      const expected = [];
      assert.equal(
        guardCli(changeSetFile, { templatePath: templateFile, log: (line) => expected.push(line) }),
        1,
      );
      assert.equal(expected[0], 'Guard: tripped');
      const start = result.lines.indexOf(expected[0]);
      assert.ok(start > 0, result.output);
      assert.deepEqual(result.lines.slice(start, start + expected.length), expected);
      assert.equal(
        result.lines.at(-1),
        `lambda-changed=${lambdaChanged(fixture())} site-edge-changed=${siteEdgeChanged(fixture())}`,
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    // A tripped guard is for the operator to read: the review itself succeeded.
    assert.equal(result.code, 0);
  });

  it('follows NextToken and merges the rows into the saved plain change set', async () => {
    const whole = fixture();
    const pages = [
      { ...whole, Changes: whole.Changes.slice(0, 5), NextToken: '1' },
      { ...whole, Changes: whole.Changes.slice(5, 9), NextToken: '2' },
      { ...whole, Changes: whole.Changes.slice(9) },
    ];
    const stub = stubAws({ pages });
    const result = await review([REF, '--label', 'run'], stub);
    assert.equal(result.code, 0, result.output);
    const describes = stub.calls.filter((args) => args[1] === 'describe-change-set');
    assert.equal(describes.length, 3);
    assert.equal(describes[2][describes[2].indexOf('--starting-token') + 1], '2');
    assert.equal(result.saved.changeSet.Changes.length, 12);
    assert.deepEqual(result.saved.changeSet.Changes, whole.Changes);
    assert.equal('NextToken' in result.saved.changeSet, false);
    assert.equal(result.lines[0], 'change set PortfolioStack CREATE_COMPLETE AVAILABLE rows: 12');
  });

  it('refuses a change set for another stack, or one that is not ready', async () => {
    for (const overrides of [
      { StackName: 'PortfolioToolkit' },
      { Status: 'FAILED' },
      { ExecutionStatus: 'EXECUTE_COMPLETE' },
      { ExecutionStatus: 'UNAVAILABLE' },
    ]) {
      const stub = stubAws({ pages: [{ ...fixture(), ...overrides }] });
      const result = await review([REF, '--label', 'run'], stub);
      assert.equal(result.code, 1, JSON.stringify(overrides));
      assert.match(result.output, /^STOP: /m);
      assert.ok(!stub.calls.some((args) => args[1] === 'get-template'));
      assertMasked(result.output);
    }
  });

  it('stops with exit 1 and a masked message when AWS refuses', async () => {
    const stub = stubAws();
    const aws = stub.aws;
    stub.aws = (args) => {
      if (args[1] !== 'describe-change-set') return aws(args);
      const error = new Error(`Command failed: aws ${args.join(' ')}`);
      error.stderr = `An error occurred (ChangeSetNotFound): ChangeSet [${ARN}] does not exist`;
      throw error;
    };
    const result = await review([REF], stub);
    assert.equal(result.code, 1);
    assert.match(result.output, /STOP: aws describe-change-set failed: .*ChangeSetNotFound/);
    assertMasked(result.output);
  });
});
