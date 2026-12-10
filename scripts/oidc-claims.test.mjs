import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { claimProblems, decodePayload, main, PRINTED, SUBJECT_PREFIX } from './oidc-claims.mjs';

const ref = (file) => `19CWI/my-portfolio/.github/workflows/${file}@refs/heads/main`;
const claims = (file, caller = file, overrides = {}) => ({
  sub: `${SUBJECT_PREFIX}:environment:prod:job_workflow_ref:${ref(file)}`,
  job_workflow_ref: ref(file),
  workflow_ref: ref(caller),
  event_name: 'push',
  ref: 'refs/heads/main',
  environment: 'prod',
  repository_owner_id: '70977642',
  ...overrides,
});
const jwt = (payload) =>
  ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.');

describe('claimProblems', () => {
  it('accepts a direct run of its own file and a chained run from cd-infra', () => {
    assert.deepEqual(
      claimProblems(claims('cd-frontend.yml'), { file: 'cd-frontend.yml', mode: 'direct' }),
      [],
    );
    assert.deepEqual(
      claimProblems(claims('cd-backend.yml', 'cd-infra.yml', { event_name: 'workflow_dispatch' }), {
        file: 'cd-backend.yml',
        mode: 'chained',
      }),
      [],
    );
  });

  it('refuses another caller, a direct run posing as chained, and the reverse', () => {
    const other = claimProblems(claims('cd-frontend.yml', 'release.yml'), {
      file: 'cd-frontend.yml',
      mode: 'chained',
    });
    assert.equal(other.length, 1);
    assert.match(
      other[0],
      /^workflow_ref is .*release\.yml.*expected .*cd-infra\.yml@refs\/heads\/main$/,
    );
    assert.equal(
      claimProblems(claims('cd-frontend.yml'), { file: 'cd-frontend.yml', mode: 'chained' }).length,
      1,
    );
    assert.equal(
      claimProblems(claims('cd-frontend.yml', 'cd-infra.yml'), {
        file: 'cd-frontend.yml',
        mode: 'direct',
      }).length,
      1,
    );
  });

  it('refuses a wrong branch, environment, event, file or subject', () => {
    const at = (overrides) =>
      claimProblems(claims('cd-frontend.yml', 'cd-frontend.yml', overrides), {
        file: 'cd-frontend.yml',
        mode: 'direct',
      });
    assert.match(at({ ref: 'refs/heads/x' }).join(), /^ref is/);
    assert.match(at({ environment: 'prod-plan' }).join(), /^environment is/);
    assert.match(at({ event_name: 'pull_request' }).join(), /^event_name is/);
    assert.match(at({ sub: claims('cd-frontend.yml').sub + 'x' }).join(), /^sub is/);
    assert.equal(
      claimProblems(claims('cd-frontend.yml'), { file: 'cd-backend.yml', mode: 'direct' }).length,
      3,
    );
  });

  it('the subject prefix matches the toolkit trust the policy tests resolve', () => {
    const policyTest = readFileSync(
      new URL('../infra/bootstrap/policy.test.mjs', import.meta.url),
      'utf8',
    );
    assert.ok(policyTest.includes(`GitHubSubjectPrefix: '${SUBJECT_PREFIX}'`));
  });
});

/** A fetch stub serving the token endpoint, recording each request. */
const fetchWith =
  (payload, seen = []) =>
  async (url, init) => {
    seen.push({ url: String(url), init });
    return { ok: true, json: async () => ({ value: jwt(payload) }) };
  };

describe('oidc-claims CLI', () => {
  const env = {
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.example/request?api-version=2.0',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'bearer-value',
  };

  it('requests the AWS audience and prints only the listed claims, never the token', async () => {
    const seen = [];
    const lines = [];
    const code = await main(['cd-backend.yml', 'chained'], {
      env,
      fetch: fetchWith(claims('cd-backend.yml', 'cd-infra.yml'), seen),
      log: (line) => lines.push(line),
    });
    assert.equal(code, 0);
    assert.equal(new URL(seen[0].url).searchParams.get('audience'), 'sts.amazonaws.com');
    assert.equal(new URL(seen[0].url).searchParams.get('api-version'), '2.0');
    assert.equal(seen[0].init.headers.authorization, 'Bearer bearer-value');
    assert.deepEqual(
      lines.map((line) => line.split(':')[0]),
      PRINTED,
    );
    assert.ok(!lines.join('\n').includes('bearer-value'));
    assert.ok(!lines.join('\n').includes('repository_owner_id'));
    assert.ok(!lines.join('\n').includes('.sig'));
  });

  it('exits 1 with an error annotation on a mismatch', async () => {
    const lines = [];
    const code = await main(['cd-frontend.yml', 'chained'], {
      env,
      fetch: fetchWith(claims('cd-frontend.yml')),
      log: (line) => lines.push(line),
    });
    assert.equal(code, 1);
    assert.match(lines.at(-1), /^::error::workflow_ref is/);
  });

  it('refuses a missing id-token permission, bad usage and a non-JWT', async () => {
    await assert.rejects(() => main(['cd-frontend.yml', 'direct'], { env: {} }), /id-token: write/);
    await assert.rejects(() => main(['cd-frontend.yml'], { env }), /Usage/);
    await assert.rejects(() => main(['../x.yml', 'direct'], { env }), /Usage/);
    assert.throws(() => decodePayload('abc'), /not a JWT/);
  });
});
