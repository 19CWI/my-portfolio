import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  cdkPrepareArgs,
  changeSetArn,
  changeSetRef,
  guardChangeSet,
  guardCli,
  lambdaChanged,
  noChanges,
  pipelineOutputs,
  prepareContext,
  preparedOutcome,
  siteEdgeChanged,
} from './prepare-release.mjs';

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/change-set-${name}.json`, import.meta.url), 'utf8'));

const REF = 'portfolio-abc-1-deadbeef/0123abcd-0123-4567-89ab-0123456789ab';
const ARN = 'arn:aws:cloudformation:us-east-1:000000000000:changeSet/' + REF;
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
  ChangeSetId: ARN,
  Status: 'CREATE_COMPLETE',
  Changes: rows,
});

const reevaluation = (cause) => ({ ...dynamicDetail, CausingEntity: cause });

const permission = (cause) =>
  row({
    type: 'AWS::Lambda::Permission',
    id: 'Grant',
    replacement: 'Conditional',
    detailList: [reevaluation(cause)],
  });

const byRef = (source) =>
  row({
    type: 'AWS::Lambda::Permission',
    id: 'Grant',
    replacement: 'Conditional',
    detailList: [
      { Evaluation: 'Dynamic', ChangeSource: 'ResourceReference', CausingEntity: source },
    ],
  });

/** A change-set detail on a resource property. */
const propertyDetail = (name, evaluation = 'Static') => ({
  Target: { Attribute: 'Properties', Name: name, RequiresRecreation: 'Never' },
  Evaluation: evaluation,
  ChangeSource: 'DirectModification',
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

  // ICD-03: turning message expiration on (or shortening it) on a stack where it was off must not
  // ride a routine approval; neither may turning it off.
  it('trips on a bucket lifecycle change, and only on that bucket property', () => {
    const bucket = (detailList) =>
      guardChangeSet(
        changeSet(row({ type: 'AWS::S3::Bucket', id: 'ContactMessages', detailList })),
      );
    assert.deepEqual(bucket([propertyDetail('LifecycleConfiguration')]).reasons, [
      'Modify AWS::S3::Bucket ContactMessages (lifecycle: object expiration may change)',
    ]);
    assert.equal(bucket([propertyDetail('LifecycleConfiguration', 'Dynamic')]).tripped, true);
    assert.equal(
      bucket([propertyDetail('Tags'), propertyDetail('LifecycleConfiguration')]).reasons.length,
      1,
    );
    assert.equal(bucket([propertyDetail('Tags')]).tripped, false);
    // Fails closed: an unnamed property detail, or a modify row without details, may be lifecycle.
    assert.equal(
      bucket([{ Target: { Attribute: 'Properties' }, Evaluation: 'Static' }]).tripped,
      true,
    );
    assert.equal(bucket([]).tripped, true);
    assert.equal(bucket([{ Evaluation: 'Static' }]).tripped, true, 'no Target');
    assert.equal(bucket([{ Target: { Name: 'Tags' } }]).tripped, true, 'no Target.Attribute');
    assert.equal(bucket([{ Target: { Attribute: 'Tags' }, Evaluation: 'Static' }]).tripped, false);
    assert.equal(
      guardChangeSet(
        changeSet(
          row({
            type: 'AWS::CloudFront::Distribution',
            detailList: [propertyDetail('LifecycleConfiguration')],
          }),
        ),
      ).tripped,
      false,
    );
  });

  it('exempts the CDKMetadata row from conditional replacement only', () => {
    const metadata = { type: 'AWS::CDK::Metadata', id: 'CDKMetadata' };
    assert.equal(
      guardChangeSet(changeSet(row({ ...metadata, replacement: 'Conditional' }))).tripped,
      false,
    );
    assert.equal(
      guardChangeSet(changeSet(row({ ...metadata, replacement: 'True' }))).tripped,
      true,
    );
  });

  const functionTemplate = { Resources: { Fn: { Type: 'AWS::Lambda::Function' } } };
  it('passes a dynamic permission row whose source keeps its identity, by type', () => {
    // The function is updated in place: its ARN is unchanged.
    const inPlace = guardChangeSet(
      changeSet(row({ type: 'AWS::Lambda::Function', id: 'Fn' }), permission('Fn.Arn')),
    );
    assert.equal(inPlace.tripped, false);
    assert.deepEqual(inPlace.reevaluated, ['Modify AWS::Lambda::Permission Grant']);
    // The function has no row: unchanged, with its type from the reviewed template.
    assert.equal(
      guardChangeSet(changeSet(permission('Fn.Arn')), { template: functionTemplate }).tripped,
      false,
    );
    // A ResourceReference (Ref) to a function is its unchanged name.
    assert.equal(
      guardChangeSet(changeSet(byRef('Fn')), { template: functionTemplate }).tripped,
      false,
    );
  });

  it('needs the source type: no row and no template, or a template that disagrees, trips', () => {
    assert.equal(guardChangeSet(changeSet(permission('Fn.Arn'))).tripped, true);
    assert.equal(
      guardChangeSet(changeSet(permission('Fn.Arn')), { template: { Resources: {} } }).tripped,
      true,
    );
    assert.equal(
      guardChangeSet(
        changeSet(row({ type: 'AWS::Lambda::Function', id: 'Fn' }), permission('Fn.Arn')),
        {
          template: { Resources: { Fn: { Type: 'Custom::Thing' } } },
        },
      ).tripped,
      true,
    );
  });

  it('trips a stable-sounding attribute on a type that does not fix it', () => {
    for (const [type, cause] of [
      // A custom resource can return a different Id on update with the same physical ID.
      ['Custom::Provider', 'Src.Id'],
      ['AWS::CloudFormation::CustomResource', 'Src.Arn'],
      // Lambda::Url has no documented Ref here; Function has no DomainName.
      ['AWS::Lambda::Url', 'Src'],
      ['AWS::Lambda::Function', 'Src.DomainName'],
    ]) {
      const source = row({ type, id: 'Src' });
      const grant = cause.includes('.') ? permission(cause) : byRef(cause);
      assert.equal(guardChangeSet(changeSet(source, grant)).tripped, true, type + ' ' + cause);
    }
  });

  it('pairs the change source with the cause: a Ref needs ResourceReference, an attribute ResourceAttribute', () => {
    const source = row({ type: 'AWS::Lambda::Function', id: 'Fn' });
    // An attribute-shaped cause reported as a reference, and a bare cause reported as an attribute.
    assert.equal(guardChangeSet(changeSet(source, byRef('Fn.Arn'))).tripped, true);
    assert.equal(guardChangeSet(changeSet(source, permission('Fn'))).tripped, true);
  });

  it('trips an unresolved dynamic permission row: a replaced source, an unstable attribute or an unknown cause', () => {
    for (const rows of [
      // The function is replaced, so its ARN may change and the permission be recreated.
      [row({ type: 'AWS::Lambda::Function', id: 'Fn', replacement: 'True' }), permission('Fn.Arn')],
      [
        row({ type: 'AWS::Lambda::Function', id: 'Fn', replacement: 'Conditional' }),
        permission('Fn.Arn'),
      ],
      // An attribute that changes on update (a published version number).
      [row({ type: 'AWS::Lambda::Version', id: 'Ver' }), permission('Ver.Version')],
      // No causing entity.
      [permission(undefined)],
      // A malformed causing entity.
      [permission('A.B.C')],
    ]) {
      const result = guardChangeSet(changeSet(...rows));
      assert.equal(result.tripped, true);
      assert.ok(result.reasons.includes('Modify AWS::Lambda::Permission Grant'));
    }
  });

  it('proves a chain of re-evaluations, but not a cycle', () => {
    const url = row({
      type: 'AWS::Lambda::Url',
      id: 'Url',
      replacement: 'Conditional',
      detailList: [reevaluation('Fn.Arn')],
    });
    const distribution = row({
      id: 'Dist',
      detailList: [reevaluation('Url.FunctionUrl')],
    });
    const chain = guardChangeSet(
      changeSet(row({ type: 'AWS::Lambda::Function', id: 'Fn' }), url, distribution),
    );
    assert.equal(chain.tripped, false);
    assert.equal(chain.reevaluated.length, 2);
    const a = row({
      type: 'AWS::Lambda::Permission',
      id: 'A',
      replacement: 'Conditional',
      detailList: [reevaluation('B.Arn')],
    });
    const b = row({
      type: 'AWS::Lambda::Permission',
      id: 'B',
      replacement: 'Conditional',
      detailList: [reevaluation('A.Arn')],
    });
    assert.equal(guardChangeSet(changeSet(a, b)).tripped, true);
  });

  it('trips the same permission row once it has a static detail', () => {
    const direct = row({
      type: 'AWS::Lambda::Permission',
      id: 'Grant',
      replacement: 'Conditional',
      detailList: [reevaluation('Fn.Arn'), staticDetail],
    });
    assert.equal(guardChangeSet(changeSet(direct)).tripped, true);
  });

  it('does not treat a row without details as re-evaluated', () => {
    const result = guardChangeSet(
      changeSet(row({ type: 'AWS::Lambda::Permission', detailList: [] })),
    );
    assert.equal(result.tripped, true);
  });

  it('never treats a true replacement as re-evaluated', () => {
    const result = guardChangeSet(
      changeSet(
        row({ type: 'AWS::S3::Bucket', replacement: 'True', detailList: [reevaluation('Fn.Arn')] }),
      ),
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

  it('recognizes only positive no-change signatures', () => {
    assert.equal(noChanges({ cdkOutput: ' ✅  PortfolioStack (no changes)' }), true);
    assert.equal(
      noChanges({ cdkOutput: 'No changes are to be performed on PortfolioStack.' }),
      true,
    );
    for (const reason of [
      "The submitted information didn't contain changes. Submit different information to create a change set.",
      'No updates are to be performed.',
    ]) {
      assert.equal(noChanges({ changeSet: { Status: 'FAILED', StatusReason: reason } }), true);
    }
    assert.equal(noChanges({}), false);
    assert.equal(
      noChanges({ changeSet: { Status: 'FAILED', StatusReason: 'Template format error' } }),
      false,
    );
    assert.equal(noChanges({ changeSet: fixture('h4-cutover') }), false);
    const { outputs } = pipelineOutputs(undefined);
    assert.equal(outputs['has-changes'], 'false');
    assert.ok(!('change-set-ref' in outputs));
  });

  it('reports the guard, Lambda and site-edge results and a reference without the account', () => {
    const { outputs, summary } = pipelineOutputs({ ...fixture('g1-removals'), ChangeSetId: ARN });
    assert.equal(outputs['has-changes'], 'true');
    assert.equal(outputs['change-set-ref'], REF);
    assert.ok(!('change-set-arn' in outputs));
    assert.doesNotMatch(Object.values(outputs).join('\n'), /\d{12}/);
    assert.equal(outputs.guard, 'tripped');
    assert.equal(outputs['lambda-changed'], 'false');
    assert.equal(summary[0], 'Guard: tripped');
  });

  it('round-trips the reference into the trusted account ARN and rejects anything else', () => {
    assert.equal(changeSetRef(ARN), REF);
    assert.equal(changeSetArn({ region: 'us-east-1', account: '000000000000' }, REF), ARN);
    for (const bad of ['<elided>', 'arn:aws:cloudformation:us-east-1:000000000000:stack/x/y']) {
      assert.throws(() => changeSetRef(bad), /change-set ARN/);
    }
    for (const bad of [undefined, 'name', 'name/not-a-uuid', REF + '/x', '../' + REF]) {
      assert.throws(
        () => changeSetArn({ region: 'us-east-1', account: '0' }, bad),
        /<name>\/<uuid>/,
      );
    }
  });
});

const notFound = () => {
  throw Object.assign(new Error('Command failed'), {
    stderr: 'An error occurred (ChangeSetNotFound) when calling the DescribeChangeSet operation',
  });
};
const outcome = (cdkOutput, describeChangeSet) =>
  preparedOutcome({ cdkOutput, describe: describeChangeSet, stack: 'PortfolioStack' });

describe('preparedOutcome', () => {
  const executable = { ...fixture('h4-cutover'), ChangeSetId: ARN, ExecutionStatus: 'AVAILABLE' };
  it('is a no-op when CDK reported no changes and removed the empty change set', () => {
    assert.equal(outcome('PortfolioStack (no changes)', notFound), undefined);
  });

  it('is a no-op when the change set failed because it was empty', () => {
    const failed = {
      Status: 'FAILED',
      ExecutionStatus: 'UNAVAILABLE',
      StatusReason: "The submitted information didn't contain changes.",
    };
    assert.equal(
      outcome('', () => failed),
      undefined,
    );
  });

  it('fails when the change set disappeared after CDK prepared it', () => {
    assert.throws(
      () => outcome('Changeset portfolio-x created and waiting in review', notFound),
      /disappeared without a no-change report/,
    );
  });

  it('fails on any other describe error', () => {
    assert.throws(
      () =>
        outcome('', () => {
          throw new Error('AccessDenied');
        }),
      /AccessDenied/,
    );
  });

  it('requires an executable change set', () => {
    assert.equal(
      outcome('', () => executable),
      executable,
    );
    for (const change of [
      { ExecutionStatus: 'UNAVAILABLE' },
      { ExecutionStatus: 'EXECUTE_COMPLETE' },
      { Status: 'CREATE_PENDING' },
      { Status: 'FAILED', StatusReason: 'Template error' },
      { ChangeSetId: undefined },
    ]) {
      assert.throws(
        () => outcome('', () => ({ ...executable, ...change })),
        /No executable change set/,
      );
    }
  });
});

describe('lifecycle rows', () => {
  for (const action of ['Add', 'Remove']) {
    it(`sets the site-edge flag for ${action} of the CSP policy or the SPA rewrite, with no details`, () => {
      for (const target of [
        { type: 'AWS::CloudFront::ResponseHeadersPolicy', id: 'SiteHeaders' },
        { type: 'AWS::CloudFront::Function', id: 'SiteSpaRewrite1234' },
      ]) {
        assert.equal(
          siteEdgeChanged(
            changeSet(row({ ...target, action, replacement: undefined, detailList: [] })),
          ),
          true,
        );
      }
    });

    it(`sets the Lambda flag for ${action} of a function, with no details`, () => {
      assert.equal(
        lambdaChanged(
          changeSet(
            row({
              type: 'AWS::Lambda::Function',
              id: 'ContactFunction1CFEEAD3',
              action,
              replacement: undefined,
              detailList: [],
            }),
          ),
        ),
        true,
      );
    });
  }

  it('sets the Lambda flag for a replacement and leaves both flags clear for unrelated rows', () => {
    assert.equal(
      lambdaChanged(
        changeSet(
          row({
            type: 'AWS::Lambda::Function',
            id: 'ContactFunction1CFEEAD3',
            replacement: 'True',
            detailList: [{ ...dynamicDetail, CausingEntity: 'Role.Arn' }],
          }),
        ),
      ),
      true,
    );
    const unrelated = changeSet(
      row({ type: 'AWS::S3::Bucket', action: 'Add', replacement: undefined, detailList: [] }),
      row({ type: 'AWS::CloudFront::Function', id: 'Other', action: 'Remove', detailList: [] }),
      row({ type: 'AWS::Lambda::Permission', action: 'Add', detailList: [] }),
      // A custom-resource handler is not the contact function backend CD promotes.
      row({
        type: 'AWS::Lambda::Function',
        id: 'CustomCDKBucketDeployment81C01536',
        action: 'Remove',
        detailList: [],
      }),
    );
    assert.equal(siteEdgeChanged(unrelated), false);
    assert.equal(lambdaChanged(unrelated), false);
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

describe('recorded alias-era change set (M-01 changed-email probe)', () => {
  it('trips on the policy and the replaced subscription, and proves all 9 re-evaluations', () => {
    const set = fixture('owner-email-probe');
    const result = guardChangeSet(set);
    assert.deepEqual(result.reasons, [
      'Modify AWS::IAM::Policy ContactFunctionServiceRoleDefaultPolicyE28D1695',
      'Modify AWS::SNS::Subscription OperationalAlarmsTopicTokenSubscription1AC2746BF',
    ]);
    assert.equal(result.reevaluated.length, 9);
    // The function's environment changes statically, so backend CD must promote it.
    assert.equal(lambdaChanged(set), true);
    assert.equal(siteEdgeChanged(set), false);
  });
});
