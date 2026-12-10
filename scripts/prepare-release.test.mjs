import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  cdkPrepareArgs,
  guardChangeSet,
  guardCli,
  lambdaChanged,
  noChanges,
  pipelineOutputs,
  prepareContext,
  siteEdgeChanged,
} from './prepare-release.mjs';

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/change-set-${name}.json`, import.meta.url), 'utf8'));

const staticDetail = { Evaluation: 'Static', ChangeSource: 'DirectModification' };
const dynamicDetail = { Evaluation: 'Dynamic', ChangeSource: 'ResourceAttribute' };

const row = ({
  action = 'Modify',
  type = 'AWS::CloudFront::Distribution',
  id = 'Resource',
  replacement = 'False',
  detailList = [staticDetail],
} = {}) => ({
  Type: 'Resource',
  ResourceChange: {
    Action: action,
    ResourceType: type,
    LogicalResourceId: id,
    Replacement: replacement,
    Details: detailList,
  },
});
const changeSet = (...rows) => ({
  ChangeSetId: 'arn:aws:cloudformation:us-east-1:<account>:changeSet/x/y',
  Status: 'CREATE_COMPLETE',
  Changes: rows,
});

describe('guardChangeSet', () => {
  for (const [name, spec] of [
    ['a removal', { action: 'Remove', type: 'AWS::S3::Bucket' }],
    ['a replacement', { type: 'AWS::S3::Bucket', replacement: 'True' }],
    ['a conditional replacement', { type: 'AWS::S3::Bucket', replacement: 'Conditional' }],
    ['an IAM role', { type: 'AWS::IAM::Role' }],
    ['an IAM policy add', { action: 'Add', type: 'AWS::IAM::Policy' }],
    ['a Lambda permission', { type: 'AWS::Lambda::Permission' }],
    ['a bucket policy', { type: 'AWS::S3::BucketPolicy' }],
    ['an SNS topic policy', { type: 'AWS::SNS::TopicPolicy' }],
    ['an SES identity', { type: 'AWS::SES::EmailIdentity' }],
  ]) {
    it(`trips on ${name}`, () => {
      const result = guardChangeSet(changeSet(row({ ...spec, id: 'Target' })));
      assert.equal(result.tripped, true);
      assert.equal(result.reasons.length, 1);
      assert.match(result.reasons[0], /Target$/);
    });
  }

  it('stays clean for a static CloudFront-only Modify', () => {
    assert.deepEqual(guardChangeSet(changeSet(row())), {
      tripped: false,
      reasons: [],
      reevaluated: [],
    });
  });

  it('exempts the CDKMetadata row, which always reports a conditional replacement', () => {
    const result = guardChangeSet(
      changeSet(row({ type: 'AWS::CDK::Metadata', id: 'CDKMetadata', replacement: 'Conditional' })),
    );
    assert.equal(result.tripped, false);
  });

  it('lets a dynamic-only permission re-evaluation pass but trips the same row with a static detail', () => {
    const permission = { type: 'AWS::Lambda::Permission', replacement: 'Conditional' };
    const reevaluated = guardChangeSet(
      changeSet(row({ ...permission, detailList: [dynamicDetail] })),
    );
    assert.equal(reevaluated.tripped, false);
    assert.equal(reevaluated.reevaluated.length, 1);
    const direct = guardChangeSet(
      changeSet(row({ ...permission, detailList: [dynamicDetail, staticDetail] })),
    );
    assert.equal(direct.tripped, true);
  });

  it('does not treat a row without details as re-evaluated', () => {
    const result = guardChangeSet(
      changeSet(row({ type: 'AWS::Lambda::Permission', detailList: [] })),
    );
    assert.equal(result.tripped, true);
  });

  it('never treats a true replacement as re-evaluated', () => {
    const result = guardChangeSet(
      changeSet(row({ type: 'AWS::S3::Bucket', replacement: 'True', detailList: [dynamicDetail] })),
    );
    assert.equal(result.tripped, true);
  });
});

describe('recorded change sets', () => {
  it('passes a contact code release: only the function changes, 8 rows are re-evaluated', () => {
    const set = fixture('contact-code');
    const result = guardChangeSet(set);
    assert.equal(result.tripped, false);
    assert.equal(result.reevaluated.length, 8);
    assert.equal(lambdaChanged(set), true);
    assert.equal(siteEdgeChanged(set), false);
  });

  it('passes the H4 cutover: the distribution changes, the 4 alias records are re-evaluated', () => {
    const set = fixture('h4-cutover');
    const result = guardChangeSet(set);
    assert.equal(result.tripped, false);
    assert.equal(result.reevaluated.length, 4);
    assert.equal(lambdaChanged(set), false);
  });

  it('trips on H1: CloudFront invoke permissions are added and removed', () => {
    const result = guardChangeSet(fixture('h1-alias'));
    assert.equal(result.tripped, true);
    assert.ok(result.reasons.every((reason) => reason.includes('AWS::Lambda::Permission')));
    assert.equal(result.reasons.length, 6);
  });

  it('trips on G1: exactly the 7 removals and the static bucket policy modify', () => {
    const result = guardChangeSet(fixture('g1-removals'));
    assert.equal(result.tripped, true);
    assert.equal(result.reasons.filter((reason) => reason.startsWith('Remove ')).length, 7);
    assert.deepEqual(
      result.reasons.filter((reason) => !reason.startsWith('Remove ')),
      ['Modify AWS::S3::BucketPolicy SiteSiteBucketPolicy0953BA94'],
    );
  });
});

describe('siteEdgeChanged', () => {
  it('is true for a static change to the headers policy or the SPA rewrite function', () => {
    assert.equal(
      siteEdgeChanged(changeSet(row({ type: 'AWS::CloudFront::ResponseHeadersPolicy' }))),
      true,
    );
    assert.equal(
      siteEdgeChanged(
        changeSet(row({ type: 'AWS::CloudFront::Function', id: 'SiteSpaRewriteABC123' })),
      ),
      true,
    );
  });

  it('is false for a re-evaluation or another CloudFront function', () => {
    assert.equal(
      siteEdgeChanged(
        changeSet(
          row({ type: 'AWS::CloudFront::ResponseHeadersPolicy', detailList: [dynamicDetail] }),
        ),
      ),
      false,
    );
    assert.equal(
      siteEdgeChanged(changeSet(row({ type: 'AWS::CloudFront::Function', id: 'Other' }))),
      false,
    );
  });
});

describe('pipeline mode', () => {
  const ref = 'owner/portfolio/.github/workflows/cd-infra.yml@refs/heads/main';

  it('is the operator outside GitHub Actions', () => {
    assert.equal(prepareContext({}), 'operator');
  });

  it('is the pipeline only for cd-infra on main with the explicit flag', () => {
    assert.equal(
      prepareContext({
        GITHUB_ACTIONS: 'true',
        PORTFOLIO_PIPELINE_PREPARE: 'true',
        GITHUB_WORKFLOW_REF: ref,
      }),
      'pipeline',
    );
    for (const env of [
      { GITHUB_WORKFLOW_REF: ref },
      { PORTFOLIO_PIPELINE_PREPARE: 'true', GITHUB_WORKFLOW_REF: ref.replace('main', 'feature') },
      {
        PORTFOLIO_PIPELINE_PREPARE: 'true',
        GITHUB_WORKFLOW_REF: ref.replace('cd-infra', 'cd-backend'),
      },
      { PORTFOLIO_PIPELINE_PREPARE: 'true' },
    ]) {
      assert.throws(() => prepareContext({ GITHUB_ACTIONS: 'true', ...env }), /operator session/);
    }
  });

  it('passes no parameters in pipeline mode so CDK keeps the previous values', () => {
    const args = cdkPrepareArgs({ app: '/a', stack: 'PortfolioStack', name: 'n', parameters: {} });
    assert.ok(!args.includes('--parameters'));
    assert.deepEqual(args.slice(0, 4), ['--app', '/a', 'deploy', 'PortfolioStack']);
    const operator = cdkPrepareArgs({
      app: '/a',
      stack: 'PortfolioStack',
      name: 'n',
      parameters: { ManageSenderIdentity: 'false' },
    });
    assert.deepEqual(operator.slice(-2), [
      '--parameters',
      'PortfolioStack:ManageSenderIdentity=false',
    ]);
  });

  it('recognizes every no-change signature and reports no change set ARN', () => {
    assert.equal(noChanges({ cdkOutput: ' ✅  PortfolioStack (no changes)' }), true);
    assert.equal(noChanges({ missing: true }), true);
    for (const reason of [
      "The submitted information didn't contain changes. Submit different information to create a change set.",
      'No updates are to be performed.',
    ]) {
      assert.equal(noChanges({ changeSet: { Status: 'FAILED', StatusReason: reason } }), true);
    }
    assert.equal(
      noChanges({ changeSet: { Status: 'FAILED', StatusReason: 'Template format error' } }),
      false,
    );
    assert.equal(noChanges({ changeSet: fixture('h4-cutover') }), false);
    const { outputs } = pipelineOutputs(undefined);
    assert.equal(outputs['has-changes'], 'false');
    assert.ok(!('change-set-arn' in outputs));
  });

  it('reports the guard, Lambda and site-edge results for a prepared change set', () => {
    const { outputs, summary } = pipelineOutputs(fixture('g1-removals'));
    assert.equal(outputs['has-changes'], 'true');
    assert.equal(outputs['change-set-arn'], '<elided>');
    assert.equal(outputs.guard, 'tripped');
    assert.equal(outputs['lambda-changed'], 'false');
    assert.equal(summary[0], 'Guard: tripped');
  });
});

describe('guard CLI', () => {
  it('returns 1 for a tripped change set and 0 for a clean one', () => {
    const lines = [];
    const path = new URL('./fixtures/change-set-h1-alias.json', import.meta.url);
    assert.equal(guardCli(path, { log: (line) => lines.push(line) }), 1);
    assert.equal(lines[0], 'Guard: tripped');
    const clean = new URL('./fixtures/change-set-contact-code.json', import.meta.url);
    assert.equal(guardCli(clean, { log: () => {} }), 0);
  });

  it('replays a saved change set with no AWS CLI on PATH', () => {
    const script = new URL('./prepare-release.mjs', import.meta.url);
    const output = execFileSync(
      process.execPath,
      [script.pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'guard', fixtureFile('h4-cutover')],
      { encoding: 'utf8', env: { PATH: '' } },
    );
    assert.match(output, /^Guard: clean/);
  });
});

function fixtureFile(name) {
  return new URL(`./fixtures/change-set-${name}.json`, import.meta.url).pathname.replace(
    /^\/([A-Za-z]:)/,
    '$1',
  );
}
