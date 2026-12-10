// Publishes the contact Lambda and promotes it through the `live` alias that CloudFront's origin
// calls. Node built-ins only: the OIDC job doesn't run `pnpm install`.
//
//   node scripts/backend-deploy.mjs deploy <zip> [stack=PortfolioStack]
//   node scripts/backend-deploy.mjs rollback <version> [stack=PortfolioStack]
//
// Both refuse unless the stack's ContactOrigin output says CloudFront calls the alias: before
// that cutover (H4), CloudFront serves $LATEST, and uploading would expose the candidate before
// its smoke test (H2-01). After it, an upload changes only the unserved $LATEST.
//
// deploy uploads the zip to $LATEST, publishes a version, finds the version that holds exactly
// this build and $LATEST's configuration (never trusting the publish response alone),
// smoke-tests it, and only then moves `live`, recording the commit (GITHUB_SHA) on the alias.
// rollback moves `live` to an existing version that shares $LATEST's configuration and passes
// the smoke test again. Every write is conditional on the revision read before it (H2-02).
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
const DEFAULT_STACK = 'PortfolioStack';

/** ContactOrigin stages in which CloudFront calls the alias, so $LATEST serves nothing. */
export const ALIAS_STAGES = ['alias-with-fallback', 'alias'];

/**
 * Every version-specific setting GetFunctionConfiguration returns, which a promoted or rollback
 * version must share with $LATEST (H2-06). Not RuntimeVersionConfig: Lambda moves $LATEST's
 * runtime patch automatically, so it would refuse every earlier version without a real difference.
 */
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
  'KMSKeyArn',
  'VpcConfig',
  'TracingConfig',
  'DeadLetterConfig',
  'FileSystemConfigs',
  'SnapStart',
  'PackageType',
  'ImageConfigResponse',
];
const query = (fields) => '{' + fields.map((f) => `${f}: ${f}`).join(', ') + '}';

const SMOKE_BODY = '{}';
/** The fields an empty contact request must fail: every required one. */
const SMOKE_FIELD_ERRORS = ['name', 'email', 'message'];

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

/**
 * Throws unless the smoke invocation's response is the contact validation rejection: status 400
 * with `ok: false`, `Validation failed` and errors for every required field (H2-04). Messages are
 * fixed: no response text reaches the log.
 */
export function assertSmoke(payload) {
  const status = payload?.statusCode;
  if (status !== 400) {
    throw new Error(
      `Smoke test failed: expected status 400, got ${Number.isInteger(status) ? status : 'no status'}.`,
    );
  }
  let body;
  try {
    body = JSON.parse(payload.body);
  } catch {
    throw new Error('Smoke test failed: the 400 response body is not JSON.');
  }
  const errors = body?.fieldErrors;
  const valid =
    body?.ok === false &&
    body.message === 'Validation failed' &&
    errors !== null &&
    typeof errors === 'object' &&
    SMOKE_FIELD_ERRORS.every((field) => Array.isArray(errors[field]) && errors[field].length > 0);
  if (!valid) throw new Error('Smoke test failed: the 400 is not the contact validation response.');
}

/** Parses AWS CLI JSON output; a malformed response fails without echoing it. */
function parse(output, what) {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(`${what} returned malformed output.`);
  }
}

/**
 * The contact function's name, refusing while the stack is mid-update or while CloudFront still
 * serves $LATEST (no ContactOrigin output, or the `function` stage).
 */
function contactFunction(stack, aws) {
  const { Status, Outputs } = parse(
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
    'aws cloudformation describe-stacks',
  );
  if (typeof Status !== 'string' || Status.endsWith('_IN_PROGRESS')) {
    throw new Error(`${stack} is updating; re-run after the infra release.`);
  }
  const output = (key) => Outputs?.find((o) => o.OutputKey === key)?.OutputValue;
  const origin = output('ContactOrigin');
  if (!ALIAS_STAGES.includes(origin)) {
    throw new Error(
      `CloudFront still serves $LATEST on ${stack} (ContactOrigin is ${origin ? `"${origin}"` : 'missing'}): ` +
        'an upload would go live before its smoke test. Cut the contact origin over to the alias first (H4).',
    );
  }
  const name = output('ContactFunctionName');
  if (!name) throw new Error(`Stack output ContactFunctionName not found on ${stack}.`);
  return name;
}

/** `aws lambda …` with `--output json`, parsed. */
const lambda = (aws, args) =>
  parse(aws(['lambda', ...args, '--output', 'json']), `aws lambda ${args[0]}`);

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

/** `live`'s version and the alias revision a conditional write must match. */
function liveAlias(aws, functionName) {
  return lambda(aws, [
    'get-alias',
    '--function-name',
    functionName,
    '--name',
    ALIAS,
    '--query',
    '{FunctionVersion: FunctionVersion, RevisionId: RevisionId}',
  ]);
}

/** The compared fields of a version's (or, with RevisionId, $LATEST's) configuration. */
function configuration(aws, functionName, qualifier) {
  const fields = ['CodeSha256', ...CONFIG_FIELDS, ...(qualifier ? [] : ['RevisionId'])];
  return lambda(aws, [
    'get-function-configuration',
    '--function-name',
    functionName,
    ...(qualifier ? ['--qualifier', qualifier] : []),
    '--query',
    query(fields),
  ]);
}

/**
 * The names of the fields in which `candidate` differs from `latest`'s configuration, and from
 * `codeSha256` when one is given.
 */
function differences(candidate, latest, codeSha256) {
  const fields =
    codeSha256 === undefined || candidate.CodeSha256 === codeSha256 ? [] : ['CodeSha256'];
  for (const field of CONFIG_FIELDS) {
    if (JSON.stringify(candidate[field] ?? null) !== JSON.stringify(latest[field] ?? null)) {
      fields.push(field);
    }
  }
  return fields;
}

/** Moves `live` to `version` only if the alias is still at `revisionId`. */
function moveAlias(aws, functionName, version, revisionId, description) {
  lambda(aws, [
    'update-alias',
    '--function-name',
    functionName,
    '--name',
    ALIAS,
    '--function-version',
    version,
    '--revision-id',
    revisionId,
    '--description',
    description,
    '--query',
    '{FunctionVersion: FunctionVersion}',
  ]);
}

/**
 * Uploads `zipPath`, publishes, verifies, smoke-tests and promotes. `live` moves only after the
 * promoted version holds this build and $LATEST's configuration and answers the smoke test.
 */
export function deployFunction({
  zipPath,
  stack = DEFAULT_STACK,
  aws,
  commit = process.env.GITHUB_SHA,
  now = () => new Date(),
}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    throw new Error('GITHUB_SHA must be the 40-character commit being deployed.');
  }
  const codeSha256 = createHash('sha256').update(readFileSync(zipPath)).digest('base64');
  const functionName = contactFunction(stack, aws);
  const alias = liveAlias(aws, functionName);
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

  const latest = configuration(aws, functionName);
  if (latest.CodeSha256 !== codeSha256) {
    throw new Error(
      '$LATEST does not hold this build (CodeSha256); was the function updated concurrently?',
    );
  }
  // Lambda publishes only when code or configuration changed since the last version, and doesn't
  // document the response otherwise: the returned Version is a hint, verified below. The
  // preconditions refuse if $LATEST changed since it was read.
  const hint = lambda(aws, [
    'publish-version',
    '--function-name',
    functionName,
    '--code-sha256',
    codeSha256,
    '--revision-id',
    latest.RevisionId,
    '--query',
    '{Version: Version}',
  ]).Version;
  const verifiedAt = now().toISOString();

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
  moveAlias(
    aws,
    functionName,
    version,
    alias.RevisionId,
    `commit ${commit} verified ${verifiedAt}`,
  );
  return {
    functionName,
    previous: alias.FunctionVersion,
    version,
    reused: before.includes(version),
    verifiedAt,
  };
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
    if (FunctionError) {
      throw new Error(`Smoke test failed: version ${version} raised a function error.`);
    }
    let payload;
    try {
      payload = JSON.parse(readFileSync(outFile, 'utf8'));
    } catch {
      throw new Error(`Smoke test failed: version ${version} returned no JSON response.`);
    }
    assertSmoke(payload);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Moves `live` to an existing published `version` that shares $LATEST's configuration and passes
 * the smoke test again (H2-03). A version rejected at deploy fails that again, and an older one
 * with other settings is refused by name: roll forward instead.
 */
export function rollback({ version, stack = DEFAULT_STACK, aws }) {
  if (!isVersion(version)) throw new Error('rollback needs a published version number.');
  const functionName = contactFunction(stack, aws);
  const alias = liveAlias(aws, functionName);
  if (alias.FunctionVersion === version)
    throw new Error(`${ALIAS} is already on version ${version}.`);
  if (!publishedVersions(aws, functionName).includes(version)) {
    throw new Error(`Version ${version} is not a published version of the contact function.`);
  }
  const fields = differences(
    configuration(aws, functionName, version),
    configuration(aws, functionName),
  );
  if (fields.length > 0) {
    throw new Error(
      `Version ${version} differs from the current configuration in ${fields.join(', ')}; deploy a fix forward instead.`,
    );
  }
  smokeTest(aws, functionName, version);
  // No commit: I1b reports the backend as pending until the next forward deploy.
  moveAlias(aws, functionName, version, alias.RevisionId, `rollback to ${version}`);
  return { functionName, previous: alias.FunctionVersion, version };
}

/** The CLI's arguments, or undefined when they don't parse. */
export function cliOptions(argv) {
  const [command, target, stack = DEFAULT_STACK, ...extra] = argv;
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
  const stackArg = options.stack === DEFAULT_STACK ? '' : ` ${options.stack}`;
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
        `Rollback: node scripts/backend-deploy.mjs rollback ${result.previous}${stackArg}`,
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
