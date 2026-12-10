import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  ALIAS,
  assertSmoke,
  cliOptions,
  CONFIG_FIELDS,
  deployFunction,
  main,
  recordedRollback,
  rollback,
  smokeEvent,
  STABLE_STATUSES,
} from './backend-deploy.mjs';

const COMMIT = 'c'.repeat(40);
const FUNCTION = 'PortfolioStack-ContactFunction1CFEEAD3-abc';
const MARKER = 'owner-marker@example.invalid';

function zip(t, contents = 'bundle-v2') {
  const dir = mkdtempSync(join(tmpdir(), 'backend-deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'contact.zip');
  writeFileSync(path, contents);
  return { path, sha: createHash('sha256').update(contents).digest('base64') };
}

/** The value after `name` in an argument list. */
const option = (args, name) => args[args.indexOf(name) + 1];

/** The contact module's answer to an empty request: what the smoke test must see. */
const VALIDATION = {
  statusCode: 400,
  body: JSON.stringify({
    ok: false,
    message: 'Validation failed',
    fieldErrors: { name: ['Required'], email: ['Required'], message: ['Required'] },
  }),
};

const config = (codeSha256, overrides = {}) => ({
  CodeSha256: codeSha256,
  Environment: { Variables: { OWNER_EMAIL: MARKER, NODE_ENV: 'production' } },
  MemorySize: 512,
  Timeout: 10,
  Role: 'arn:aws:iam::123456789012:role/contact',
  Runtime: 'nodejs26.x',
  Handler: 'main.handler',
  Architectures: ['arm64'],
  Layers: null,
  LoggingConfig: { LogFormat: 'Text', LogGroup: '/aws/lambda/contact' },
  Description: 'Contact form handler (NestJS)',
  EphemeralStorage: { Size: 512 },
  KMSKeyArn: null,
  VpcConfig: null,
  TracingConfig: { Mode: 'PassThrough' },
  DeadLetterConfig: null,
  FileSystemConfigs: null,
  SnapStart: { ApplyOn: 'None', OptimizationStatus: 'Off' },
  PackageType: 'Zip',
  ImageConfigResponse: null,
  ...overrides,
});

const DISTRIBUTION = 'E2EXAMPLE';
const ALIAS_HOST = 'aliasurl.lambda-url.us-east-1.on.aws';
const FUNCTION_HOST = 'functionurl.lambda-url.us-east-1.on.aws';
/** The distribution's origins once CloudFront calls the alias: the site bucket and live's URL. */
const ALIAS_ORIGINS = ['site.s3.us-east-1.amazonaws.com', ALIAS_HOST];
/** What a forward deploy to 7 from 6 left on the alias. */
const DEPLOYED = `commit ${COMMIT} verified 2026-12-09T05:00:00.000Z previous 6`;

/** Lambda's conditional writes: a stale revision fails as PreconditionFailedException. */
function precondition(args, current) {
  if (option(args, '--revision-id') !== current) throw new Error('PreconditionFailedException');
}

/** A 400 Function URL response with `value` as its JSON body. */
const badRequest = (value) => ({ statusCode: 400, body: JSON.stringify(value) });

/**
 * A stub `aws` over a small Lambda and CloudFront model. `versions` maps published numbers to
 * configurations; `origins` are the distribution's origin domains. `publish` decides what
 * publish-version does: 'lambda' as Lambda does (a new version only if $LATEST changed since the
 * last publish, and any code upload counts, even of identical bytes), 'new' always adds one,
 * 'hidden' adds one but answers $LATEST, a function `(add) => Version` decides itself, and any
 * other string is returned without adding.
 */
function stubAws({
  zipSha,
  versions = { 7: config('old-sha') },
  alias = '7',
  status = 'UPDATE_COMPLETE',
  publish = 'new',
  latestOverrides = {},
  smoke = VALIDATION,
  functionError,
  origin = 'alias-with-fallback',
  origins = ALIAS_ORIGINS,
  description = DEPLOYED,
  distributionStatus = 'Deployed',
  latestSha = 'old-sha',
} = {}) {
  const state = {
    versions: { ...versions },
    alias,
    description,
    aliasRevision: 'alias-rev-1',
    latest: config(latestSha),
    latestRevision: 'latest-rev-1',
    changed: false,
    updateStatus: 'Successful',
  };
  const add = () => {
    const next = String(Math.max(0, ...Object.keys(state.versions).map(Number)) + 1);
    state.versions[next] = { ...state.latest };
    state.changed = false;
    return next;
  };
  const calls = [];
  const aws = (args) => {
    calls.push(args);
    const [service, command] = args;
    if (service === 'cloudformation' && command === 'describe-stacks') {
      return JSON.stringify({
        Status: status,
        Outputs: [
          { OutputKey: 'ContactFunctionName', OutputValue: FUNCTION },
          { OutputKey: 'DistributionId', OutputValue: DISTRIBUTION },
          ...(origin ? [{ OutputKey: 'ContactOrigin', OutputValue: origin }] : []),
        ],
      });
    }
    if (service === 'cloudfront' && command === 'get-distribution') {
      assert.equal(option(args, '--id'), DISTRIBUTION);
      return JSON.stringify({ Status: distributionStatus, Domains: origins });
    }
    assert.equal(service, 'lambda');
    switch (command) {
      case 'get-function-url-config':
        assert.equal(option(args, '--qualifier'), ALIAS);
        return JSON.stringify({ FunctionUrl: `https://${ALIAS_HOST}/` });
      case 'get-alias':
        return JSON.stringify({
          FunctionVersion: state.alias,
          RevisionId: state.aliasRevision,
          Description: state.description,
        });
      case 'list-versions-by-function':
        return JSON.stringify([
          { Version: '$LATEST', CodeSha256: state.latest.CodeSha256 },
          ...Object.entries(state.versions).map(([Version, { CodeSha256 }]) => ({
            Version,
            CodeSha256,
          })),
        ]);
      case 'update-function-code':
        precondition(args, state.latestRevision);
        state.latest = config(zipSha, latestOverrides);
        state.latestRevision = `latest-rev-${calls.length}`;
        state.changed = true;
        return JSON.stringify({ CodeSha256: zipSha });
      case 'wait':
        return '';
      case 'publish-version': {
        precondition(args, state.latestRevision);
        if (option(args, '--code-sha256') !== state.latest.CodeSha256) {
          throw new Error('InvalidParameterValueException');
        }
        if (typeof publish === 'function') return JSON.stringify({ Version: publish(add) });
        if (publish === 'new') return JSON.stringify({ Version: add() });
        if (publish === 'hidden') {
          add();
          return JSON.stringify({ Version: '$LATEST' });
        }
        if (publish === 'lambda') {
          const newest = String(Math.max(...Object.keys(state.versions).map(Number)));
          return JSON.stringify({ Version: state.changed ? add() : newest });
        }
        return JSON.stringify({ Version: publish });
      }
      case 'get-function-configuration': {
        const qualifier = args.includes('--qualifier') ? option(args, '--qualifier') : undefined;
        const found = qualifier ? state.versions[qualifier] : state.latest;
        if (!found) throw new Error('ResourceNotFoundException');
        return JSON.stringify(
          qualifier
            ? found
            : {
                ...found,
                RevisionId: state.latestRevision,
                State: 'Active',
                LastUpdateStatus: state.updateStatus,
              },
        );
      }
      case 'invoke':
        writeFileSync(
          args.find((arg) => arg.endsWith('response.json')),
          JSON.stringify(smoke),
        );
        return JSON.stringify({ FunctionError: functionError ?? null });
      case 'update-alias':
        precondition(args, state.aliasRevision);
        state.aliasRevision = 'alias-rev-2';
        state.alias = option(args, '--function-version');
        state.description = option(args, '--description');
        return JSON.stringify({ FunctionVersion: state.alias });
      default:
        throw new Error('unexpected aws call: ' + args.join(' '));
    }
  };
  return { aws, calls, state };
}

const commands = (calls) => calls.map((args) => args[1]);
const deploy = (stub, zipPath, extra = {}) =>
  deployFunction({ zipPath, aws: stub.aws, commit: COMMIT, ...extra });

describe('smoke request', () => {
  it('the smoke request has no side effects', () => {
    // An empty body fails the shared contact schema, so the handler answers 400 before any S3 or
    // SES call (backend/apps/contact/src/contact.lambda.spec.ts runs the same body through it).
    const event = smokeEvent();
    assert.equal(event.body, '{}');
    assert.equal(event.rawPath, '/api/contact');
    assert.equal(event.requestContext.http.method, 'POST');
    assert.equal(
      event.headers['x-amz-content-sha256'],
      createHash('sha256').update('{}').digest('hex'),
    );
    assert.doesNotThrow(() => assertSmoke(VALIDATION));
    for (const payload of [{ statusCode: 200 }, { statusCode: 502 }, {}, null]) {
      assert.throws(() => assertSmoke(payload), /Smoke test failed: expected status 400/);
    }
  });

  it('accepts only the contact validation rejection, not any 400 (H2-04)', () => {
    const valid = JSON.parse(VALIDATION.body);
    for (const [label, payload] of [
      ['generic 400', badRequest({ message: 'Bad Request', statusCode: 400 })],
      ['ok true', badRequest({ ...valid, ok: true })],
      ['other message', badRequest({ ...valid, message: 'Too many requests' })],
      ['field missing', badRequest({ ...valid, fieldErrors: { name: ['Required'] } })],
      ['empty field', badRequest({ ...valid, fieldErrors: { ...valid.fieldErrors, email: [] } })],
    ]) {
      assert.throws(
        () => assertSmoke(payload),
        /Smoke test failed: the 400 is not the contact validation response/,
        label,
      );
    }
    for (const payload of [{ statusCode: 400 }, { statusCode: 400, body: '<html>' + MARKER }]) {
      assert.throws(
        () => assertSmoke(payload),
        (error) => /body is not JSON/.test(error.message) && !error.message.includes(MARKER),
      );
    }
  });
});

describe('contact origin gate (H2-01)', () => {
  it('refuses deploy and rollback until CloudFront calls the alias', (t) => {
    const { path, sha } = zip(t);
    for (const origin of [null, 'function', 'something-else']) {
      const label = origin ?? 'missing';
      const stub = stubAws({ zipSha: sha, origin });
      assert.throws(
        () => deploy(stub, path),
        /CloudFront still serves \$LATEST on PortfolioStack .*Cut the contact origin over/,
        label,
      );
      assert.deepEqual(commands(stub.calls), ['describe-stacks'], label);

      const back = stubAws({ versions: { 6: config('a'), 7: config('b') }, origin });
      assert.throws(() => rollback({ version: '6', aws: back.aws }), /CloudFront still serves/);
      assert.deepEqual(commands(back.calls), ['describe-stacks'], label);
    }
    for (const origin of ['alias-with-fallback', 'alias']) {
      assert.equal(deploy(stubAws({ zipSha: sha, origin }), path).version, '8', origin);
    }
  });

  it('refuses a failed or unrecognized stack state, whatever ContactOrigin says', (t) => {
    const { path, sha } = zip(t);
    for (const status of [
      'UPDATE_FAILED',
      'UPDATE_ROLLBACK_FAILED',
      'ROLLBACK_COMPLETE',
      'ROLLBACK_FAILED',
      'DELETE_FAILED',
      'IMPORT_ROLLBACK_FAILED',
      'SOMETHING_NEW',
      null,
    ]) {
      const label = String(status);
      const stub = stubAws({ zipSha: sha, status, origin: 'alias' });
      assert.throws(() => deploy(stub, path), /not a completed release; recover the stack/, label);
      assert.deepEqual(commands(stub.calls), ['describe-stacks'], label);
      const back = stubAws({ versions: { 6: config('a'), 7: config('b') }, status });
      assert.throws(() => rollback({ version: '6', aws: back.aws }), /not a completed release/);
      assert.deepEqual(commands(back.calls), ['describe-stacks'], label);
    }
    for (const status of STABLE_STATUSES) {
      assert.equal(deploy(stubAws({ zipSha: sha, status }), path).version, '8', status);
    }
  });

  it('refuses while CloudFront is still propagating a change', (t) => {
    const { path, sha } = zip(t);
    for (const distributionStatus of ['InProgress', null]) {
      const stub = stubAws({ zipSha: sha, distributionStatus });
      assert.throws(() => deploy(stub, path), /still propagating a change on PortfolioStack/);
      assert.ok(!commands(stub.calls).includes('update-function-code'));
      const back = stubAws({ versions: { 6: config('a'), 7: config('b') }, distributionStatus });
      assert.throws(() => rollback({ version: '6', aws: back.aws }), /still propagating/);
      assert.ok(!commands(back.calls).includes('update-alias'));
    }
  });

  it("refuses unless CloudFront's Lambda origin is live's URL, whatever the stack says", (t) => {
    const { path, sha } = zip(t);
    for (const [label, origins] of [
      ['still the function URL', ['site.s3.us-east-1.amazonaws.com', FUNCTION_HOST]],
      ['both URLs', [ALIAS_HOST, FUNCTION_HOST]],
      ['no Lambda origin', ['site.s3.us-east-1.amazonaws.com']],
      ['unreadable', null],
    ]) {
      const stub = stubAws({ zipSha: sha, origins });
      assert.throws(
        () => deploy(stub, path),
        /CloudFront's Lambda origin on PortfolioStack is not live's function URL/,
        label,
      );
      assert.ok(!commands(stub.calls).includes('update-function-code'), label);
      assert.ok(!commands(stub.calls).includes('get-alias'), label);
      const back = stubAws({ versions: { 6: config('a'), 7: config('b') }, origins });
      assert.throws(() => rollback({ version: '6', aws: back.aws }), /is not live's function URL/);
      assert.ok(!commands(back.calls).includes('update-alias'), label);
    }
  });
});

describe('deployFunction', () => {
  it('smoke-tests the new version before moving live', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    const result = deploy(stub, path);
    assert.deepEqual(result, {
      functionName: FUNCTION,
      previous: '7',
      version: '8',
      reused: false,
      rollbackTarget: '7',
      verifiedAt: result.verifiedAt,
    });
    const order = commands(stub.calls);
    assert.ok(order.indexOf('update-function-code') < order.indexOf('wait'));
    assert.ok(order.indexOf('wait') < order.indexOf('publish-version'));
    const invoke = stub.calls.find((args) => args[1] === 'invoke');
    assert.equal(invoke[invoke.indexOf('--qualifier') + 1], '8');
    assert.ok(order.indexOf('invoke') < order.indexOf('update-alias'));
    const update = stub.calls.find((args) => args[1] === 'update-alias');
    assert.equal(update[update.indexOf('--function-version') + 1], '8');
    assert.equal(update[update.indexOf('--name') + 1], ALIAS);
    const publish = stub.calls.find((args) => args[1] === 'publish-version');
    assert.equal(publish[publish.indexOf('--code-sha256') + 1], sha);
    assert.equal(publish[publish.indexOf('--revision-id') + 1], stub.state.latestRevision);
    assert.equal(update[update.indexOf('--revision-id') + 1], 'alias-rev-1');
    // No --publish: publishing is a separate, verified step.
    assert.ok(!stub.calls.some((args) => args.includes('--publish')));
    assert.equal(stub.state.alias, '8');
  });

  it('records the commit on the alias', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    let clock = Date.parse('2026-12-10T05:00:00Z');
    let publishedAt;
    const now = () => new Date(clock);
    const aws = (args) => {
      if (args[1] === 'publish-version') publishedAt = clock;
      clock += 1000;
      return stub.aws(args);
    };
    deployFunction({ zipPath: path, aws, commit: COMMIT, now });
    const update = stub.calls.find((args) => args[1] === 'update-alias');
    const description = update[update.indexOf('--description') + 1];
    const match = /^commit ([0-9a-f]{40}) verified (\S+) previous 7$/.exec(description);
    assert.ok(match, description);
    assert.equal(match[1], COMMIT);
    assert.ok(Date.parse(match[2]) >= publishedAt, 'verified no earlier than publish-version');

    // The recorded predecessor is the rollback target; the rollback records none.
    const back = stubAws({ versions: { 7: config('x'), 8: config('y') }, alias: '8' });
    back.state.description = description;
    rollback({ version: '7', aws: back.aws });
    assert.equal(back.state.description, 'rollback to 7 from 8');
  });

  it('refuses a missing or malformed commit', (t) => {
    const { path, sha } = zip(t);
    for (const commit of [undefined, '', 'abc', 'C'.repeat(40)]) {
      const stub = stubAws({ zipSha: sha });
      assert.throws(() => deploy(stub, path, { commit }), /GITHUB_SHA/);
      assert.deepEqual(stub.calls, []);
    }
  });

  it('reuses a verified version when nothing changed', (t) => {
    const { path, sha } = zip(t);
    // Version 8 already holds this build and configuration; live is still on 7.
    const stub = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 8: config(sha) },
      publish: '8',
    });
    const result = deploy(stub, path);
    assert.equal(result.version, '8');
    assert.equal(result.reused, true);
    assert.ok(!commands(stub.calls).includes('publish-version'), 'no identical copy is published');
    const invoke = stub.calls.find((args) => args[1] === 'invoke');
    assert.equal(invoke[invoke.indexOf('--qualifier') + 1], '8');
    assert.equal(stub.state.alias, '8');
  });

  it('skips the upload when $LATEST already holds this build', (t) => {
    const { path, sha } = zip(t);
    // An infra release staged this build; no version holds it with this configuration yet.
    const stub = stubAws({ zipSha: sha, latestSha: sha });
    const result = deploy(stub, path);
    assert.ok(!commands(stub.calls).includes('update-function-code'));
    const publish = stub.calls.find((args) => args[1] === 'publish-version');
    assert.equal(option(publish, '--revision-id'), 'latest-rev-1', 'conditional on the read');
    assert.equal(result.version, '8');
    assert.equal(result.reused, false);
  });

  it('a re-run after a rollback reuses the promoted version (H3 reuse gate)', (t) => {
    const { path, sha } = zip(t);
    // As live on 2026-12-10: version 1 from CDK, version 2 from the first deploy (same bytes),
    // then a rollback to 1. Lambda publishes after any upload, so uploading again made version 3.
    const stub = stubAws({
      zipSha: sha,
      latestSha: sha,
      versions: { 1: config(sha), 2: config(sha) },
      alias: '1',
      description: 'rollback to 1 from 2',
      publish: 'lambda',
    });
    const result = deploy(stub, path);
    assert.deepEqual([result.version, result.reused, result.rollbackTarget], ['2', true, '1']);
    assert.ok(!commands(stub.calls).includes('update-function-code'));
    assert.ok(!commands(stub.calls).includes('publish-version'));
    assert.deepEqual(Object.keys(stub.state.versions), ['1', '2'], 'no version 3');
    assert.match(stub.state.description, /previous 1$/);
  });

  it("a deploy, rollback and re-run of one build publish once under Lambda's rules", (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha, publish: 'lambda' });
    assert.equal(deploy(stub, path).version, '8');
    rollback({ version: '7', aws: stub.aws });
    const again = deploy(stub, path);
    assert.deepEqual([again.version, again.reused], ['8', true]);
    assert.deepEqual(Object.keys(stub.state.versions), ['7', '8']);
  });

  it('re-checks $LATEST before promoting a reused version (H3 review P2)', (t) => {
    const { path, sha } = zip(t);
    const reuse = () =>
      stubAws({
        zipSha: sha,
        latestSha: sha,
        versions: { 7: config('old-sha'), 8: config(sha) },
      });
    /** Runs deploy with `change` applied to the stub while the smoke test runs. */
    const during = (stub, change) => {
      const aws = (args) => {
        if (args[1] === 'invoke') change(stub.state);
        return stub.aws(args);
      };
      return () => deployFunction({ zipPath: path, aws, commit: COMMIT });
    };
    for (const [label, change, message] of [
      [
        'configuration',
        (state) => (state.latest = config(sha, { Environment: { Variables: { X: MARKER } } })),
        /\$LATEST changed during the deploy \(Environment\); live is unchanged/,
      ],
      ['revision only', (state) => (state.latestRevision = 'latest-rev-other'), /\(RevisionId\)/],
      ['update in progress', (state) => (state.updateStatus = 'InProgress'), /being updated/],
    ]) {
      const stub = reuse();
      assert.throws(
        during(stub, change),
        (error) => message.test(error.message) && !error.message.includes(MARKER),
        label,
      );
      assert.ok(!commands(stub.calls).includes('publish-version'), label);
      assert.ok(!commands(stub.calls).includes('update-alias'), label);
      assert.equal(stub.state.alias, '7', label);
    }

    // After a publish only the content counts: a revision move alone (as publishing itself may
    // cause) still promotes, while a content change refuses.
    const published = stubAws({ zipSha: sha });
    assert.equal(
      during(published, (state) => (state.latestRevision = 'latest-rev-after-publish'))().version,
      '8',
    );
    const changed = stubAws({ zipSha: sha });
    assert.throws(
      during(changed, (state) => (state.latest = config(sha, { Timeout: 30 }))),
      /changed during the deploy \(Timeout\)/,
    );
    assert.equal(changed.state.alias, '7');
  });

  it('reads configuration only for versions of this build (H3 review P3)', (t) => {
    const { path, sha } = zip(t);
    const history = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [String(i + 1), config(`old-${i}`)]),
    );
    const stub = stubAws({ zipSha: sha, versions: history, alias: '40' });
    stub.state.description = DEPLOYED.replace('previous 6', 'previous 39');
    assert.equal(deploy(stub, path).version, '41');
    const qualified = stub.calls.filter(
      (args) => args[1] === 'get-function-configuration' && args.includes('--qualifier'),
    );
    assert.deepEqual(
      qualified.map((args) => option(args, '--qualifier')),
      ['41'],
      'only the new version is read',
    );
  });

  it('does not trust the publish response', (t) => {
    const { path, sha } = zip(t);
    // publish-version publishes but answers $LATEST; the new version is found by listing.
    const listed = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 9: config('other-sha') },
      publish: 'hidden',
    });
    assert.equal(deploy(listed, path).version, '10');

    // publish-version names a version whose configuration differs; the new one is still found.
    const wrongHint = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 9: config(sha, { MemorySize: 1024 }) },
      publish: (add) => (add(), '9'),
    });
    assert.equal(deploy(wrongHint, path).version, '10');

    // No version matches: nothing is invoked or promoted.
    const none = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 9: config(sha, { Timeout: 30 }) },
      publish: '9',
    });
    assert.throws(
      () => deploy(none, path),
      /No published version holds this build and configuration/,
    );
    assert.ok(!commands(none.calls).includes('invoke'));
    assert.ok(!commands(none.calls).includes('update-alias'));
    assert.equal(none.state.alias, '7');
  });

  it('refuses a version with another build or configuration', (t) => {
    const { path, sha } = zip(t);
    for (const [label, versionConfig, field] of [
      ['CodeSha256', config('another-sha'), 'CodeSha256'],
      [
        'Environment',
        config(sha, { Environment: { Variables: { OWNER_EMAIL: 'changed-' + MARKER } } }),
        'Environment',
      ],
    ]) {
      const stub = stubAws({
        zipSha: sha,
        versions: { 7: config('old-sha'), 8: versionConfig },
        publish: '8',
      });
      assert.throws(
        () => deploy(stub, path),
        (error) => {
          assert.match(error.message, new RegExp(`version 8 differs in ${field}`), label);
          assert.ok(!error.message.includes(MARKER), `${label}: the message names the field only`);
          return true;
        },
      );
      assert.ok(!commands(stub.calls).includes('invoke'), label);
      assert.ok(!commands(stub.calls).includes('update-alias'), label);
    }
  });

  it('refuses when $LATEST does not hold the uploaded build', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    const aws = (args) => {
      const out = stub.aws(args);
      // A concurrent update replaces $LATEST between the upload and the check.
      if (args[1] === 'wait') stub.state.latest = config('concurrent-sha');
      return out;
    };
    assert.throws(
      () => deployFunction({ zipPath: path, aws, commit: COMMIT }),
      /\$LATEST does not hold this build/,
    );
    assert.ok(!commands(stub.calls).includes('publish-version'));
    assert.ok(!commands(stub.calls).includes('update-alias'));
  });

  it('uploads only over the $LATEST it read (H2-02 follow-up)', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    const aws = (args) => {
      // Another writer changes $LATEST between the revision read and the upload.
      if (args[1] === 'update-function-code') stub.state.latestRevision = 'latest-rev-other';
      return stub.aws(args);
    };
    assert.throws(
      () => deployFunction({ zipPath: path, aws, commit: COMMIT }),
      /PreconditionFailedException/,
    );
    assert.equal(stub.state.latest.CodeSha256, 'old-sha', "the other writer's $LATEST stands");
    assert.ok(!commands(stub.calls).includes('publish-version'));
    assert.equal(stub.state.alias, '7');
  });

  it('publishes only the $LATEST it verified (H2-02)', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    const aws = (args) => {
      // A configuration change lands between the verification read and publish-version.
      if (args[1] === 'publish-version') stub.state.latestRevision = 'latest-rev-concurrent';
      return stub.aws(args);
    };
    assert.throws(
      () => deployFunction({ zipPath: path, aws, commit: COMMIT }),
      /PreconditionFailedException/,
    );
    assert.ok(!commands(stub.calls).includes('invoke'));
    assert.equal(stub.state.alias, '7');
    assert.deepEqual(Object.keys(stub.state.versions), ['7']);
  });

  it('moves live only from the version it read (H2-02)', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    const aws = (args) => {
      // Someone else moves live (a rollback, another deploy) while this one smoke-tests.
      if (args[1] === 'update-alias') {
        stub.state.alias = '6';
        stub.state.aliasRevision = 'alias-rev-concurrent';
      }
      return stub.aws(args);
    };
    assert.throws(
      () => deployFunction({ zipPath: path, aws, commit: COMMIT }),
      /PreconditionFailedException/,
    );
    assert.equal(stub.state.alias, '6', 'the concurrent move stands');
  });

  it('leaves live untouched when the smoke test fails', (t) => {
    const { path, sha } = zip(t);
    for (const failure of [{ smoke: { statusCode: 502 } }, { functionError: 'Unhandled' }]) {
      const stub = stubAws({ zipSha: sha, ...failure });
      assert.throws(() => deploy(stub, path), /Smoke test failed/);
      assert.ok(!commands(stub.calls).includes('update-alias'));
      assert.equal(stub.state.alias, '7');
    }
  });

  it('waits for no stack update', (t) => {
    const { path, sha } = zip(t);
    for (const status of [
      'UPDATE_IN_PROGRESS',
      'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS',
      'UPDATE_ROLLBACK_IN_PROGRESS',
    ]) {
      const stub = stubAws({ zipSha: sha, status });
      assert.throws(
        () => deploy(stub, path),
        /PortfolioStack is updating; re-run after the infra release/,
      );
      assert.ok(!commands(stub.calls).includes('update-function-code'), status);
    }
  });

  it('queries only the fields it compares from every configuration response', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    deploy(stub, path);
    for (const args of stub.calls) {
      if (args[0] !== 'lambda' || args[1] === 'wait') continue;
      assert.ok(args.includes('--query'), args[1] + ' limits its response with --query');
    }
    const query = stub.calls.find(
      (args) =>
        args[1] === 'get-function-configuration' && option(args, '--query').includes('CodeSha256'),
    );
    // The README's release check compares the same fields (H2-06).
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const listed = /const fields = \[([^\]]+)\]/.exec(readme)[1].match(/"[A-Za-z0-9]+"/g);
    assert.deepEqual(
      listed.map((field) => field.slice(1, -1)),
      ['CodeSha256', ...CONFIG_FIELDS],
    );
    for (const field of ['CodeSha256', ...CONFIG_FIELDS]) {
      assert.ok(query[query.indexOf('--query') + 1].includes(`${field}: ${field}`), field);
    }
  });
});

describe('same-version retry', () => {
  const retried = `commit ${COMMIT} verified 2026-12-10T05:00:00.000Z previous 7`;

  it('keeps the recorded predecessor when the version is already on live', (t) => {
    const { path, sha } = zip(t);
    // Version 8 was promoted from 7; the retry finds 8 again.
    const stub = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 8: config(sha) },
      alias: '8',
      description: retried,
      publish: '8',
    });
    const result = deploy(stub, path);
    assert.equal(result.version, '8');
    assert.equal(result.rollbackTarget, '7');
    assert.match(stub.state.description, /^commit [0-9a-f]{40} verified \S+ previous 7$/);
    assert.throws(() => rollback({ version: '8', aws: stub.aws }), /already on version 8/);
    rollback({ version: '7', aws: stub.aws });
    assert.equal(stub.state.alias, '7');
  });

  it('records no target when the retried alias had none', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 8: config(sha) },
      alias: '8',
      description: 'rollback to 8 from 9',
      publish: '8',
    });
    const printed = [];
    const log = (line) => printed.push(line);
    assert.equal(
      main(['deploy', path], { aws: stub.aws, env: { GITHUB_SHA: COMMIT }, log, error: log }),
      0,
    );
    assert.doesNotMatch(stub.state.description, /previous/);
    assert.ok(
      printed.includes(
        'Rollback: none recorded; recover with a forward deploy of a revert commit.',
      ),
    );
  });
});

describe('rollback', () => {
  it('rolls back to the recorded version', () => {
    const stub = stubAws({ versions: { 6: config('a'), 7: config('b') }, alias: '7' });
    assert.deepEqual(rollback({ version: '6', aws: stub.aws }), {
      functionName: FUNCTION,
      previous: '7',
      version: '6',
    });
    assert.equal(stub.state.alias, '6');
    assert.ok(!commands(stub.calls).includes('update-function-code'));
    assert.ok(!commands(stub.calls).includes('publish-version'));
    const invoke = stub.calls.find((args) => args[1] === 'invoke');
    assert.equal(invoke[invoke.indexOf('--qualifier') + 1], '6', 'smoke-tests the target again');
    const update = stub.calls.find((args) => args[1] === 'update-alias');
    assert.equal(update[update.indexOf('--revision-id') + 1], 'alias-rev-1');
  });

  it('refuses a version whose configuration differs from the current one (H2-03)', () => {
    const stub = stubAws({
      versions: {
        6: config('a', { Environment: { Variables: { OWNER_EMAIL: 'old-' + MARKER } } }),
        7: config('b'),
      },
    });
    assert.throws(
      () => rollback({ version: '6', aws: stub.aws }),
      (error) => {
        assert.match(
          error.message,
          /Version 6 differs from the current configuration in Environment/,
        );
        assert.ok(!error.message.includes(MARKER));
        return true;
      },
    );
    assert.ok(!commands(stub.calls).includes('invoke'));
    assert.equal(stub.state.alias, '7');
  });

  it('refuses a version that fails the smoke test now (H2-03)', () => {
    for (const failure of [{ smoke: { statusCode: 500 } }, { functionError: 'Unhandled' }]) {
      const stub = stubAws({ versions: { 6: config('a'), 7: config('b') }, ...failure });
      assert.throws(() => rollback({ version: '6', aws: stub.aws }), /Smoke test failed/);
      assert.ok(!commands(stub.calls).includes('update-alias'));
      assert.equal(stub.state.alias, '7');
    }
  });

  it('goes only to the recorded predecessor (H2-03 follow-up)', () => {
    // A version published by a failed deploy never served: not a target, even if it passes smoke.
    const stub = stubAws({ versions: { 6: config('a'), 7: config('b'), 8: config('c') } });
    assert.throws(
      () => rollback({ version: '8', aws: stub.aws }),
      /recorded rollback target is version 6, not 8/,
    );
    assert.ok(!commands(stub.calls).includes('invoke'));
    assert.equal(stub.state.alias, '7');
  });

  it('refuses without a record: before any deploy, or after a rollback (H2-03 follow-up)', () => {
    for (const description of [null, '', 'rollback to 6 from 7', 'commit x verified y']) {
      const stub = stubAws({ versions: { 6: config('a'), 7: config('b') }, description });
      assert.throws(
        () => rollback({ version: '6', aws: stub.aws }),
        /records no rollback target/,
        String(description),
      );
      assert.ok(!commands(stub.calls).includes('update-alias'));
    }
    // A rollback leaves no target, so a second one refuses.
    const twice = stubAws({ versions: { 5: config('z'), 6: config('a'), 7: config('b') } });
    rollback({ version: '6', aws: twice.aws });
    assert.throws(() => rollback({ version: '5', aws: twice.aws }), /records no rollback target/);
    assert.equal(twice.state.alias, '6');
  });

  it('parses only a forward deploy record', () => {
    assert.equal(recordedRollback(DEPLOYED), '6');
    for (const description of [
      `commit ${COMMIT} verified 2026-12-09T05:00:00.000Z`,
      `commit ${COMMIT} verified 2026-12-09T05:00:00.000Z previous $LATEST`,
      `commit ${COMMIT} verified 2026-12-09T05:00:00.000Z previous 0`,
      `${DEPLOYED} `,
      'rollback to 6 from 7',
      null,
    ]) {
      assert.equal(recordedRollback(description), undefined, String(description));
    }
  });

  it('refuses an unknown or malformed version', () => {
    for (const version of ['', '0', '$LATEST', 'live', '6.1']) {
      const stub = stubAws();
      assert.throws(() => rollback({ version, aws: stub.aws }), /published version number/);
      assert.deepEqual(stub.calls, []);
    }
    const stub = stubAws({
      versions: { 7: config('b') },
      description: DEPLOYED.replace('previous 6', 'previous 5'),
    });
    assert.throws(() => rollback({ version: '5', aws: stub.aws }), /not a published version/);
    assert.ok(!commands(stub.calls).includes('update-alias'));
  });
});

describe('CLI', () => {
  it('parses deploy and rollback and rejects anything else', () => {
    assert.deepEqual(cliOptions(['deploy', 'contact.zip']), {
      command: 'deploy',
      zipPath: 'contact.zip',
      stack: 'PortfolioStack',
    });
    assert.deepEqual(cliOptions(['rollback', '7', 'OtherStack']), {
      command: 'rollback',
      version: '7',
      stack: 'OtherStack',
    });
    for (const argv of [
      [],
      ['deploy'],
      ['publish', 'x.zip'],
      ['deploy', '--zip'],
      ['deploy', 'a', 'b', 'c'],
    ]) {
      assert.equal(cliOptions(argv), undefined, argv.join(' '));
    }
  });

  it('never prints a configuration response', (t) => {
    const { path, sha } = zip(t);
    const dir = mkdtempSync(join(tmpdir(), 'backend-summary-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const summaryFile = join(dir, 'summary.md');
    writeFileSync(summaryFile, '');
    const printed = [];
    const env = { GITHUB_SHA: COMMIT, GITHUB_STEP_SUMMARY: summaryFile };
    const capture = (line) => printed.push(String(line));

    // A successful deploy, a refused one (Environment differs) and a rollback.
    const ok = stubAws({ zipSha: sha });
    assert.equal(main(['deploy', path], { aws: ok.aws, env, log: capture, error: capture }), 0);
    const refused = stubAws({
      zipSha: sha,
      versions: {
        7: config('old-sha'),
        8: config(sha, { Environment: { Variables: { OWNER_EMAIL: 'x-' + MARKER } } }),
      },
      publish: '8',
    });
    assert.equal(
      main(['deploy', path], { aws: refused.aws, env, log: capture, error: capture }),
      1,
    );
    const back = stubAws({ versions: { 6: config('a'), 7: config('b') } });
    assert.equal(main(['rollback', '6'], { aws: back.aws, env, log: capture, error: capture }), 0);

    const summary = readFileSync(summaryFile, 'utf8');
    for (const text of [...printed, summary]) {
      assert.ok(
        !text.includes(MARKER),
        'no configuration value reaches stdout, stderr or the summary',
      );
      assert.ok(!text.includes('123456789012'), 'no role ARN either');
    }
    assert.match(summary, /^Promoted new version 8 to live \(previous 7\)\.$/m);
    assert.match(summary, /^Rollback: node scripts\/backend-deploy\.mjs rollback 7$/m);
    assert.match(summary, /^Rolled live back to version 6 \(was 7\)\.$/m);
    assert.ok(printed.some((line) => /version 8 differs in Environment/.test(line)));
  });

  it('reports a reused version in the summary', (t) => {
    const { path, sha } = zip(t);
    const dir = mkdtempSync(join(tmpdir(), 'backend-summary-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const summaryFile = join(dir, 'summary.md');
    const stub = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 8: config(sha) },
      publish: '8',
    });
    const env = { GITHUB_SHA: COMMIT, GITHUB_STEP_SUMMARY: summaryFile };
    assert.equal(main(['deploy', path], { aws: stub.aws, env, log: () => {}, error: () => {} }), 0);
    assert.match(readFileSync(summaryFile, 'utf8'), /Promoted reused version 8 to live/);
  });

  it('names a non-default stack in the rollback command (H2-07)', (t) => {
    const { path, sha } = zip(t);
    const stub = stubAws({ zipSha: sha });
    const printed = [];
    const env = { GITHUB_SHA: COMMIT };
    const log = (line) => printed.push(line);
    assert.equal(main(['deploy', path, 'OtherStack'], { aws: stub.aws, env, log, error: log }), 0);
    assert.ok(printed.includes('Rollback: node scripts/backend-deploy.mjs rollback 7 OtherStack'));
    assert.equal(option(stub.calls[0], '--stack-name'), 'OtherStack');
  });

  it('prints usage and exits 2 on bad arguments', () => {
    const errors = [];
    assert.equal(
      main(['deploy'], {
        aws: () => assert.fail('no AWS call'),
        env: {},
        log: () => {},
        error: (l) => errors.push(l),
      }),
      2,
    );
    assert.match(errors[0], /^Usage:/);
  });
});
