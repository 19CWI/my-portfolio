import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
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
      // One directory per change set: the name plus its uuid.
      label: 'portfolio-release-1-0f4c1e2a-1111-2222-3333-444455556666',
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

/** Every file under `root`, by its path relative to `root` with `/` separators. */
function tree(root) {
  if (!existsSync(root)) return {};
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [relative(root, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')];
      }),
  );
}

/** Runs one review. With `workRoot`, the caller owns (and removes) the work folder. */
async function review(argv, stub, { workRoot: shared } = {}) {
  const workRoot = shared ?? mkdtempSync(join(tmpdir(), 'review-change-set-test-'));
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
    const files = tree(workRoot);
    const diagnostics = Object.entries(files)
      .filter(([path]) => path.startsWith('_diagnostics/'))
      .map(([, text]) => text)
      .join('\n');
    return {
      code,
      lines,
      output: lines.join('\n'),
      files,
      diagnostics,
      saved: { changeSet: read('change-set.json'), proposed: read('proposed.json') },
    };
  } finally {
    if (!shared) rmSync(workRoot, { recursive: true, force: true });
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

  it('refuses before writing anything', async () => {
    const stub = stubAws({ pages: [{ ...fixture(), Status: 'FAILED' }] });
    const result = await review([REF, '--label', 'run'], stub);
    assert.equal(result.code, 1);
    assert.deepEqual(result.files, {});
  });
});

const SENTINEL = 'SENTINEL-private-value-7f3a';

/** The stub, with `command` failing: a CLI error, or output that is not JSON. */
function breaking(stub, command, how) {
  const aws = stub.aws;
  stub.aws = (args) => {
    if (args[1] !== command) return aws(args);
    stub.calls.push(args);
    if (how === 'invalid JSON') return `{"Changes": [ ${SENTINEL}`;
    const error = new Error(`Command failed: aws ${args.join(' ')} ${SENTINEL}`);
    error.status = 255;
    error.stdout = SENTINEL;
    error.stderr = `An error occurred (ChangeSetNotFound): ChangeSet [${ARN}] does not exist ${SENTINEL}`;
    throw error;
  };
  return stub;
}

describe('shareable output on failure (L-01)', () => {
  for (const [command, how, message] of [
    ['describe-change-set', 'aws error', 'STOP: describe-change-set failed (aws error)'],
    ['describe-change-set', 'invalid JSON', 'STOP: describe-change-set failed (invalid JSON)'],
    ['get-template', 'aws error', 'STOP: get-template failed (aws error)'],
    ['get-template', 'invalid JSON', 'STOP: get-template failed (invalid JSON)'],
    ['get-caller-identity', 'aws error', 'STOP: get-caller-identity failed (aws error)'],
  ]) {
    it(`${command} (${how}) prints a fixed message; the details go to the private log`, async () => {
      const result = await review([REF, '--label', 'run'], breaking(stubAws(), command, how));
      assert.equal(result.code, 1);
      assert.ok(result.lines.includes(message), result.output);
      assert.ok(!result.output.includes(SENTINEL), result.output);
      assert.ok(!result.output.includes('ChangeSetNotFound'), result.output);
      assertMasked(result.output);
      // The details reach only the private log, whose path is printed without an ARN.
      assert.ok(result.diagnostics.includes(SENTINEL), 'the private log has the details');
      const pointer = result.lines.find((line) => line.startsWith('Details (private): '));
      assert.ok(pointer, result.output);
      assert.match(pointer, /_diagnostics[\\/]run-\d{8}-\d{6}-[0-9a-f]{6}\.log$/);
      // A failed review leaves no evidence bundle.
      assert.deepEqual(
        Object.keys(result.files).filter((path) => !path.startsWith('_diagnostics/')),
        [],
      );
    });
  }

  it('an unexpected error prints no exception text', async () => {
    const stub = stubAws();
    const aws = stub.aws;
    stub.aws = (args) => {
      if (args[1] === 'get-template') throw new TypeError(`boom ${SENTINEL}`);
      return aws(args);
    };
    // A TypeError has no CLI exit status: it is not an AWS error, and is still contained.
    const result = await review([REF, '--label', 'run'], stub);
    assert.equal(result.code, 1);
    assert.ok(result.lines.includes('STOP: review failed (unexpected error)'), result.output);
    assert.ok(!result.output.includes(SENTINEL));
    assert.ok(result.diagnostics.includes(SENTINEL));
  });
});

/** The files of one bundle directory, by name. */
const bundle = (files, dir) =>
  Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => path.startsWith(dir + '/'))
      .map(([path, text]) => [path.slice(dir.length + 1), text]),
  );

describe('evidence bundles (L-02)', () => {
  it('keeps each review in its own complete directory', async () => {
    const workRoot = mkdtempSync(join(tmpdir(), 'review-change-set-bundles-'));
    try {
      const first = await review([REF, '--label', 'run'], stubAws(), { workRoot });
      assert.equal(first.code, 0, first.output);
      const saved = bundle(first.files, 'run');
      assert.deepEqual(Object.keys(saved).toSorted(), [
        'change-set.json',
        'deployed.json',
        'proposed.json',
        'review.json',
      ]);
      assert.deepEqual(JSON.parse(saved['review.json']), {
        changeSet: REF,
        stack: 'PortfolioStack',
        region: 'us-east-1',
        reviewedAt: JSON.parse(saved['review.json']).reviewedAt,
      });
      assert.ok(!saved['review.json'].includes(ACCOUNT));

      // A refused and a failing review under the same label leave the first bundle intact.
      const refused = await review(
        [REF, '--label', 'run'],
        stubAws({ pages: [{ ...fixture(), ExecutionStatus: 'UNAVAILABLE' }] }),
        { workRoot },
      );
      assert.equal(refused.code, 1);
      const failing = await review(
        [REF, '--label', 'run'],
        breaking(
          stubAws({ proposedBody: { Resources: { Other: {} } } }),
          'get-template',
          'aws error',
        ),
        { workRoot },
      );
      assert.equal(failing.code, 1);
      assert.deepEqual(bundle(failing.files, 'run'), saved);
      assert.deepEqual(
        Object.keys(failing.files).filter(
          (path) => !path.startsWith('run/') && !path.startsWith('_diagnostics/'),
        ),
        [],
      );

      // The next successful review gets its own sibling directory.
      const second = await review(
        [REF, '--label', 'run'],
        stubAws({ proposedBody: { Resources: { Other: {} } } }),
        { workRoot },
      );
      assert.equal(second.code, 0, second.output);
      assert.deepEqual(bundle(second.files, 'run'), saved);
      const next = bundle(second.files, 'run-2');
      assert.deepEqual(JSON.parse(next['proposed.json']), { Resources: { Other: {} } });
      assert.ok(
        second.lines.some((line) => /^Saved: .*run-2$/.test(line)),
        second.output,
      );
    } finally {
      rmSync(workRoot, { recursive: true, force: true });
    }
  });

  it('never reuses an existing directory, even an empty one', async () => {
    const workRoot = mkdtempSync(join(tmpdir(), 'review-change-set-bundles-'));
    try {
      // Another run may have just created it and not yet written its files.
      mkdirSync(join(workRoot, 'run'));
      const result = await review([REF, '--label', 'run'], stubAws(), { workRoot });
      assert.equal(result.code, 0, result.output);
      assert.deepEqual(readdirSync(join(workRoot, 'run')), []);
      assert.ok(
        result.lines.some((line) => /^Saved: .*run-2$/.test(line)),
        result.output,
      );
    } finally {
      rmSync(workRoot, { recursive: true, force: true });
    }
  });

  it('runs the guard on the reviewed objects, not on re-read files', async () => {
    const stub = stubAws();
    const lines = [];
    const workRoot = mkdtempSync(join(tmpdir(), 'review-change-set-guard-'));
    try {
      // Saving is stubbed out: the guard must still see the downloaded change set.
      const code = await main([REF, '--label', 'run'], {
        aws: stub.aws,
        log: (line) => lines.push(line),
        workRoot,
        writeBundle: () => join(workRoot, 'nowhere'),
      });
      assert.equal(code, 0);
      assert.ok(lines.includes('Guard: tripped'), lines.join('\n'));
    } finally {
      rmSync(workRoot, { recursive: true, force: true });
    }
  });
});
