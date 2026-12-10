// Which components the live site still has to receive, derived from non-sensitive records and live,
// public facts (I1b). cd-infra's plan job runs it before chaining the frontend and backend deploys,
// and its final job runs it with --require-none. Node built-ins only.
//
//   node scripts/deploy-state.mjs <ref> <expected-frontend-digest> [--require-none]
//
// <ref> is the run's own commit (GITHUB_SHA); <expected-frontend-digest> is treeDigest of the
// frontend build that run packaged. It never reads the contact function's configuration (its
// environment holds the addresses) and never prints an AWS response body.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMPONENT_PATHS } from './cd-freshness.mjs';
import { cspFromHeaders } from './csp-coverage.mjs';
import { deployedRoutes, PROBE_PATH } from './frontend-deploy.mjs';

export const SITE_ORIGIN = 'https://iwamototech.ca';
/** Pinned by infra/test/portfolio-stack.test.ts. */
export const CONTACT_FUNCTION_ID = 'ContactFunction1CFEEAD3';
const MAIN = 'origin/main';
const SHA = /^[0-9a-f]{40}$/;
const FORWARD = /^commit ([0-9a-f]{40}) verified (\S+)(?: previous [1-9][0-9]*)?$/;

/** The source tokens of one CSP directive. */
function directive(csp, name) {
  for (const part of csp.split(';')) {
    const [key, ...tokens] = part.trim().split(/\s+/);
    if (key?.toLowerCase() === name) return tokens;
  }
  return [];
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

/** Raw response headers, in the `curl -sI` form cspFromHeaders reads. */
async function liveHeaders(fetch, site) {
  const response = await fetch(site + PROBE_PATH, { method: 'HEAD', redirect: 'manual' });
  const lines = [`HTTP/1.1 ${response.status}`];
  response.headers.forEach((value, name) => lines.push(`${name}: ${value}`));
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
  if (record.pending === true) return ['a frontend deploy started and did not finish'];
  const fields = ['inlineScriptHashes', 'scriptOrigins', 'routes'];
  if (
    !SHA.test(record.commit ?? '') ||
    !/^[0-9a-f]{64}$/.test(record.digest ?? '') ||
    fields.some((field) => !Array.isArray(record[field]))
  ) {
    return ['the frontend release record is malformed'];
  }

  // Rule 2: the live edge must still serve what the recorded build needs.
  await known(reasons, 'the live CSP', async () => {
    const scriptSrc = directive(cspFromHeaders(await liveHeaders(fetch, site)), 'script-src');
    const missing = [...record.inlineScriptHashes, ...record.scriptOrigins].filter(
      (source) => !scriptSrc.includes(source),
    );
    if (missing.length) reasons.push(`the live CSP doesn't cover the recorded build`);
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
    // Rule 2: backend sources changed between the recorded commit and this run's.
    const position = relation(git, commit, ref);
    if (position === 'unrelated')
      reasons.push('the recorded backend commit is unrelated to the run');
    if (position === 'ancestor') {
      const changed = git([
        'log',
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
 * Whether the frontend and the backend are pending for the run at `ref`. Each reason is a fixed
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
  return options.requireNone && (state.frontend || state.backend) ? 1 : 0;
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
