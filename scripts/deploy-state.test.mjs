import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { treeDigest } from './build-digest.mjs';
import { CONTACT_FUNCTION_ID, cliOptions, main, pendingDeploys } from './deploy-state.mjs';

const sha = (c) => c.repeat(40);
// main's history, oldest first. Each commit lists the paths it touched.
const HISTORY = [
  { sha: sha('1'), paths: ['frontend/src/a.ts', 'backend/src/b.ts'] },
  { sha: sha('2'), paths: ['docs/notes.md'] },
  { sha: sha('3'), paths: ['infra/lib/x.ts'] },
  { sha: sha('4'), paths: ['frontend/src/c.ts'] },
  { sha: sha('5'), paths: ['backend/src/d.ts'] },
];
const DIGEST = 'd'.repeat(64);
const OTHER_DIGEST = 'e'.repeat(64);
const VERIFIED = '2026-12-10T17:34:11.308Z';
const HASH = "'sha256-abc='";
const ORIGIN = 'https://static.cloudflareinsights.com';

/** A git stub over HISTORY (a linear main). `merge-base --is-ancestor` exits 1 for "no". */
function stubGit({ history = HISTORY } = {}) {
  const index = (ref) =>
    ref === 'origin/main' ? history.length - 1 : history.findIndex((c) => c.sha === ref);
  return (args) => {
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      const [a, b] = [index(args[2]), index(args[3])];
      if (a < 0 || b < 0) throw Object.assign(new Error('unknown commit'), { status: 128 });
      if (a <= b) return '';
      throw Object.assign(new Error('not an ancestor'), { status: 1 });
    }
    if (args[0] === 'log') {
      const [from, to] = args[2].split('..').map(index);
      const specs = args.slice(args.indexOf('--') + 1);
      const matches = (path) =>
        specs.some((spec) => !spec.startsWith(':') && path.startsWith(spec));
      return history
        .slice(from + 1, to + 1)
        .filter((commit) => commit.paths.some(matches))
        .map((commit) => commit.sha + '\n')
        .join('');
    }
    throw new Error('unexpected git ' + args.join(' '));
  };
}

const goodRecord = (overrides = {}) => ({
  commit: sha('3'),
  digest: DIGEST,
  inlineScriptHashes: [HASH],
  scriptOrigins: [ORIGIN],
  routes: ['/about'],
  ...overrides,
});

const FORBIDDEN_LAMBDA = [
  'get-function-configuration',
  'get-function',
  'list-versions-by-function',
];

/**
 * An aws stub for the plan role. It throws on every call that would read the function
 * configuration: no test may pass by reading it.
 */
function stubAws({
  record = goodRecord(),
  routes = ['/about', '/experience'],
  alias = `commit ${sha('3')} verified ${VERIFIED} previous 1`,
  functionUpdated = '2026-12-10T10:00:00.000Z',
  failOn,
} = {}) {
  const calls = [];
  const aws = (args) => {
    calls.push(args);
    if (args[0] === 'lambda' && FORBIDDEN_LAMBDA.includes(args[1])) {
      throw new Error('read the function configuration: ' + args[1]);
    }
    if (failOn?.(args)) throw new Error('AccessDenied: secret response body');
    if (args[1] === 'describe-stacks') {
      return JSON.stringify([
        { OutputKey: 'SiteBucketName', OutputValue: 'b' },
        { OutputKey: 'ContactFunctionName', OutputValue: 'PortfolioStack-ContactFunction-x' },
      ]);
    }
    if (args[0] === 's3' && args[1] === 'cp') {
      if (record === null) throw new Error('NoSuchKey');
      return typeof record === 'string' ? record : JSON.stringify(record);
    }
    if (args[1] === 'get-function') {
      writeFileSync(
        args.at(-1),
        `var ROUTES = ${JSON.stringify(Object.fromEntries(routes.map((r) => [r, 1])))};\n`,
      );
      return '{}';
    }
    if (args[1] === 'get-alias') return alias + '\n';
    if (args[1] === 'describe-stack-resource') return functionUpdated + '\n';
    throw new Error('unexpected aws ' + args.join(' '));
  };
  return { aws, calls };
}

const cspFetch = (csp = `default-src 'self'; script-src 'self' ${HASH} ${ORIGIN}`) => {
  const requests = [];
  const fetch = async (url, options) => {
    requests.push({ url, options });
    return { status: 200, headers: new Headers({ 'content-security-policy': csp }) };
  };
  return { fetch, requests };
};

async function state({
  aws = stubAws().aws,
  git = stubGit(),
  fetch = cspFetch().fetch,
  ref = sha('3'),
  digest = DIGEST,
} = {}) {
  return pendingDeploys({ aws, git, fetch, ref, expectedFrontendDigest: digest });
}

/** Runs the state and asserts one component is pending for a reason matching `reason`. */
async function pendingIn(component, options, reason) {
  const result = await state(options);
  assert.equal(result[component], true);
  assert.ok(
    result.reasons[component].some((r) => reason.test(r)),
    result.reasons[component].join('; '),
  );
  return result;
}

const dist = (t, files) => {
  const root = mkdtempSync(join(tmpdir(), 'deploy-state-dist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return treeDigest(root);
};

const page = (attributes = '', canonical = 'https://iwamototech.ca/about') =>
  `<html><head><link rel="canonical" href="${canonical}"><script ${attributes}src="${ORIGIN}/beacon.min.js"></script></head></html>`;

const brokenGit = () => {
  throw Object.assign(new Error('fatal'), { status: 128 });
};

describe('pendingDeploys', () => {
  it('reports nothing pending when both match the run', async () => {
    const result = await state();
    assert.deepEqual(result, {
      frontend: false,
      backend: false,
      reasons: { frontend: [], backend: [] },
    });
  });

  it('probes the public /about headers and reads the rewrite function and alias, read-only', async () => {
    const { aws, calls } = stubAws();
    const { fetch, requests } = cspFetch();
    await state({ aws, fetch });
    assert.deepEqual(requests, [
      { url: 'https://iwamototech.ca/about', options: { method: 'HEAD', redirect: 'manual' } },
    ]);
    assert.deepEqual(
      calls.map((args) => args.slice(0, 2).join(' ')),
      [
        'cloudformation describe-stacks',
        's3 cp',
        'cloudfront get-function',
        'lambda get-alias',
        'cloudformation describe-stack-resource',
      ],
    );
    const resource = calls.find((args) => args[1] === 'describe-stack-resource');
    assert.equal(resource[resource.indexOf('--logical-resource-id') + 1], CONTACT_FUNCTION_ID);
    const cp = calls.find((args) => args[0] === 's3');
    assert.deepEqual(cp.slice(2), ['s3://b/_release/frontend.json', '-']);
  });

  describe('frontend', () => {
    it('is pending without a record', () =>
      pendingIn(
        'frontend',
        { aws: stubAws({ record: null }).aws },
        /could not determine the frontend release record/,
      ));

    it('is pending while a deploy is under way or was interrupted (F-04)', () =>
      pendingIn(
        'frontend',
        { aws: stubAws({ record: { commit: sha('3'), digest: DIGEST, pending: true } }).aws },
        /did not finish/,
      ));

    it('is pending for an unparsable or malformed record', async () => {
      await pendingIn(
        'frontend',
        { aws: stubAws({ record: '{not json' }).aws },
        /could not determine/,
      );
      await pendingIn(
        'frontend',
        { aws: stubAws({ record: goodRecord({ routes: 'x' }) }).aws },
        /malformed/,
      );
      await pendingIn(
        'frontend',
        { aws: stubAws({ record: goodRecord({ commit: 'abc' }) }).aws },
        /malformed/,
      );
    });

    it('is pending when the live CSP misses a recorded hash or origin', async () => {
      await pendingIn(
        'frontend',
        { fetch: cspFetch(`script-src 'self' ${ORIGIN}`).fetch },
        /CSP doesn't cover/,
      );
      await pendingIn(
        'frontend',
        { fetch: cspFetch(`script-src 'self' ${HASH}`).fetch },
        /CSP doesn't cover/,
      );
    });

    it('is pending when the live viewer function lacks a recorded route', () =>
      pendingIn('frontend', { aws: stubAws({ routes: ['/experience'] }).aws }, /doesn't route/));

    it('is pending when the live build differs from the run (same commit)', () =>
      pendingIn('frontend', { digest: OTHER_DIGEST }, /differs from this run's build/));

    it('is pending when the recorded commit is not on main', async () => {
      const history = HISTORY.slice(0, 3);
      const offMain = { sha: sha('9'), paths: [] };
      const git = (args) => {
        if (args.includes(sha('9')) && args.includes('origin/main')) {
          throw Object.assign(new Error('no'), { status: 1 });
        }
        return stubGit({ history: [...history, offMain] })(args);
      };
      await pendingIn(
        'frontend',
        { git, ref: sha('9'), aws: stubAws({ record: goodRecord({ commit: sha('9') }) }).aws },
        /not on main/,
      );
    });

    it('accepts a newer recorded commit with a compatible edge, whatever its digest', async () => {
      const result = await state({
        ref: sha('2'),
        digest: OTHER_DIGEST,
        aws: stubAws({ record: goodRecord({ commit: sha('4') }) }).aws,
      });
      assert.equal(result.frontend, false);
    });

    it('is pending on an unknown answer, and never prints the AWS response', async () => {
      const result = await pendingIn(
        'frontend',
        { aws: stubAws({ failOn: (args) => args[1] === 'get-function' }).aws },
        /could not determine the live viewer function/,
      );
      assert.doesNotMatch(JSON.stringify(result), /secret response body/);
    });
  });

  describe('frontend builds (digests of real trees)', () => {
    it('two builds of one commit with different inputs', async (t) => {
      const live = dist(t, { 'about/index.html': page(`data-cf-beacon='{"token":"a"}' `) });
      const run = dist(t, { 'about/index.html': page(`data-cf-beacon='{"token":"b"}' `) });
      assert.notEqual(live, run);
      const pending = await state({
        digest: run,
        aws: stubAws({ record: goodRecord({ digest: live }) }).aws,
      });
      assert.equal(pending.frontend, true);
      const current = await state({
        digest: run,
        aws: stubAws({ record: goodRecord({ digest: run }) }).aws,
      });
      assert.equal(current.frontend, false);
    });

    it('a build variable changed after a docs-only commit', async (t) => {
      const live = dist(t, { 'about/index.html': page('', 'https://old.example/about') });
      const run = dist(t, { 'about/index.html': page('', 'https://iwamototech.ca/about') });
      // Recorded at 1; only docs/ (2) lies between it and the run at 2. Same CSP and routes.
      const result = await state({
        ref: sha('2'),
        digest: run,
        aws: stubAws({
          record: goodRecord({ commit: sha('1'), digest: live }),
          alias: `commit ${sha('1')} verified ${VERIFIED}`,
        }).aws,
      });
      assert.equal(result.frontend, true);
      assert.deepEqual(result.reasons.frontend, [
        "the live frontend build differs from this run's build",
      ]);
    });

    it('a newer frontend commit with an identical build', async (t) => {
      const build = dist(t, { 'about/index.html': page() });
      // Recorded at 3; the frontend commit 4 (say, a comment-only change) lies between it and 4.
      const result = await state({
        ref: sha('4'),
        digest: build,
        aws: stubAws({ record: goodRecord({ commit: sha('3'), digest: build }) }).aws,
      });
      assert.equal(result.frontend, false);
    });
  });

  describe('backend', () => {
    it('is pending after a rollback or with no verified forward deploy', async () => {
      for (const alias of [
        'rollback to 1 from 3',
        '',
        'commit abc verified x',
        `commit ${sha('3')} verified not-a-time`,
      ]) {
        await pendingIn('backend', { aws: stubAws({ alias }).aws }, /no verified forward deploy/);
      }
    });

    it('is pending when backend sources changed since the recorded commit', () =>
      pendingIn('backend', { ref: sha('5') }, /backend sources changed/));

    it('is not pending for infra-only commits since the recorded commit, with no later update', async () => {
      const result = await state({
        ref: sha('3'),
        aws: stubAws({ alias: `commit ${sha('2')} verified ${VERIFIED}`, record: goodRecord() })
          .aws,
      });
      assert.equal(result.backend, false);
    });

    it('is pending when CloudFormation updated the function after the live version', () =>
      pendingIn(
        'backend',
        { aws: stubAws({ functionUpdated: '2026-12-10T18:00:00.000Z' }).aws },
        /changed after the live version/,
      ));

    it('is pending when the recorded commit is not on main', async () => {
      const git = (args) => {
        if (args[2] === sha('7') || args[3] === sha('7')) {
          throw Object.assign(new Error('no'), { status: 1 });
        }
        return stubGit()(args);
      };
      await pendingIn(
        'backend',
        { git, aws: stubAws({ alias: `commit ${sha('7')} verified ${VERIFIED}` }).aws },
        /not on main/,
      );
    });

    it('is pending on an unknown answer', async () => {
      await pendingIn(
        'backend',
        { aws: stubAws({ failOn: (args) => args[1] === 'describe-stack-resource' }).aws },
        /could not determine the contact function update time/,
      );
      await pendingIn(
        'backend',
        { aws: stubAws({ failOn: (args) => args[1] === 'get-alias' }).aws },
        /could not determine the live alias/,
      );
      await pendingIn(
        'backend',
        { git: brokenGit },
        /could not determine the backend commit history/,
      );
    });
  });

  it('marks both pending when the stack outputs cannot be read', async () => {
    const result = await state({
      aws: stubAws({ failOn: (args) => args[1] === 'describe-stacks' }).aws,
    });
    assert.equal(result.frontend, true);
    assert.equal(result.backend, true);
  });

  it('never reads the function configuration', async () => {
    // Every stub above throws on these calls; a fresh run proves none is made.
    const { aws, calls } = stubAws();
    await state({ aws });
    assert.ok(!calls.some((args) => args[0] === 'lambda' && FORBIDDEN_LAMBDA.includes(args[1])));
  });

  it('rejects a short ref or digest', async () => {
    await assert.rejects(() => state({ ref: 'abc' }), /full lowercase commit SHA/);
    await assert.rejects(() => state({ digest: 'abc' }), /SHA-256 hex digest/);
  });
});

describe('deploy-state CLI', () => {
  it('parses <ref> <digest> [--require-none]', () => {
    assert.deepEqual(cliOptions([sha('3'), DIGEST]), {
      ref: sha('3'),
      expectedFrontendDigest: DIGEST,
      requireNone: false,
    });
    assert.equal(cliOptions([sha('3'), DIGEST, '--require-none']).requireNone, true);
    assert.equal(cliOptions([sha('3')]), undefined);
    assert.equal(cliOptions([sha('3'), DIGEST, 'extra']), undefined);
  });

  it('writes both outputs and the reasons, and exits 1 under --require-none when pending', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'deploy-state-cli-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = { GITHUB_OUTPUT: join(root, 'out'), GITHUB_STEP_SUMMARY: join(root, 'summary') };
    const run = (argv, aws) =>
      main(argv, { aws, git: stubGit(), fetch: cspFetch().fetch, env, log: () => {} });

    assert.equal(await run([sha('3'), DIGEST, '--require-none'], stubAws().aws), 0);
    const pending = stubAws({ alias: 'rollback to 1 from 3' }).aws;
    assert.equal(await run([sha('3'), DIGEST], pending), 0);
    assert.equal(await run([sha('3'), DIGEST, '--require-none'], pending), 1);
    assert.equal(
      readFileSync(env.GITHUB_OUTPUT, 'utf8'),
      'backend-pending=false\nfrontend-pending=false\n'.repeat(1) +
        'backend-pending=true\nfrontend-pending=false\n'.repeat(2),
    );
    assert.match(
      readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'),
      /backend: pending\n- the live alias records no verified forward deploy/,
    );
  });
});
