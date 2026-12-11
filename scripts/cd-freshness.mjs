// Has a later commit on main superseded this deploy? A superseded direct deploy skips (the newer
// commit's own run deploys it); a chained deploy, an infra re-plan or a Terraform apply refuses instead. Node
// built-ins only: the deploy jobs don't run `pnpm install`.
//
//   node scripts/cd-freshness.mjs <sha> <frontend|backend>     superseded=<sha>| to GITHUB_OUTPUT
//   node scripts/cd-freshness.mjs --refuse <sha> <component>   exit 1 when superseded
//
// A direct skip must prove the successor run exists. Freshness reads per-commit history, but a
// push triggers on its net diff: a push that changes a frontend file and then restores it
// supersedes older runs yet starts no run of its own. So before skipping, the direct form asks
// `gh api` (GH_TOKEN, GITHUB_REPOSITORY) for a cd-<component> run, of any status, on the
// superseding commit or a later one on main. With none, it exits 1 and says to dispatch one.
//
// Push runs live on main's first-parent line, so detection and successors both follow it: a merge
// commit supersedes (path-limited against its first parent), never the topic commits it brings
// in, and an earlier main-side commit's run is no successor. The current run (GITHUB_RUN_ID) never
// counts as its own successor.
//
// Any git or gh failure exits 1: it never deploys or skips on an unknown answer.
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
 * controls.
 */
export const CONTROL_PATHS = {
  frontend: [
    '.github/workflows/cd-frontend.yml',
    'scripts/frontend-deploy.mjs',
    'scripts/csp-coverage.mjs',
    'scripts/build-digest.mjs',
    'scripts/artifact-archive.mjs',
    'scripts/cd-freshness.mjs',
    'scripts/oidc-claims.mjs',
  ],
  backend: [
    '.github/workflows/cd-backend.yml',
    'scripts/backend-deploy.mjs',
    // The deploy job unpacks the build with one and zips it with the other's zipDirectory.
    'scripts/artifact-archive.mjs',
    'scripts/release-assembly.mjs',
    'scripts/cd-freshness.mjs',
    'scripts/oidc-claims.mjs',
  ],
  // ICD-01: cd-infra's own controls. A fix to one supersedes an older plan, so an approval never
  // executes or chains under the control it replaced.
  infra: [
    '.github/workflows/cd-infra.yml',
    '.github/workflows/release-build.yml',
    'scripts/prepare-release.mjs',
    'scripts/verify-release-assets.mjs',
    'scripts/fetch-cdk-cli.mjs',
    'scripts/deploy-state.mjs',
    'scripts/release-assembly.mjs',
    'scripts/artifact-archive.mjs',
    'scripts/build-digest.mjs',
    'scripts/cd-freshness.mjs',
  ],
  // K5: the Terraform workflow's controls, with the Node pin both summaries run on (TFCD-03).
  // Independent of the CDK stack and its builds.
  terraform: [
    '.github/workflows/terraform.yml',
    'scripts/terraform-plan.mjs',
    'scripts/cd-freshness.mjs',
    '.nvmrc',
  ],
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
      ...CONTROL_PATHS.infra,
    ]),
  ],
  terraform: ['terraform/', ...CONTROL_PATHS.terraform],
};

/**
 * A chained deploy (`--refuse frontend|backend`, only cd-infra calls that) also answers to
 * cd-infra's controls (ICD-01): the decision to chain was made under them, so a later fix to one
 * refuses the deploy even when the plan found no stack change, and on a job-only re-run too.
 */
export const CHAINED_PATHS = {
  frontend: [...new Set([...COMPONENT_PATHS.frontend, ...CONTROL_PATHS.infra])],
  backend: [...new Set([...COMPONENT_PATHS.backend, ...CONTROL_PATHS.infra])],
  infra: COMPONENT_PATHS.infra,
  terraform: COMPONENT_PATHS.terraform,
};

/** Thrown when the commit isn't on origin/main (rewritten history, or never merged). */
class NotOnMainError extends Error {}

/**
 * The newest commit on origin/main's first-parent line after `sha` that touches the component's
 * paths, or null.
 * Throws when `sha` isn't an ancestor of origin/main: nothing to deploy, so never an answer.
 */
export function supersededBy({ sha, component, git, chained = false }) {
  const paths = chained ? CHAINED_PATHS[component] : COMPONENT_PATHS[component];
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
  // Push runs live on main's first-parent line, so only its commits (a merge diffed against its
  // first parent) can supersede; a merged topic branch's own commits never had runs.
  const newest = git([
    'log',
    '--first-parent',
    '--format=%H',
    `${sha}..origin/main`,
    '--',
    ...paths,
  ])
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean);
  return newest ?? null;
}

/**
 * A cd-<component> run (`{ id, sha }`) for `superseding` or a later commit on origin/main's
 * first-parent line, other than the current run, or null. Any run status counts: a cancelled or
 * failed successor still has its own re-run.
 */
export function successorRun({ superseding, component, git, gh, repository, currentRunId }) {
  const candidates = new Set([
    superseding,
    ...git(['rev-list', '--first-parent', `${superseding}..origin/main`])
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  ]);
  const runs = gh([
    'api',
    `repos/${repository}/actions/workflows/cd-${component}.yml/runs?branch=main&per_page=100`,
    '--jq',
    '.workflow_runs[] | "\\(.id) \\(.head_sha)"',
  ])
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .map(([id, sha]) => ({ id, sha }));
  return runs.find(({ id, sha }) => id !== currentRunId && candidates.has(sha)) ?? null;
}

const runGit = (gitArgs) =>
  execFileSync('git', gitArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const runGh = (ghArgs) =>
  execFileSync('gh', ghArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const USAGE =
  'Usage: node scripts/cd-freshness.mjs <sha> <frontend|backend>\n' +
  '       node scripts/cd-freshness.mjs --refuse <sha> <frontend|backend|infra|terraform>';

/** The CLI, with git, gh, env and output injected. Returns the exit code. */
export function main({ args, env, git, gh, log, error }) {
  const refuse = args[0] === '--refuse';
  const [sha, component, ...extra] = refuse ? args.slice(1) : args;
  const components = refuse
    ? ['frontend', 'backend', 'infra', 'terraform']
    : ['frontend', 'backend'];
  if (!/^[0-9a-f]{40}$/.test(sha ?? '') || !components.includes(component) || extra.length) {
    error(USAGE);
    return 2;
  }
  if (!refuse && !env.GITHUB_OUTPUT) {
    error('GITHUB_OUTPUT is not set, so the answer has nowhere to go.');
    return 1;
  }
  let newer;
  try {
    newer = supersededBy({ sha, component, git, chained: refuse });
  } catch (caught) {
    error(
      caught instanceof NotOnMainError
        ? caught.message
        : 'git failed, so freshness is unknown: ' + caught.message.split('\n')[0],
    );
    return 1;
  }
  if (!newer) {
    if (!refuse) appendFileSync(env.GITHUB_OUTPUT, 'superseded=\n');
    log(`${sha} is the newest ${component} commit on main.`);
    return 0;
  }
  if (refuse) {
    // Only cd-infra refuses frontend, backend and infra; terraform.yml refuses its own apply.
    const workflow = component === 'terraform' ? 'terraform.yml' : 'cd-infra.yml';
    error(
      `Superseded by \`${newer}\`: re-plan from main (\`gh workflow run ${workflow} --ref main\`)`,
    );
    return 1;
  }
  const summarize = (message) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n');
  };
  // A skip is green only if a successor run exists (see the header).
  if (!env.GITHUB_REPOSITORY || !env.GITHUB_RUN_ID) {
    error('GITHUB_REPOSITORY or GITHUB_RUN_ID is not set, so no successor run can be found.');
    return 1;
  }
  let successor;
  try {
    successor = successorRun({
      superseding: newer,
      component,
      git,
      gh,
      repository: env.GITHUB_REPOSITORY,
      currentRunId: env.GITHUB_RUN_ID,
    });
  } catch (caught) {
    error('gh failed, so the successor run is unknown: ' + caught.message.split('\n')[0]);
    return 1;
  }
  if (!successor) {
    const message = `Superseded by \`${newer}\`, but no cd-${component} run exists for it or a later commit: dispatch \`gh workflow run cd-${component}.yml --ref main\``;
    error(message);
    summarize(message);
    return 1;
  }
  appendFileSync(env.GITHUB_OUTPUT, `superseded=${newer}\n`);
  const message = `Superseded by \`${newer}\`: cd-${component} run ${successor.id} on \`${successor.sha}\` deploys it; re-run that run if it was cancelled or failed.`;
  log(message);
  summarize(message);
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main({
    args: process.argv.slice(2),
    env: process.env,
    git: runGit,
    gh: runGh,
    log: console.log,
    error: console.error,
  });
}
