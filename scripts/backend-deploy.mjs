// Publishes the contact Lambda and promotes it through the `live` alias that CloudFront's origin
// calls. Node built-ins only: the OIDC job doesn't run `pnpm install`.
//
//   node scripts/backend-deploy.mjs deploy <zip> [stack=PortfolioStack]
//   node scripts/backend-deploy.mjs rollback <version> [stack=PortfolioStack]
//
// Both write only while CloudFront calls the alias (H2-01): the stack must be in a completed
// state, its ContactOrigin output an alias stage, and the distribution's Lambda origins exactly
// `live`'s function URL, read from CloudFront itself. Before the cutover (H4), CloudFront serves
// $LATEST, and uploading would expose the candidate before its smoke test. After it, an upload
// changes only the unserved $LATEST. Origin changes are releases; the README's Contact origin
// procedure keeps them and backend writes apart.
//
// deploy uploads the zip to $LATEST, publishes a version, finds the version that holds exactly
// this build and $LATEST's configuration (never trusting the publish response alone),
// smoke-tests it, and only then moves `live`. The alias description records the commit
// (GITHUB_SHA) and the version `live` served before, the only routine rollback target (H2-03).
// rollback moves `live` back to that recorded version if it still shares $LATEST's
// configuration and passes the smoke test again. Each write (upload, publish, alias) is
// conditional on the revision read before it (H2-02), and deploy re-checks $LATEST just before
// moving `live`. A deploy uploads only when $LATEST holds other code, and publishes only when no
// version holds this build and configuration: Lambda publishes after any upload.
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
 * Stack states in which every resource matches the outputs' template. Failed states can leave
 * partial changes (H2-01 follow-up), so they refuse, as does anything unrecognized.
 */
export const STABLE_STATUSES = ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'];

/**
 * The version-specific settings a promoted or rollback version must share with $LATEST (H2-06):
 * everything GetFunctionConfiguration returns that applies to this provisioned zip function.
 * Revisit it when the stack adopts a setting outside it (DurableConfig, CapacityProviderConfig).
 * Not RuntimeVersionConfig: Lambda moves $LATEST's runtime patch automatically, so it would refuse
 * every earlier version without a real difference.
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
 * The contact function's name, once CloudFront is known to call `live`: the stack is in a
 * completed state, its ContactOrigin output is an alias stage, and every Lambda origin of the
 * distribution is `live`'s function URL. Anything else refuses before any Lambda write.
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
  if (typeof Status === 'string' && Status.endsWith('_IN_PROGRESS')) {
    throw new Error(`${stack} is updating; re-run after the infra release.`);
  }
  if (!STABLE_STATUSES.includes(Status)) {
    throw new Error(
      `${stack} is ${typeof Status === 'string' ? Status : 'unreadable'}, not a completed release; ` +
        'recover the stack before deploying the backend.',
    );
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
  const distributionId = output('DistributionId');
  if (!name || !distributionId) {
    throw new Error(
      `Stack outputs ContactFunctionName and DistributionId are required on ${stack}.`,
    );
  }

  // The stack says so; CloudFront must agree.
  const aliasUrl = lambda(aws, [
    'get-function-url-config',
    '--function-name',
    name,
    '--qualifier',
    ALIAS,
    '--query',
    '{FunctionUrl: FunctionUrl}',
  ]).FunctionUrl;
  const aliasHost = typeof aliasUrl === 'string' ? URL.parse(aliasUrl)?.host : undefined;
  // GetDistribution returns the propagation status with the configuration: a configured origin
  // isn't yet what every edge calls until the status is Deployed.
  const distribution = parse(
    aws([
      'cloudfront',
      'get-distribution',
      '--id',
      distributionId,
      '--query',
      'Distribution.{Status: Status, Domains: DistributionConfig.Origins.Items[].DomainName}',
      '--output',
      'json',
    ]),
    'aws cloudfront get-distribution',
  );
  if (distribution?.Status !== 'Deployed') {
    throw new Error(
      `CloudFront is still propagating a change on ${stack} (status is not Deployed); re-run once it has deployed.`,
    );
  }
  const domains = distribution.Domains;
  const lambdaOrigins = (Array.isArray(domains) ? domains : []).filter(
    (domain) => typeof domain === 'string' && domain.includes('.lambda-url.'),
  );
  if (!aliasHost || lambdaOrigins.length === 0 || lambdaOrigins.some((d) => d !== aliasHost)) {
    throw new Error(
      `CloudFront's Lambda origin on ${stack} is not ${ALIAS}'s function URL, whatever ContactOrigin says: ` +
        'no backend write until the distribution matches the stack (README, Contact origin).',
    );
  }
  return name;
}

/** `aws lambda …` with `--output json`, parsed. */
const lambda = (aws, args) =>
  parse(aws(['lambda', ...args, '--output', 'json']), `aws lambda ${args[0]}`);

const isVersion = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);

/**
 * The function's published versions with their code digests, newest first. The digest lets a
 * search skip versions of other code without reading their configuration (H3 review P3).
 */
function publishedVersions(aws, functionName) {
  const versions = lambda(aws, [
    'list-versions-by-function',
    '--function-name',
    functionName,
    '--query',
    'Versions[].{Version: Version, CodeSha256: CodeSha256}',
  ]);
  return (Array.isArray(versions) ? versions : [])
    .filter((entry) => isVersion(entry?.Version))
    .map((entry) => ({ version: entry.Version, codeSha256: entry.CodeSha256 }))
    .toSorted((a, b) => Number(b.version) - Number(a.version));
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
    '{FunctionVersion: FunctionVersion, RevisionId: RevisionId, Description: Description}',
  ]);
}

/** The version a forward deploy recorded as `live`'s predecessor, or undefined. */
export function recordedRollback(description) {
  return /^commit [0-9a-f]{40} verified \S+ previous ([1-9][0-9]*)$/.exec(description ?? '')?.[1];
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
 * Uploads `zipPath` if $LATEST holds other code, reuses or publishes a version, verifies,
 * smoke-tests and promotes. `live` moves only after the promoted version holds this build and
 * $LATEST's configuration and answers the smoke test.
 */
export function deployFunction({
  zipPath,
  stack = DEFAULT_STACK,
  aws,
  commit,
  now = () => new Date(),
}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    throw new Error('GITHUB_SHA must be the 40-character commit being deployed.');
  }
  const codeSha256 = createHash('sha256').update(readFileSync(zipPath)).digest('base64');
  const functionName = contactFunction(stack, aws);
  const alias = liveAlias(aws, functionName);
  const before = publishedVersions(aws, functionName);

  // Lambda publishes a new version after any code upload, even of identical bytes (H3's reuse
  // gate published a duplicate): upload only when $LATEST holds other code.
  let latest = configuration(aws, functionName);
  if (latest.CodeSha256 !== codeSha256) {
    lambda(aws, [
      'update-function-code',
      '--function-name',
      functionName,
      '--zip-file',
      `fileb://${zipPath}`,
      '--revision-id',
      latest.RevisionId,
      '--query',
      '{CodeSha256: CodeSha256}',
    ]);
    aws(['lambda', 'wait', 'function-updated-v2', '--function-name', functionName]);
    latest = configuration(aws, functionName);
    if (latest.CodeSha256 !== codeSha256) {
      throw new Error(
        '$LATEST does not hold this build (CodeSha256); was the function updated concurrently?',
      );
    }
  }

  /**
   * The first of `candidates` that holds this build and $LATEST's configuration. Only versions
   * whose listed digest matches get a configuration read.
   */
  const find = (candidates) => {
    let firstDifference;
    for (const { version: candidate, codeSha256: listed } of candidates) {
      const fields =
        listed === codeSha256
          ? differences(configuration(aws, functionName, candidate), latest, codeSha256)
          : ['CodeSha256'];
      if (fields.length === 0) return { version: candidate };
      firstDifference ??= `version ${candidate} differs in ${fields.join(', ')}`;
    }
    return { firstDifference };
  };

  // An existing version that already holds this build and configuration is reused: publishing
  // would add only an identical copy.
  let { version, firstDifference } = find(before);
  const reused = Boolean(version);
  if (!version) {
    // Lambda doesn't document the response when nothing changed since the last version: the
    // returned Version is a hint, verified below. The preconditions refuse if $LATEST changed
    // since it was read.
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
    const published = publishedVersions(aws, functionName);
    const hinted = published.find((entry) => entry.version === hint);
    ({ version, firstDifference } = find([
      ...(hinted ? [hinted] : []),
      ...published.filter((entry) => entry !== hinted),
    ]));
  }
  if (!version) {
    throw new Error(
      `No published version holds this build and configuration${firstDifference ? ` (${firstDifference})` : ''}; live is unchanged.`,
    );
  }
  smokeTest(aws, functionName, version);
  assertLatestUnchanged(aws, functionName, latest, codeSha256, { sameRevision: reused });
  const verifiedAt = now().toISOString();
  // The version that served before this one. A retry that finds its version already on `live`
  // keeps the existing record: the alias's own version is never its rollback target.
  const rollbackTarget =
    version === alias.FunctionVersion
      ? recordedRollback(alias.Description)
      : isVersion(alias.FunctionVersion)
        ? alias.FunctionVersion
        : undefined;
  moveAlias(
    aws,
    functionName,
    version,
    alias.RevisionId,
    `commit ${commit} verified ${verifiedAt}${rollbackTarget ? ` previous ${rollbackTarget}` : ''}`,
  );
  return {
    functionName,
    previous: alias.FunctionVersion,
    version,
    reused: before.some((entry) => entry.version === version),
    rollbackTarget,
    verifiedAt,
  };
}

/**
 * Refuses unless $LATEST still holds the snapshot the promoted version was checked against: no
 * update in progress, and the same code and configuration (H3 review P2). Without a publish, whose
 * precondition covered $LATEST until then, the revision must be unchanged too. After a publish
 * only the content is compared, since Lambda doesn't document whether publishing moves it.
 */
function assertLatestUnchanged(aws, functionName, latest, codeSha256, { sameRevision }) {
  const current = lambda(aws, [
    'get-function-configuration',
    '--function-name',
    functionName,
    '--query',
    query(['CodeSha256', ...CONFIG_FIELDS, 'RevisionId', 'State', 'LastUpdateStatus']),
  ]);
  if (current.State !== 'Active' || current.LastUpdateStatus !== 'Successful') {
    throw new Error(
      '$LATEST is being updated; live is unchanged. Re-run once the update has finished.',
    );
  }
  const fields = differences(current, latest, codeSha256);
  if (sameRevision && current.RevisionId !== latest.RevisionId) fields.push('RevisionId');
  if (fields.length > 0) {
    throw new Error(`$LATEST changed during the deploy (${fields.join(', ')}); live is unchanged.`);
  }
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
 * Moves `live` back to the version the last forward deploy recorded as its predecessor: one that
 * served (H2-03). `version` must name it, so the operator confirms what they expect. It must
 * still share $LATEST's configuration and pass the smoke test again. Anything else, including a
 * second rollback or a target from before a configuration change, is a forward deploy (a revert
 * commit) instead.
 */
export function rollback({ version, stack = DEFAULT_STACK, aws }) {
  if (!isVersion(version)) throw new Error('rollback needs a published version number.');
  const functionName = contactFunction(stack, aws);
  const alias = liveAlias(aws, functionName);
  if (alias.FunctionVersion === version) {
    throw new Error(`${ALIAS} is already on version ${version}; nothing to roll back.`);
  }
  const recorded = recordedRollback(alias.Description);
  if (!recorded) {
    throw new Error(
      `${ALIAS} records no rollback target (it wasn't set by a forward deploy); deploy a fix forward instead.`,
    );
  }
  if (version !== recorded) {
    throw new Error(
      `The recorded rollback target is version ${recorded}, not ${version}; for any other version deploy a fix forward.`,
    );
  }
  if (!publishedVersions(aws, functionName).some((entry) => entry.version === version)) {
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
  // No commit and no predecessor: I1b reports the backend as pending, and a second rollback
  // refuses, until the next forward deploy.
  moveAlias(
    aws,
    functionName,
    version,
    alias.RevisionId,
    `rollback to ${version} from ${alias.FunctionVersion}`,
  );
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
        result.rollbackTarget
          ? `Rollback: node scripts/backend-deploy.mjs rollback ${result.rollbackTarget}${stackArg}`
          : 'Rollback: none recorded; recover with a forward deploy of a revert commit.',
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
