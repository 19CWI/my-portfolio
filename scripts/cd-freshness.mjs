// Has a later commit on main superseded this deploy? A superseded direct deploy skips (the newer
// commit's own run deploys it); a chained deploy or an infra re-plan refuses instead. Node
// built-ins only: the deploy jobs don't run `pnpm install`.
//
//   node scripts/cd-freshness.mjs <sha> <frontend|backend>     superseded=<sha>| to GITHUB_OUTPUT
//   node scripts/cd-freshness.mjs --refuse <sha> <component>   exit 1 when superseded
//
// Any git failure exits 1: it never deploys on an unknown answer.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** C1's shared build inputs, minus the CI-only files. */
export const SHARED_PATHS = [
  'packages/shared/',
  'pnpm-lock.yaml',
  'package.json',
  'pnpm-workspace.yaml',
  'turbo.json',
  'tsconfig.base.json',
  '.nvmrc',
];

/**
 * The files that decide how each component deploys. A later commit to one supersedes an older
 * queued or re-run deploy, and (through the workflow's push paths) runs its own deploy with the new
 * controls. Part H adds the backend deploy script.
 */
export const CONTROL_PATHS = {
  frontend: [
    '.github/workflows/cd-frontend.yml',
    'scripts/frontend-deploy.mjs',
    'scripts/csp-coverage.mjs',
    'scripts/build-digest.mjs',
    'scripts/artifact-archive.mjs',
    'scripts/cd-freshness.mjs',
  ],
  backend: ['.github/workflows/cd-backend.yml', 'scripts/cd-freshness.mjs'],
};

/**
 * Git pathspecs per component: its build inputs and its deployment controls. The infra template
 * embeds the routes, CSP hashes and Lambda code from the frontend and backend builds (Decision 6),
 * and cd-infra chains both deploys, so their commits make an infra plan stale too. The toolkit
 * (infra/bootstrap/) isn't part of the stack.
 */
export const COMPONENT_PATHS = {
  frontend: ['frontend/', ...SHARED_PATHS, ...CONTROL_PATHS.frontend],
  backend: ['backend/', ...SHARED_PATHS, ...CONTROL_PATHS.backend],
  infra: [
    ...new Set([
      'infra/',
      ':(exclude)infra/bootstrap/',
      'frontend/',
      'backend/',
      ...SHARED_PATHS,
      ...CONTROL_PATHS.frontend,
      ...CONTROL_PATHS.backend,
    ]),
  ],
};

/** Thrown when the commit isn't on origin/main (rewritten history, or never merged). */
class NotOnMainError extends Error {}

/**
 * The newest commit on origin/main after `sha` that touches the component's paths, or null.
 * Throws when `sha` isn't an ancestor of origin/main: nothing to deploy, so never an answer.
 */
export function supersededBy({ sha, component, git }) {
  const paths = COMPONENT_PATHS[component];
  if (!paths) throw new Error(`Unknown component ${component}`);
  git(['fetch', '--no-tags', 'origin', 'main']);
  try {
    git(['merge-base', '--is-ancestor', sha, 'origin/main']);
  } catch (error) {
    // Exit 1 means "not an ancestor"; any other status is a git error (an unknown object, say).
    if (error.status === 1) {
      throw new NotOnMainError(`${sha} is not on origin/main; nothing to deploy`);
    }
    throw error;
  }
  const newest = git(['log', '--format=%H', `${sha}..origin/main`, '--', ...paths])
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean);
  return newest ?? null;
}

const runGit = (gitArgs) =>
  execFileSync('git', gitArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const USAGE =
  'Usage: node scripts/cd-freshness.mjs <sha> <frontend|backend>\n' +
  '       node scripts/cd-freshness.mjs --refuse <sha> <frontend|backend|infra>';

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const refuse = args[0] === '--refuse';
  const [sha, component, ...extra] = refuse ? args.slice(1) : args;
  const components = refuse ? ['frontend', 'backend', 'infra'] : ['frontend', 'backend'];
  if (!/^[0-9a-f]{40}$/.test(sha ?? '') || !components.includes(component) || extra.length) {
    console.error(USAGE);
    process.exitCode = 2;
  } else if (!refuse && !process.env.GITHUB_OUTPUT) {
    console.error('GITHUB_OUTPUT is not set, so the answer has nowhere to go.');
    process.exitCode = 1;
  } else {
    let newer;
    try {
      newer = supersededBy({ sha, component, git: runGit });
    } catch (error) {
      console.error(
        error instanceof NotOnMainError
          ? error.message
          : 'git failed, so freshness is unknown: ' + error.message.split('\n')[0],
      );
      process.exitCode = 1;
    }
    if (newer !== undefined) {
      if (refuse) {
        if (newer) {
          console.error(
            `Superseded by \`${newer}\`: re-plan from main (\`gh workflow run cd-infra.yml --ref main\`)`,
          );
          process.exitCode = 1;
        } else console.log(`${sha} is the newest ${component} commit on main.`);
      } else {
        appendFileSync(process.env.GITHUB_OUTPUT, `superseded=${newer ?? ''}\n`);
        if (newer) {
          const message = `Superseded by \`${newer}\`: its own cd-${component} run deploys it; re-run that run if it was cancelled or failed.`;
          console.log(message);
          if (process.env.GITHUB_STEP_SUMMARY) {
            appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
          }
        } else console.log(`${sha} is the newest ${component} commit on main.`);
      }
    }
  }
}
