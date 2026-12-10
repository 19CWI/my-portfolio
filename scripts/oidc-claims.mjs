// Checks the deploy job's own OIDC token before it assumes a role (I4, F-01). The roles trust only
// the called file and environment, so this pins what the trust can't: a chained run must come from
// cd-infra on main, and a direct run from its own file. Prints only the claims below, never the
// token. Node built-ins only.
//
//   node scripts/oidc-claims.mjs <workflow-file> <direct|chained>
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The repository's immutable subject prefix, as the toolkit's GitHubSubjectPrefix holds it. */
export const SUBJECT_PREFIX = 'repo:19CWI@70977642/my-portfolio@1478693279';
export const REPOSITORY = '19CWI/my-portfolio';
export const CALLER = 'cd-infra.yml';
const MAIN = 'refs/heads/main';
export const PRINTED = [
  'sub',
  'job_workflow_ref',
  'workflow_ref',
  'event_name',
  'ref',
  'environment',
];

const workflowRef = (file) => `${REPOSITORY}/.github/workflows/${file}@${MAIN}`;

/** Mismatches between the token's claims and what this job may present; empty when it matches. */
export function claimProblems(claims, { file, mode }) {
  const own = workflowRef(file);
  const expected = {
    job_workflow_ref: own,
    workflow_ref: mode === 'chained' ? workflowRef(CALLER) : own,
    ref: MAIN,
    environment: 'prod',
    sub: `${SUBJECT_PREFIX}:environment:prod:job_workflow_ref:${own}`,
  };
  const problems = Object.entries(expected)
    .filter(([key, value]) => claims[key] !== value)
    .map(([key, value]) => `${key} is ${JSON.stringify(claims[key])}, expected ${value}`);
  // Every CD run starts from a push to main or a dispatch on main, chained ones included.
  if (!['push', 'workflow_dispatch'].includes(claims.event_name)) {
    problems.push(`event_name is ${JSON.stringify(claims.event_name)}`);
  }
  return problems;
}

export function decodePayload(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('The OIDC token is not a JWT.');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

/** Requests the job's token for the AWS audience through the runner's ID-token endpoint. */
export async function requestClaims(env, fetch) {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: bearer } = env;
  if (!url || !bearer) throw new Error('The job has no id-token: write permission.');
  const request = new URL(url);
  request.searchParams.set('audience', 'sts.amazonaws.com');
  const response = await fetch(request, { headers: { authorization: 'Bearer ' + bearer } });
  if (!response.ok) throw new Error('The OIDC token request failed with ' + response.status + '.');
  const { value } = await response.json();
  return decodePayload(value);
}

export async function main(
  argv,
  { env = process.env, fetch = globalThis.fetch, log = console.log },
) {
  const [file, mode, ...rest] = argv;
  if (!/^[\w-]+\.yml$/.test(file ?? '') || !['direct', 'chained'].includes(mode) || rest.length) {
    throw new Error('Usage: node scripts/oidc-claims.mjs <workflow-file> <direct|chained>');
  }
  const claims = await requestClaims(env, fetch);
  for (const key of PRINTED) log(`${key}: ${claims[key]}`);
  const problems = claimProblems(claims, { file, mode });
  for (const problem of problems) log('::error::' + problem);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2), {})
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
