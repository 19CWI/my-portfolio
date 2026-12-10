import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyRelease } from './release-assembly.mjs';

export const CDK_CLI_VERSION = '2.1149.0';

export function releaseParameters(env) {
  const required = (name) => {
    const value = env[name]?.trim();
    if (!value) throw new Error('Set ' + name + ' explicitly before preparing the release.');
    return value;
  };
  const flag = (name) => {
    const value = required(name);
    if (value !== 'true' && value !== 'false') throw new Error(name + ' must be true or false.');
    return value;
  };
  const parameters = {
    OwnerEmail: required('OWNER_EMAIL'),
    SenderEmail: required('SENDER_EMAIL'),
    CreateOwnerSesIdentity: flag('CREATE_OWNER_SES_IDENTITY'),
    CreateSenderSesIdentity: flag('CREATE_SENDER_SES_IDENTITY'),
  };
  if (
    parameters.OwnerEmail.toLowerCase() === parameters.SenderEmail.toLowerCase() &&
    parameters.CreateOwnerSesIdentity === 'true' &&
    parameters.CreateSenderSesIdentity === 'true'
  ) {
    throw new Error(
      'OWNER_EMAIL and SENDER_EMAIL are the same address; set CREATE_SENDER_SES_IDENTITY=false so the identity is created once.',
    );
  }
  return parameters;
}

/** Loads the root .env (shell values take precedence), as release preparation always has. */
export function loadOperatorEnv() {
  const envFile = fileURLToPath(new URL('../.env', import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

/** The release target: stack, account, region and bootstrap qualifier for this operator session. */
export function releaseTarget(env, { commit, run, digest }) {
  const validation = env.PORTFOLIO_VALIDATION === 'true';
  const target = {
    repository: env.PORTFOLIO_REPOSITORY || '19CWI/my-portfolio',
    commit,
    run,
    digest,
    stack: validation ? 'PortfolioSecurityValidationStack' : 'PortfolioStack',
    account: env.PORTFOLIO_AWS_ACCOUNT || env.CDK_DEFAULT_ACCOUNT,
    region: env.CDK_DEFAULT_REGION || 'us-east-1',
    qualifier: env.PORTFOLIO_BOOTSTRAP_QUALIFIER || (validation ? 'portval' : 'portfolio'),
  };
  if (!/^[0-9]{12}$/.test(target.account ?? '') || target.account === '000000000000') {
    throw new Error('Set PORTFOLIO_AWS_ACCOUNT to the independently verified AWS account ID.');
  }
  return target;
}

export function inspectChangeSet(changeSet) {
  return (changeSet.Changes ?? [])
    .map(({ ResourceChange }) => ResourceChange)
    .filter(
      (change) =>
        change?.ResourceType === 'AWS::SES::EmailIdentity' &&
        (change.Action === 'Remove' || ['True', 'Conditional'].includes(change.Replacement)),
    )
    .map((change) => change.LogicalResourceId);
}

const resourceChanges = (changeSet) =>
  (changeSet?.Changes ?? []).map(({ ResourceChange }) => ResourceChange).filter(Boolean);
const details = (change) => (Array.isArray(change.Details) ? change.Details : []);
const hasStatic = (change) => details(change).some((detail) => detail.Evaluation === 'Static');

/**
 * A row CloudFormation lists only because something it references may change: a Modify, not a
 * replacement, whose every detail is a dynamic ResourceAttribute re-evaluation.
 */
function reevaluatedOnly(change) {
  const all = details(change);
  return (
    change.Action === 'Modify' &&
    change.Replacement !== 'True' &&
    all.length > 0 &&
    all.every(
      (detail) => detail.ChangeSource === 'ResourceAttribute' && detail.Evaluation === 'Dynamic',
    )
  );
}

/** Resource types whose change alters who may do what, so a pipeline never applies them unasked. */
const GUARDED_TYPES = ['AWS::Lambda::Permission', 'AWS::S3::BucketPolicy', 'AWS::SNS::TopicPolicy'];

/**
 * Decision 5: whether a change set needs the owner's explicit `allow-guarded-changes`. Re-evaluated
 * rows never trip. Any other row trips on a removal, a possible replacement (except CDK's metadata
 * row, which always reports Conditional), an IAM, permission or policy type, or any SES identity.
 */
export function guardChangeSet(changeSet) {
  const reasons = [];
  const reevaluated = [];
  for (const change of resourceChanges(changeSet)) {
    const label = `${change.Action} ${change.ResourceType} ${change.LogicalResourceId}`;
    if (reevaluatedOnly(change)) {
      reevaluated.push(label);
      continue;
    }
    const replaces =
      ['True', 'Conditional'].includes(change.Replacement) &&
      change.ResourceType !== 'AWS::CDK::Metadata';
    if (
      change.Action === 'Remove' ||
      replaces ||
      change.ResourceType?.startsWith('AWS::IAM::') ||
      GUARDED_TYPES.includes(change.ResourceType) ||
      change.ResourceType === 'AWS::SES::EmailIdentity'
    ) {
      reasons.push(label);
    }
  }
  return { tripped: reasons.length > 0, reasons, reevaluated };
}

/** Decision 4: a static change to the CSP headers policy or the SPA rewrite function. */
export function siteEdgeChanged(changeSet) {
  return resourceChanges(changeSet).some(
    (change) =>
      hasStatic(change) &&
      (change.ResourceType === 'AWS::CloudFront::ResponseHeadersPolicy' ||
        (change.ResourceType === 'AWS::CloudFront::Function' &&
          change.LogicalResourceId?.startsWith('SiteSpaRewrite'))),
  );
}

/** A static Modify of a Lambda function: $LATEST changes, so backend CD must promote it. */
export function lambdaChanged(changeSet) {
  return resourceChanges(changeSet).some(
    (change) =>
      change.Action === 'Modify' &&
      change.ResourceType === 'AWS::Lambda::Function' &&
      hasStatic(change),
  );
}

const PIPELINE_WORKFLOW = '/.github/workflows/cd-infra.yml@refs/heads/main';

/**
 * Who is preparing: an operator outside GitHub, or cd-infra on main with the explicit pipeline flag.
 * Anything else in GitHub Actions is refused.
 */
export function prepareContext(env) {
  if (env.GITHUB_ACTIONS !== 'true') return 'operator';
  if (
    env.PORTFOLIO_PIPELINE_PREPARE === 'true' &&
    typeof env.GITHUB_WORKFLOW_REF === 'string' &&
    env.GITHUB_WORKFLOW_REF.endsWith(PIPELINE_WORKFLOW)
  ) {
    return 'pipeline';
  }
  throw new Error('Use an AWS operator session to prepare releases.');
}

/**
 * CDK's prepare arguments. The pipeline passes no parameters, so CDK's default
 * --previous-parameters keeps the owner and sender values and both SES decisions.
 */
export function cdkPrepareArgs({ app, stack, name, parameters }) {
  return [
    '--app',
    app,
    'deploy',
    stack,
    '--method',
    'prepare-change-set',
    '--change-set-name',
    name,
    '--require-approval',
    'never',
    ...Object.entries(parameters).flatMap(([key, value]) => [
      '--parameters',
      stack + ':' + key + '=' + value,
    ]),
  ];
}

const NO_CHANGES = /didn't contain changes|No updates are to be performed/;

/**
 * Whether preparation found nothing to change: CDK reported no changes, or the change set failed
 * because it was empty, or CDK removed the empty change set before it could be described.
 */
export function noChanges({ cdkOutput = '', changeSet, missing = false }) {
  if (missing || /\(no changes\)|No changes/.test(cdkOutput)) return true;
  return changeSet?.Status === 'FAILED' && NO_CHANGES.test(changeSet.StatusReason ?? '');
}

/** The pipeline's outputs for one prepared change set (or none). */
export function pipelineOutputs(changeSet) {
  if (!changeSet) {
    return {
      outputs: {
        'has-changes': 'false',
        guard: 'clean',
        'lambda-changed': 'false',
        'site-edge-changed': 'false',
      },
      summary: ['No changes to prepare: nothing to execute.'],
    };
  }
  const guard = guardChangeSet(changeSet);
  return {
    outputs: {
      'has-changes': 'true',
      'change-set-arn': changeSet.ChangeSetId,
      guard: guard.tripped ? 'tripped' : 'clean',
      'lambda-changed': String(lambdaChanged(changeSet)),
      'site-edge-changed': String(siteEdgeChanged(changeSet)),
    },
    summary: [
      `Guard: ${guard.tripped ? 'tripped' : 'clean'}`,
      ...guard.reasons.map((reason) => `- trips: ${reason}`),
      ...guard.reevaluated.map((row) => `- re-evaluated only: ${row}`),
    ],
  };
}

/**
 * Verifies the downloaded release, then copies it to a temporary directory and verifies the copy.
 * CDK writes into the assembly it deploys (for example, zipped assets under .cache), so it gets
 * the copy. The download stays byte-identical for review and for later attempts.
 */
export function stageAssembly(directory, expected) {
  verifyRelease(directory, expected);
  const work = mkdtempSync(join(tmpdir(), 'portfolio-release-'));
  try {
    cpSync(directory, work, { recursive: true });
    const { path } = verifyRelease(work, expected);
    return { path, cleanup: () => rmSync(work, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

export function requirePrepareSession(identity, target) {
  const role = 'portfolio-' + target.qualifier + '-prepare-' + target.region;
  const prefix = 'arn:aws:sts::' + target.account + ':assumed-role/' + role + '/';
  if (identity.Account !== target.account || !identity.Arn?.startsWith(prefix)) {
    throw new Error('Assume the dedicated portfolio prepare role in the target AWS account first.');
  }
}

/** Appends name=value lines to $GITHUB_OUTPUT and lines to $GITHUB_STEP_SUMMARY. */
function report(env, { outputs, summary }) {
  if (!env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required in pipeline mode.');
  appendFileSync(
    env.GITHUB_OUTPUT,
    Object.entries(outputs)
      .map(([key, value]) => key + '=' + value + '\n')
      .join(''),
  );
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
}

function prepare(directory, commit, run, digest) {
  const context = prepareContext(process.env);
  if (
    !directory ||
    !/^[a-f0-9]{40}$/.test(commit ?? '') ||
    !/^\d+$/.test(run ?? '') ||
    !/^[a-f0-9]{64}$/.test(digest ?? '')
  ) {
    throw new Error(
      'Usage: pnpm release:prepare <release-directory> <commit> <run-id> <assembly-sha256>',
    );
  }
  // The pipeline never reads a .env file or takes parameter values: CDK keeps the previous ones.
  if (context === 'operator') loadOperatorEnv();
  const env = process.env;
  const target = releaseTarget(env, { commit, run, digest });
  const parameters = context === 'operator' ? releaseParameters(env) : {};
  const hide = (text) =>
    [parameters.OwnerEmail, parameters.SenderEmail]
      .filter(Boolean)
      .reduce((out, value) => out.replaceAll(value, '<email>'), text);
  verifyRelease(directory, target);

  const cli = env.PORTFOLIO_CDK_CLI;
  if (!cli || !isAbsolute(cli))
    throw new Error(
      'Set PORTFOLIO_CDK_CLI to the absolute path of the standalone CDK CLI entry point.',
    );
  const runCdk = (args) =>
    execFileSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  if (runCdk(['--version']).trim().split(/\s+/)[0] !== CDK_CLI_VERSION) {
    throw new Error('Release preparation requires the reviewed CDK CLI ' + CDK_CLI_VERSION + '.');
  }
  const session = execFileSync('aws', ['sts', 'get-caller-identity', '--output', 'json'], {
    encoding: 'utf8',
  });
  requirePrepareSession(JSON.parse(session), target);
  const name = 'portfolio-' + commit.slice(0, 12) + '-' + run + '-' + randomUUID().slice(0, 8);
  const none = () => {
    report(env, pipelineOutputs(undefined));
    console.log('No changes to prepare.');
  };
  const staged = stageAssembly(directory, target);
  let cdkOutput = '';
  try {
    cdkOutput = runCdk(
      cdkPrepareArgs({ app: resolve(staged.path), stack: target.stack, name, parameters }),
    );
  } catch (error) {
    const diagnostic = [error.stdout, error.stderr].filter(Boolean).join('\n');
    if (context === 'pipeline' && noChanges({ cdkOutput: diagnostic })) return none();
    console.error(hide(diagnostic));
    console.error('CDK did not prepare the release change set.');
    process.exitCode = 1;
    return;
  } finally {
    staged.cleanup();
  }

  let changeSet;
  try {
    changeSet = JSON.parse(
      execFileSync(
        'aws',
        [
          'cloudformation',
          'describe-change-set',
          '--stack-name',
          target.stack,
          '--change-set-name',
          name,
          '--region',
          target.region,
          '--output',
          'json',
          '--query',
          '{ChangeSetId:ChangeSetId,Status:Status,StatusReason:StatusReason,Changes:Changes}',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    );
  } catch (error) {
    // CDK deletes a change set that holds no changes, so it can no longer be described.
    if (context === 'pipeline' && /ChangeSetNotFound/.test(String(error.stderr))) return none();
    throw error;
  }
  if (context === 'pipeline' && noChanges({ cdkOutput, changeSet })) return none();
  if (changeSet.Status !== 'CREATE_COMPLETE' || !changeSet.ChangeSetId) {
    throw new Error('No executable change set was prepared for ' + target.stack + '.');
  }
  console.log('Prepared change set: ' + changeSet.ChangeSetId);
  console.log('Commit ' + commit + ' · Run ' + run + ' · Assembly SHA-256 ' + digest);
  if (context === 'pipeline') {
    report(env, pipelineOutputs(changeSet));
    return;
  }
  const identities = inspectChangeSet(changeSet);
  if (identities.length) {
    console.error(
      'Approval required before executing this change set. It removes or replaces SES identities: ' +
        identities.join(', '),
    );
    process.exitCode = 2;
  }
}

/** `guard <describe-change-set.json>`: replays the guard on a saved change set, with no AWS call. */
export function guardCli(path, { log = console.log } = {}) {
  const { tripped, reasons, reevaluated } = guardChangeSet(JSON.parse(readFileSync(path, 'utf8')));
  log('Guard: ' + (tripped ? 'tripped' : 'clean'));
  for (const reason of reasons) log('- trips: ' + reason);
  for (const row of reevaluated) log('- re-evaluated only: ' + row);
  return tripped ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [first, ...rest] = process.argv.slice(2);
    if (first === 'guard') process.exitCode = guardCli(rest[0]);
    else prepare(first, ...rest);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
