// Which components the live site still has to receive, derived from non-sensitive records and live,
// public facts (I1b). cd-infra's plan job runs it before chaining the frontend and backend deploys,
// and its final job runs it with --require-none. Node built-ins only.
//
//   node scripts/deploy-state.mjs <ref> <expected-frontend-digest> [--require-none]
//
// <ref> is the run's own commit (GITHUB_SHA); <expected-frontend-digest> is treeDigest of the
// frontend build that run packaged. "main" is the remote's real main: actions/checkout force-moves
// origin/main to the run's own commit, so each call first refreshes it (`git fetch origin main`),
// and if that fails both components are pending. It never reads the contact function's
// configuration (its environment holds the addresses) and never prints an AWS response body.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMPONENT_PATHS } from './cd-freshness.mjs';
import { enforcingCspFromHeaders, requirementProblems } from './csp-coverage.mjs';
import { deployedRoutes, PROBE_PATH } from './frontend-deploy.mjs';

export const SITE_ORIGIN = 'https://iwamototech.ca';
/** Pinned by infra/test/portfolio-stack.test.ts. */
export const CONTACT_FUNCTION_ID = 'ContactFunction1CFEEAD3';
const MAIN = 'origin/main';
const SHA = /^[0-9a-f]{40}$/;
const FORWARD = /^commit ([0-9a-f]{40}) verified (\S+)(?: previous [1-9][0-9]*)?$/;

const DIGEST = /^[0-9a-f]{64}$/;
const HASH_SOURCE = /^'sha256-[A-Za-z0-9+/]+={0,2}'$/;
const ORIGIN_SOURCE = /^https:\/\/[a-z0-9.-]+(?::\d+)?$/;
const ROUTE = /^\/[^\s?#]*$/;
const isString = (value, pattern) => typeof value === 'string' && pattern.test(value);
const listOf = (value, pattern) =>
  Array.isArray(value) && value.every((item) => isString(item, pattern));
const hasExactly = (record, keys) =>
  Object.keys(record).toSorted().join() === keys.toSorted().join();

/**
 * The record's shape at the read boundary: 'pending' (frontend-deploy's marker, exactly
 * `{ commit, digest, pending: true }`), 'complete' (exactly the five fields of the final record, no
 * `pending`), or 'malformed'. Anything else, including a `pending` other than `true`, is malformed.
 */
export function recordShape(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return 'malformed';
  if (!isString(record.commit, SHA) || !isString(record.digest, DIGEST)) return 'malformed';
  if ('pending' in record) {
    return record.pending === true && hasExactly(record, ['commit', 'digest', 'pending'])
      ? 'pending'
      : 'malformed';
  }
  return hasExactly(record, [
    'commit',
    'digest',
    'inlineScriptHashes',
    'routes',
    'scriptOrigins',
  ]) &&
    listOf(record.inlineScriptHashes, HASH_SOURCE) &&
    listOf(record.scriptOrigins, ORIGIN_SOURCE) &&
    listOf(record.routes, ROUTE)
    ? 'complete'
    : 'malformed';
}

/**
 * How `a` relates to `b` in history: 'same', 'ancestor' (a is older), 'descendant', or
 * 'unrelated'. `git merge-base --is-ancestor` exits 1 for "no"; anything else is an error.
 */
function relation(git, a, b) {
  if (a === b) return 'same';
  const isAncestor = (x, y) => {
    try {
      git(['merge-base', '--is-ancestor', x, y]);
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
  };
  if (isAncestor(a, b)) return 'ancestor';
  if (isAncestor(b, a)) return 'descendant';
  return 'unrelated';
}

const onMain = (git, sha) => ['same', 'ancestor'].includes(relation(git, sha, MAIN));

/**
 * Raw response headers, in the `curl -sI` form the publisher's gate reads. Fetch joins repeated
 * headers with ", ", and a CSP header's value is itself a comma-separated list of policies, so
 * each policy goes on its own line: more than one then reads as ambiguous, as it would from curl.
 */
async function liveHeaders(fetch, site) {
  const response = await fetch(site + PROBE_PATH, { method: 'HEAD', redirect: 'manual' });
  const lines = [`HTTP/1.1 ${response.status}`];
  response.headers.forEach((value, name) => {
    const policies = /^content-security-policy(?:-report-only)?$/i.test(name)
      ? value.split(',').map((policy) => policy.trim())
      : [value];
    for (const policy of policies) lines.push(`${name}: ${policy}`);
  });
  return lines.join('\n') + '\n';
}

/** Runs `check`, turning any failure into a pending reason: an unknown answer is never a pass. */
async function known(reasons, what, check) {
  try {
    return await check();
  } catch {
    reasons.push(`could not determine ${what}`);
    return undefined;
  }
}

async function frontendReasons({
  aws,
  git,
  fetch,
  ref,
  expectedFrontendDigest,
  bucket,
  stack,
  site,
}) {
  const reasons = [];
  const record = await known(reasons, 'the frontend release record', () => {
    const text = aws(['s3', 'cp', `s3://${bucket}/_release/frontend.json`, '-']);
    return JSON.parse(text);
  });
  if (!record) {
    if (reasons.length === 0) reasons.push('no frontend release record');
    return reasons;
  }
  const shape = recordShape(record);
  if (shape === 'pending') return ['a frontend deploy started and did not finish'];
  if (shape !== 'complete') return ['the frontend release record is malformed'];

  // Rule 2: the live edge must still serve what the recorded build needs, by the publisher's own
  // rules: a 2xx with exactly one enforcing policy (a Report-Only policy alone blocks nothing),
  // which covers the recorded scripts and their beacon connection, with no unsafe keyword.
  await known(reasons, 'the live CSP', async () => {
    const csp = enforcingCspFromHeaders(await liveHeaders(fetch, site));
    if (requirementProblems(record, csp).length) {
      reasons.push(`the live CSP doesn't cover the recorded build`);
    }
  });
  await known(reasons, 'the live viewer function', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'deploy-state-'));
    try {
      const file = join(scratch, 'spa-rewrite.js');
      aws([
        'cloudfront',
        'get-function',
        '--name',
        `${stack}-spa-rewrite`,
        '--stage',
        'LIVE',
        file,
      ]);
      const live = new Set(deployedRoutes(readFileSync(file, 'utf8')));
      if (record.routes.some((route) => !live.has(route))) {
        reasons.push(`the live viewer function doesn't route every recorded page`);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  await known(reasons, 'the frontend commit history', () => {
    // Rule 4.
    if (!onMain(git, record.commit)) reasons.push('the recorded frontend commit is not on main');
    // Rule 3: for this run's commit or an older one, the live build must be this run's build.
    // A newer recorded commit is checked by the edge only: its build was right for its commit.
    const position = relation(git, record.commit, ref);
    if (position === 'unrelated')
      reasons.push('the recorded frontend commit is unrelated to the run');
    else if (position !== 'descendant' && record.digest !== expectedFrontendDigest) {
      reasons.push("the live frontend build differs from this run's build");
    }
  });
  return reasons;
}

async function backendReasons({ aws, git, ref, stack, functionName }) {
  const reasons = [];
  const description = await known(reasons, 'the live alias', () =>
    aws([
      'lambda',
      'get-alias',
      '--function-name',
      functionName,
      '--name',
      'live',
      '--query',
      'Description',
      '--output',
      'text',
    ]).trim(),
  );
  if (description === undefined) return reasons;
  const match = FORWARD.exec(description);
  // Rule 1: a rollback, or anything but a verified forward deploy.
  if (!match) return ['the live alias records no verified forward deploy'];
  const [, commit, verifiedAt] = match;
  const verified = Date.parse(verifiedAt);
  if (Number.isNaN(verified)) return ['the live alias records no verified forward deploy'];

  await known(reasons, 'the backend commit history', () => {
    // Rule 4.
    if (!onMain(git, commit)) reasons.push('the recorded backend commit is not on main');
    // Rule 2: backend sources changed between the recorded commit and this run's, on main's
    // first-parent line as cd-freshness reads it (CD-02). Each merge is diffed against its first
    // parent, so a merge that brings an older topic tree into backend/ counts; default history
    // simplification could follow the topic parent and drop it (DS-02).
    const position = relation(git, commit, ref);
    if (position === 'unrelated')
      reasons.push('the recorded backend commit is unrelated to the run');
    if (position === 'ancestor') {
      const changed = git([
        'log',
        '--first-parent',
        '--format=%H',
        `${commit}..${ref}`,
        '--',
        ...COMPONENT_PATHS.backend,
      ]).trim();
      if (changed) reasons.push('backend sources changed since the live version was deployed');
    }
  });
  // Rule 3: the function changed through CloudFormation after the live version was published.
  await known(reasons, 'the contact function update time', () => {
    const updated = Date.parse(
      aws([
        'cloudformation',
        'describe-stack-resource',
        '--stack-name',
        stack,
        '--logical-resource-id',
        CONTACT_FUNCTION_ID,
        '--query',
        'StackResourceDetail.LastUpdatedTimestamp',
        '--output',
        'text',
      ]).trim(),
    );
    if (Number.isNaN(updated)) throw new Error('no timestamp');
    if (updated > verified) {
      reasons.push('the contact function changed after the live version was published');
    }
  });
  return reasons;
}

/**
 * Whether the frontend and the backend are pending for the run at `ref`. It refreshes origin/main
 * from the remote first (once), and an unknown answer there makes both pending. Each reason is a fixed
 * sentence, never an AWS response.
 */
export async function pendingDeploys({
  aws,
  git,
  fetch,
  ref,
  expectedFrontendDigest,
  stack = 'PortfolioStack',
  site = SITE_ORIGIN,
}) {
  if (!SHA.test(ref ?? '')) throw new Error('The ref must be a full lowercase commit SHA.');
  if (!/^[0-9a-f]{64}$/.test(expectedFrontendDigest ?? '')) {
    throw new Error('The expected frontend digest must be a SHA-256 hex digest.');
  }
  const outputs = {};
  const setup = [];
  await known(setup, 'the stack outputs', () => {
    const list = JSON.parse(
      aws([
        'cloudformation',
        'describe-stacks',
        '--stack-name',
        stack,
        '--query',
        'Stacks[0].Outputs',
        '--output',
        'json',
      ]),
    );
    for (const key of ['SiteBucketName', 'ContactFunctionName']) {
      const value = list?.find((item) => item.OutputKey === key)?.OutputValue;
      if (!value) throw new Error('missing output');
      outputs[key] = value;
    }
  });
  // checkout leaves origin/main at this run's commit, not at main; a stale answer is never a pass.
  await known(setup, 'the main branch', () => git(['fetch', '--no-tags', 'origin', 'main']));
  if (setup.length) {
    return { frontend: true, backend: true, reasons: { frontend: setup, backend: setup } };
  }
  const frontend = await frontendReasons({
    aws,
    git,
    fetch,
    ref,
    expectedFrontendDigest,
    bucket: outputs.SiteBucketName,
    stack,
    site,
  });
  const backend = await backendReasons({
    aws,
    git,
    ref,
    stack,
    functionName: outputs.ContactFunctionName,
  });
  return {
    frontend: frontend.length > 0,
    backend: backend.length > 0,
    reasons: { frontend, backend },
  };
}

/** Parses `<ref> <expected-frontend-digest> [--require-none]`, or undefined. */
export function cliOptions(argv) {
  const requireNone = argv.includes('--require-none');
  const rest = argv.filter((arg) => arg !== '--require-none');
  if (rest.length !== 2) return undefined;
  return { ref: rest[0], expectedFrontendDigest: rest[1], requireNone };
}

export async function main(argv, { aws, git, fetch, env = process.env, log = console.log }) {
  const options = cliOptions(argv);
  if (!options) {
    throw new Error(
      'Usage: node scripts/deploy-state.mjs <ref> <expected-frontend-digest> [--require-none]',
    );
  }
  const state = await pendingDeploys({ aws, git, fetch, ...options });
  const lines = ['frontend', 'backend'].flatMap((component) => [
    `${component}: ${state[component] ? 'pending' : 'current'}`,
    ...state.reasons[component].map((reason) => `- ${reason}`),
  ]);
  for (const line of lines) log(line);
  if (env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      `backend-pending=${state.backend}\nfrontend-pending=${state.frontend}\n`,
    );
  }
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  const pending = ['frontend', 'backend'].filter((component) => state[component]);
  if (!options.requireNone || pending.length === 0) return 0;
  log(
    `Pending: ${pending.join(', ')}. Dispatch \`gh workflow run cd-infra.yml --ref main\`; it deploys pending components even with an empty change set.`,
  );
  return 1;
}

const run = (command) => (args) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2), { aws: run('aws'), git: run('git'), fetch: globalThis.fetch })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
