// Publishes the contact Lambda and promotes it through the `live` alias that CloudFront's origin
// calls once the contact origin is cut over (H4). Node built-ins only: the OIDC job doesn't run
// `pnpm install`.
//
//   node scripts/backend-deploy.mjs deploy <zip> [stack=PortfolioStack]
//   node scripts/backend-deploy.mjs rollback <version> [stack=PortfolioStack]
//
// deploy uploads the zip to $LATEST, publishes a version, finds the version that holds exactly
// this build and $LATEST's configuration (never trusting the publish response alone),
// smoke-tests it, and only then moves `live`, recording the commit (GITHUB_SHA) on the alias.
//
// Lambda configuration responses carry the owner and sender addresses (Environment). Every call
// that returns configuration uses `--query` for the fields it needs, comparisons happen in memory,
// and errors name fields, never values.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALIAS = 'live';

/** The configuration a promoted version must share with $LATEST (besides its CodeSha256). */
export const CONFIG_FIELDS = [
  'Environment',
  'MemorySize',
  'Timeout',
  'Role',
  'Runtime',
  'Handler',
  'Architectures',
  'Layers',
  'LoggingConfig',
  'Description',
  'EphemeralStorage',
];
const CONFIG_QUERY =
  '{' + ['CodeSha256', ...CONFIG_FIELDS].map((f) => `${f}: ${f}`).join(', ') + '}';

const SMOKE_BODY = '{}';

/**
 * A Function URL request to the contact route whose body fails validation: the handler answers
 * 400 before any S3 or SES call, so the smoke test stores nothing and sends no email.
 */
export function smokeEvent() {
  const path = '/api/contact';
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: path,
    rawQueryString: '',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'backend-deploy-smoke',
      'x-amz-content-sha256': createHash('sha256').update(SMOKE_BODY, 'utf8').digest('hex'),
    },
    requestContext: {
      http: {
        method: 'POST',
        path,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'backend-deploy-smoke',
      },
      requestId: 'backend-deploy-smoke',
      routeKey: '$default',
      stage: '$default',
    },
    body: SMOKE_BODY,
    isBase64Encoded: false,
  };
}

/** Throws unless the smoke invocation's response is the validation rejection (400). */
export function assertSmoke(payload) {
  const status = payload?.statusCode;
  if (status !== 400) {
    throw new Error(`Smoke test failed: expected status 400, got ${status ?? 'no status'}.`);
  }
}

/** The contact function's name, refusing while the stack is mid-update. */
function contactFunction(stack, aws) {
  const { Status, Outputs } = JSON.parse(
    aws([
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      stack,
      '--query',
      'Stacks[0].{Status: StackStatus, Outputs: Outputs}',
      '--output',
      'json',
    ]),
  );
  if (typeof Status !== 'string' || Status.endsWith('_IN_PROGRESS')) {
    throw new Error(`${stack} is updating; re-run after the infra release.`);
  }
  const name = Outputs?.find((o) => o.OutputKey === 'ContactFunctionName')?.OutputValue;
  if (!name) throw new Error(`Stack output ContactFunctionName not found on ${stack}.`);
  return name;
}

/** `aws lambda …` with `--output json`, parsed. */
const lambda = (aws, args) => JSON.parse(aws(['lambda', ...args, '--output', 'json']));

const isVersion = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);

/** The function's published version numbers, newest first. */
function publishedVersions(aws, functionName) {
  const versions = lambda(aws, [
    'list-versions-by-function',
    '--function-name',
    functionName,
    '--query',
    'Versions[].Version',
  ]);
  return (versions ?? []).filter(isVersion).toSorted((a, b) => Number(b) - Number(a));
}

/** The fields of a version's (or $LATEST's) configuration that promotion compares. */
function configuration(aws, functionName, qualifier) {
  return lambda(aws, [
    'get-function-configuration',
    '--function-name',
    functionName,
    ...(qualifier ? ['--qualifier', qualifier] : []),
    '--query',
    CONFIG_QUERY,
  ]);
}

/** The names of the fields in which `candidate` differs from `latest` or from the build. */
function differences(candidate, latest, codeSha256) {
  const fields = candidate.CodeSha256 === codeSha256 ? [] : ['CodeSha256'];
  for (const field of CONFIG_FIELDS) {
    if (JSON.stringify(candidate[field] ?? null) !== JSON.stringify(latest[field] ?? null)) {
      fields.push(field);
    }
  }
  return fields;
}

/**
 * Uploads `zipPath`, publishes, verifies, smoke-tests and promotes. `live` moves only after the
 * promoted version holds this build and $LATEST's configuration and answers the smoke test.
 */
export function deployFunction({
  zipPath,
  stack = 'PortfolioStack',
  aws,
  commit = process.env.GITHUB_SHA,
  now = () => new Date(),
}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    throw new Error('GITHUB_SHA must be the 40-character commit being deployed.');
  }
  const codeSha256 = createHash('sha256').update(readFileSync(zipPath)).digest('base64');
  const functionName = contactFunction(stack, aws);
  const previous = lambda(aws, [
    'get-alias',
    '--function-name',
    functionName,
    '--name',
    ALIAS,
    '--query',
    '{FunctionVersion: FunctionVersion}',
  ]).FunctionVersion;
  const before = publishedVersions(aws, functionName);

  lambda(aws, [
    'update-function-code',
    '--function-name',
    functionName,
    '--zip-file',
    `fileb://${zipPath}`,
    '--query',
    '{CodeSha256: CodeSha256}',
  ]);
  aws(['lambda', 'wait', 'function-updated-v2', '--function-name', functionName]);

  // Lambda publishes only when code or configuration changed since the last version, and doesn't
  // document the response otherwise: the returned Version is a hint, verified below.
  const hint = lambda(aws, [
    'publish-version',
    '--function-name',
    functionName,
    '--query',
    '{Version: Version}',
  ]).Version;
  const verifiedAt = now().toISOString();

  const latest = configuration(aws, functionName);
  if (latest.CodeSha256 !== codeSha256) {
    throw new Error(
      '$LATEST does not hold this build (CodeSha256); was the function updated concurrently?',
    );
  }
  const published = publishedVersions(aws, functionName);
  const candidates = [...new Set([...(isVersion(hint) ? [hint] : []), ...published])];
  let version;
  let firstDifference;
  for (const candidate of candidates) {
    const fields = differences(configuration(aws, functionName, candidate), latest, codeSha256);
    if (fields.length === 0) {
      version = candidate;
      break;
    }
    firstDifference ??= `version ${candidate} differs in ${fields.join(', ')}`;
  }
  if (!version) {
    throw new Error(
      `No published version holds this build and configuration${firstDifference ? ` (${firstDifference})` : ''}; live is unchanged.`,
    );
  }

  smokeTest(aws, functionName, version);

  lambda(aws, [
    'update-alias',
    '--function-name',
    functionName,
    '--name',
    ALIAS,
    '--function-version',
    version,
    '--description',
    `commit ${commit} verified ${verifiedAt}`,
    '--query',
    '{FunctionVersion: FunctionVersion}',
  ]);
  return { functionName, previous, version, reused: before.includes(version), verifiedAt };
}

/** Invokes `version` with the smoke event and asserts the validation rejection. */
function smokeTest(aws, functionName, version) {
  const dir = mkdtempSync(join(tmpdir(), 'backend-smoke-'));
  try {
    const outFile = join(dir, 'response.json');
    const { FunctionError } = lambda(aws, [
      'invoke',
      '--function-name',
      functionName,
      '--qualifier',
      version,
      '--cli-binary-format',
      'raw-in-base64-out',
      '--payload',
      JSON.stringify(smokeEvent()),
      '--query',
      '{FunctionError: FunctionError}',
      outFile,
    ]);
    if (FunctionError)
      throw new Error(`Smoke test failed: version ${version} raised a function error.`);
    assertSmoke(JSON.parse(readFileSync(outFile, 'utf8')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Moves `live` back to an existing published `version`. */
export function rollback({ version, stack = 'PortfolioStack', aws }) {
  if (!isVersion(version)) throw new Error('rollback needs a published version number.');
  const functionName = contactFunction(stack, aws);
  const previous = lambda(aws, [
    'get-alias',
    '--function-name',
    functionName,
    '--name',
    ALIAS,
    '--query',
    '{FunctionVersion: FunctionVersion}',
  ]).FunctionVersion;
  if (!publishedVersions(aws, functionName).includes(version)) {
    throw new Error(`Version ${version} is not a published version of the contact function.`);
  }
  // No commit: I1b reports the backend as pending until the next forward deploy.
  lambda(aws, [
    'update-alias',
    '--function-name',
    functionName,
    '--name',
    ALIAS,
    '--function-version',
    version,
    '--description',
    `rollback to ${version}`,
    '--query',
    '{FunctionVersion: FunctionVersion}',
  ]);
  return { functionName, previous, version };
}

/** The CLI's arguments, or undefined when they don't parse. */
export function cliOptions(argv) {
  const [command, target, stack = 'PortfolioStack', ...extra] = argv;
  if (extra.length > 0 || !target || target.startsWith('--')) return undefined;
  if (command === 'deploy') return { command, zipPath: target, stack };
  if (command === 'rollback') return { command, version: target, stack };
  return undefined;
}

/** Runs the CLI; returns the exit code. Prints and summarizes versions only. */
export function main(argv, { aws, env = process.env, log = console.log, error = console.error }) {
  const options = cliOptions(argv);
  if (!options) {
    error(
      'Usage: node scripts/backend-deploy.mjs deploy <zip> [stack] | rollback <version> [stack]',
    );
    return 2;
  }
  const summary = (lines) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  };
  try {
    if (options.command === 'deploy') {
      const result = deployFunction({
        zipPath: options.zipPath,
        stack: options.stack,
        aws,
        commit: env.GITHUB_SHA,
      });
      const lines = [
        `Promoted ${result.reused ? 'reused' : 'new'} version ${result.version} to ${ALIAS} (previous ${result.previous}).`,
        `Rollback: node scripts/backend-deploy.mjs rollback ${result.previous}`,
      ];
      lines.forEach((line) => log(line));
      summary(lines);
    } else {
      const result = rollback({ version: options.version, stack: options.stack, aws });
      const line = `Rolled ${ALIAS} back to version ${result.version} (was ${result.previous}).`;
      log(line);
      summary([line]);
    }
    return 0;
  } catch (failure) {
    error(failure.message);
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const region = process.env.AWS_REGION || 'us-east-1';
  process.exitCode = main(process.argv.slice(2), {
    aws: (command) =>
      execFileSync('aws', [...command, '--region', region], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
      }),
  });
}
