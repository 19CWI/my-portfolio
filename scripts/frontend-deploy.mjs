// Deploys the built site to the stack's bucket behind two guards: the live CSP must cover the
// build, and the live viewer function must know every prerendered route. Either failure means the
// build needs an infra release first (cd-infra chains cd-frontend). Node built-ins only: the OIDC
// job doesn't run `pnpm install`.
//
//   node scripts/frontend-deploy.mjs [--first-publication] <dist-dir> <headers-file> [stack=PortfolioStack]
//
// <headers-file> holds `curl -sI https://<site>/about` (PROBE_PATH). GITHUB_SHA names the deployed
// commit. --first-publication (a new or recovered stack) also accepts a 403 or 404 that carries the
// enforcing CSP, and then deploys only while the bucket has no about/index.html (PROBE_KEY) and no
// release record.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { regularFiles, treeDigest } from './build-digest.mjs';
import { buildScripts, coverageProblems, enforcingCspFromHeaders } from './csp-coverage.mjs';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'public, max-age=0, must-revalidate';

/** The page whose live headers the preflight and the publisher read (cd-frontend's curl). */
export const PROBE_PATH = '/about';
/** The object that serves PROBE_PATH: its prerendered index.html. */
export const PROBE_KEY = PROBE_PATH.slice(1) + '/index.html';

/**
 * URL paths of prerendered pages: every directory (outside the top-level `static/`) that holds an
 * `index.html`. The same rule as `findPrerenderedRoutes` in infra/lib/constructs/static-site.ts.
 */
export function prerenderedRoutes(distDir) {
  const routes = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || (prefix === '' && entry.name === 'static')) continue;
      const route = `${prefix}/${entry.name}`;
      if (existsSync(join(dir, entry.name, 'index.html'))) routes.push(route);
      walk(join(dir, entry.name), route);
    }
  };
  walk(distDir, '');
  return routes.toSorted();
}

/** The routes in a viewer function's `var ROUTES = {...};` table. */
export function deployedRoutes(functionCode) {
  const match = /^var ROUTES = (\{.*\});$/m.exec(functionCode);
  if (!match) throw new Error('The viewer function has no `var ROUTES = {...};` table.');
  return Object.entries(JSON.parse(match[1]))
    .filter(([, value]) => value === 1)
    .map(([route]) => route)
    .toSorted();
}

/**
 * Problems that keep the live CSP (in raw `curl -sI` headers) from covering the build. With
 * `firstPublication`, a 403 or 404 that carries the enforcing CSP also counts.
 */
export function liveCspProblems(distDir, headers, { firstPublication = false } = {}) {
  return coverageProblems(distDir, enforcingCspFromHeaders(headers, { firstPublication }));
}

/** Which of `keys` the bucket holds, read with one exact-prefix listing each. */
function presentKeys(aws, bucket, keys) {
  return keys.filter((key) => {
    const listed = JSON.parse(
      aws([
        's3api',
        'list-objects-v2',
        '--bucket',
        bucket,
        '--prefix',
        key,
        '--query',
        'Contents[].Key',
        '--output',
        'json',
      ]).trim() || 'null',
    );
    return (listed ?? []).includes(key);
  });
}

/**
 * Guards, then uploads: hashed bundles, the shell and pages, an invalidation, pruning of old
 * bundles, and last the release record. Never deletes outside `static/` and never writes `assets/`.
 */
export function deploySite({
  distDir,
  stack = 'PortfolioStack',
  aws,
  headers,
  commit,
  firstPublication = false,
}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    throw new Error('The deployed commit must be a full lowercase SHA (GITHUB_SHA).');
  }
  // 1) The live CSP must cover the build before anything is read or written.
  const problems = liveCspProblems(distDir, headers, { firstPublication });
  if (problems.length > 0) {
    throw new Error(
      `The live CSP doesn't cover this build; dispatch cd-infra (it chains cd-frontend). ${problems.join('; ')}`,
    );
  }

  // The upload set must be exactly what the digest covers: regular files and directories only,
  // never a link, nothing under the reserved _release/ prefix the record lives in, and nothing
  // under assets/, which the root copy excludes because media belongs to assets:sync.
  const files = regularFiles(distDir);
  if (files.some((name) => name.startsWith('_release/'))) {
    throw new Error('The build writes _release/, which is reserved for the release record.');
  }
  if (files.some((name) => name.startsWith('assets/'))) {
    throw new Error(
      'The build writes assets/, which belongs to assets:sync and is never uploaded from a build.',
    );
  }
  const digest = treeDigest(distDir);

  const outputs = JSON.parse(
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
  const output = (key) => {
    const value = outputs?.find((item) => item.OutputKey === key)?.OutputValue;
    if (!value) throw new Error(`Stack output ${key} not found on ${stack}`);
    return value;
  };
  const bucket = output('SiteBucketName');
  const distributionId = output('DistributionId');

  // First publication may follow an error response, so it is honored only while the probed page
  // and the release record are both absent. While PROBE_KEY is missing, the probe answers 403 or
  // 404, so only this mode can proceed; once it exists, the probe answers 200 and the normal mode
  // proceeds. Every interrupted state has a working retry, and a populated site still refuses.
  if (firstPublication) {
    const present = presentKeys(aws, bucket, ['_release/frontend.json', PROBE_KEY]);
    if (present.length > 0) {
      throw new Error(
        `first-publication needs a site without ${PROBE_KEY} or a release record, and the bucket holds ${present.join(', ')}; deploy without first-publication.`,
      );
    }
  }

  // 2) The live viewer function must route every prerendered page.
  const routes = prerenderedRoutes(distDir);
  const scratch = mkdtempSync(join(tmpdir(), 'frontend-deploy-'));
  let code;
  try {
    const codeFile = join(scratch, 'spa-rewrite.js');
    aws([
      'cloudfront',
      'get-function',
      '--name',
      `${stack}-spa-rewrite`,
      '--stage',
      'LIVE',
      codeFile,
    ]);
    code = readFileSync(codeFile, 'utf8');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const known = new Set(deployedRoutes(code));
  const unknown = routes.filter((route) => !known.has(route));
  if (unknown.length > 0) {
    throw new Error(
      `The live viewer function doesn't route ${unknown.join(', ')}; it needs an infra deploy first (dispatch cd-infra).`,
    );
  }

  // The release record names the live build. From the first upload until the final record, the
  // bucket may serve a mix of builds, so the record says so first (F-04): an interrupted deploy
  // leaves a pending record, never the previous build's. First publication starts without a
  // record, which already reads as pending, and must keep it absent so a retry still qualifies
  // for first publication.
  const writeRecord = (record) =>
    aws(
      [
        's3',
        'cp',
        '-',
        `s3://${bucket}/_release/frontend.json`,
        '--cache-control',
        'no-store',
        '--content-type',
        'application/json',
      ],
      { input: JSON.stringify(record) + '\n' },
    );
  if (!firstPublication) writeRecord({ commit, digest, pending: true });

  // 3) Bundles first, so the new shell never references a missing file. `sync` is safe here: the
  //    names are content-hashed, so a key that already exists already holds these bytes.
  const staticDir = join(distDir, 'static');
  const staticTarget = `s3://${bucket}/static/`;
  aws([
    's3',
    'sync',
    staticDir,
    staticTarget,
    '--no-follow-symlinks',
    '--cache-control',
    IMMUTABLE,
    '--no-progress',
  ]);
  // 4) The shell and pages, copied unconditionally: `sync` would skip a changed page whose size
  //    matches and whose S3 copy is newer. Never deletes: media under assets/ belongs to assets:sync.
  aws([
    's3',
    'cp',
    distDir,
    `s3://${bucket}/`,
    '--recursive',
    '--no-follow-symlinks',
    '--exclude',
    'static/*',
    '--exclude',
    'assets/*',
    '--exclude',
    '_release/*',
    '--cache-control',
    REVALIDATE,
    '--no-progress',
  ]);
  // 5) Invalidate and wait, so pruning can't remove bundles a cached shell still references.
  const invalidationId = aws([
    'cloudfront',
    'create-invalidation',
    '--distribution-id',
    distributionId,
    '--paths',
    '/*',
    '--query',
    'Invalidation.Id',
    '--output',
    'text',
  ]).trim();
  aws([
    'cloudfront',
    'wait',
    'invalidation-completed',
    '--distribution-id',
    distributionId,
    '--id',
    invalidationId,
  ]);
  // 6) Prune old bundles, only within static/.
  aws([
    's3',
    'sync',
    staticDir,
    staticTarget,
    '--delete',
    '--no-follow-symlinks',
    '--cache-control',
    IMMUTABLE,
    '--no-progress',
  ]);
  // 7) Last: the release record describes this build only once it is fully live. Everything in it
  //    is public (the commit, the page hashes and origins, the routes).
  const { inlineScriptHashes, scriptOrigins } = buildScripts(distDir);
  writeRecord({ commit, digest, inlineScriptHashes, scriptOrigins, routes });
  return { bucket, distributionId, invalidationId };
}

/** The CLI's arguments, or undefined when they don't parse. */
export function cliOptions(argv) {
  const firstPublication = argv.includes('--first-publication');
  const rest = argv.filter((arg) => arg !== '--first-publication');
  if (rest.some((arg) => arg.startsWith('--'))) return undefined;
  const [distDir, headersFile, stack = 'PortfolioStack', ...extra] = rest;
  if (!distDir || !headersFile || extra.length > 0) return undefined;
  return { distDir, headersFile, stack, firstPublication };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const options = cliOptions(process.argv.slice(2));
  if (!options) {
    console.error(
      'Usage: node scripts/frontend-deploy.mjs [--first-publication] <dist-dir> <headers-file> [stack=PortfolioStack]',
    );
    process.exitCode = 2;
  } else {
    const { distDir, headersFile, stack, firstPublication } = options;
    try {
      const region = process.env.AWS_REGION || 'us-east-1';
      const result = deploySite({
        distDir,
        stack,
        firstPublication,
        headers: readFileSync(headersFile, 'utf8'),
        commit: process.env.GITHUB_SHA,
        aws: (command, { input } = {}) =>
          execFileSync('aws', [...command, '--region', region], {
            encoding: 'utf8',
            input,
            stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
          }),
      });
      console.log(`Deployed to the site bucket; invalidation ${result.invalidationId} completed.`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
