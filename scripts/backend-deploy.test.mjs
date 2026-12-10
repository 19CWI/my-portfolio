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
  rollback,
  smokeEvent,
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
  ...overrides,
});

/**
 * A stub `aws` over a small Lambda model. `versions` maps published numbers to configurations;
 * `publish` decides what publish-version returns and whether it adds a version.
 */
function stubAws({
  zipSha,
  versions = { 7: config('old-sha') },
  alias = '7',
  status = 'UPDATE_COMPLETE',
  publish = 'new',
  latestOverrides = {},
  smoke = { statusCode: 400 },
  functionError,
} = {}) {
  const state = { versions: { ...versions }, alias, latest: config('old-sha') };
  const calls = [];
  const aws = (args) => {
    calls.push(args);
    const [service, command] = args;
    if (service === 'cloudformation' && command === 'describe-stacks') {
      return JSON.stringify({
        Status: status,
        Outputs: [{ OutputKey: 'ContactFunctionName', OutputValue: FUNCTION }],
      });
    }
    assert.equal(service, 'lambda');
    switch (command) {
      case 'get-alias':
        return JSON.stringify({ FunctionVersion: state.alias });
      case 'list-versions-by-function':
        return JSON.stringify(['$LATEST', ...Object.keys(state.versions)]);
      case 'update-function-code':
        state.latest = config(zipSha, latestOverrides);
        return JSON.stringify({ CodeSha256: zipSha });
      case 'wait':
        return '';
      case 'publish-version': {
        if (publish === 'new') {
          const next = String(Math.max(0, ...Object.keys(state.versions).map(Number)) + 1);
          state.versions[next] = { ...state.latest };
          return JSON.stringify({ Version: next });
        }
        return JSON.stringify({ Version: publish });
      }
      case 'get-function-configuration': {
        const qualifier = args.includes('--qualifier') ? option(args, '--qualifier') : undefined;
        const found = qualifier ? state.versions[qualifier] : state.latest;
        if (!found) throw new Error('ResourceNotFoundException');
        return JSON.stringify(found);
      }
      case 'invoke':
        writeFileSync(
          args.find((arg) => arg.endsWith('response.json')),
          JSON.stringify(smoke),
        );
        return JSON.stringify({ FunctionError: functionError ?? null });
      case 'update-alias':
        state.alias = option(args, '--function-version');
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
    assert.doesNotThrow(() => assertSmoke({ statusCode: 400 }));
    for (const payload of [{ statusCode: 200 }, { statusCode: 502 }, {}, null]) {
      assert.throws(() => assertSmoke(payload), /Smoke test failed/);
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
    const match = /^commit ([0-9a-f]{40}) verified (\S+)$/.exec(description);
    assert.ok(match, description);
    assert.equal(match[1], COMMIT);
    assert.ok(Date.parse(match[2]) >= publishedAt, 'verified no earlier than publish-version');

    const back = stubAws({ zipSha: sha, versions: { 7: config('x'), 8: config('y') }, alias: '8' });
    rollback({ version: '7', aws: back.aws });
    const rolled = back.calls.find((args) => args[1] === 'update-alias');
    assert.equal(rolled[rolled.indexOf('--description') + 1], 'rollback to 7');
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
    const invoke = stub.calls.find((args) => args[1] === 'invoke');
    assert.equal(invoke[invoke.indexOf('--qualifier') + 1], '8');
    assert.equal(stub.state.alias, '8');
  });

  it('does not trust the publish response', (t) => {
    const { path, sha } = zip(t);
    // publish-version answers $LATEST; the matching version is found by listing.
    const listed = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 8: config(sha), 9: config('other-sha') },
      publish: '$LATEST',
    });
    assert.equal(deploy(listed, path).version, '8');

    // publish-version names a version whose configuration differs; a later match is still found.
    const wrongHint = stubAws({
      zipSha: sha,
      versions: { 7: config('old-sha'), 8: config(sha), 9: config(sha, { MemorySize: 1024 }) },
      publish: '9',
    });
    assert.equal(deploy(wrongHint, path).version, '8');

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
      if (args[1] === 'publish-version') stub.state.latest = config('concurrent-sha');
      return out;
    };
    assert.throws(
      () => deployFunction({ zipPath: path, aws, commit: COMMIT }),
      /\$LATEST does not hold this build/,
    );
    assert.ok(!commands(stub.calls).includes('update-alias'));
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
    const query = stub.calls.find((args) => args[1] === 'get-function-configuration');
    for (const field of ['CodeSha256', ...CONFIG_FIELDS]) {
      assert.ok(query[query.indexOf('--query') + 1].includes(`${field}: ${field}`), field);
    }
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
  });

  it('refuses an unknown or malformed version', () => {
    for (const version of ['', '0', '$LATEST', 'live', '6.1']) {
      const stub = stubAws();
      assert.throws(() => rollback({ version, aws: stub.aws }), /published version number/);
      assert.deepEqual(stub.calls, []);
    }
    const stub = stubAws({ versions: { 7: config('b') } });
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
