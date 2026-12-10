import { execFileSync, spawnSync } from 'node:child_process';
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
 * Per resource type, what stays fixed while the resource keeps its physical identity (no
 * replacement): whether its Ref does, and which documented Fn::GetAtt attributes do. Only types
 * whose values are known not to change on an in-place update are listed. Custom resources never
 * are: a provider can return different data on update with the same physical ID.
 */
const STABLE_VALUES = {
  'AWS::Lambda::Function': { ref: true, attributes: ['Arn'] },
  'AWS::Lambda::Url': { ref: false, attributes: ['FunctionArn', 'FunctionUrl'] },
  'AWS::Lambda::Alias': { ref: true, attributes: ['AliasArn'] },
  'AWS::CloudFront::Distribution': { ref: true, attributes: ['DomainName', 'Id'] },
};

/**
 * The rows CloudFormation lists only because a value they reference can't be resolved before
 * execution, proven not to change anything. A row qualifies when it is a Modify, not a certain
 * replacement, and every detail is a dynamic re-evaluation of a fixed value of a source that keeps
 * its physical identity:
 *  - a ResourceAttribute detail names `<source>.<attribute>`, and a ResourceReference detail names
 *    `<source>` (its Ref);
 *  - the source's type comes from its row or, with no row, from the reviewed template (the two
 *    must agree), and STABLE_VALUES lists that Ref or attribute as fixed for the type;
 *  - the source has no row (unchanged, which needs the template to confirm it exists), is updated
 *    in place (`Replacement: False`), or is itself proven here, by the same rules (cycles fail).
 * Then the referenced value is the same after execution, so the property, and any conditional
 * replacement it would cause, stays as it is. Anything else is unresolved and is judged by the
 * guard rules.
 */
function provenReevaluations(rows, template) {
  const byId = new Map(rows.map((change) => [change.LogicalResourceId, change]));
  const resources = template?.Resources;
  const sourceType = (id) => {
    const rowType = byId.get(id)?.ResourceType;
    const templateType = resources?.[id]?.Type;
    if (rowType && templateType && rowType !== templateType) return undefined;
    return rowType ?? templateType;
  };
  const proven = new Map();
  const keepsIdentity = (id, visiting) => {
    const change = byId.get(id);
    if (!change) return resources?.[id] !== undefined;
    if (change.Action === 'Modify' && change.Replacement === 'False') return true;
    return isProven(change, visiting);
  };
  const fixedValue = (detail) => {
    const entity = String(detail.CausingEntity ?? '');
    const [source, attribute, ...rest] = entity.split('.');
    if (!source || rest.length) return undefined;
    const stable = STABLE_VALUES[sourceType(source)];
    if (!stable) return undefined;
    if (detail.ChangeSource === 'ResourceAttribute') {
      return attribute !== undefined && stable.attributes.includes(attribute) ? source : undefined;
    }
    if (detail.ChangeSource === 'ResourceReference') {
      return attribute === undefined && stable.ref ? source : undefined;
    }
    return undefined;
  };
  const isProven = (change, visiting = new Set()) => {
    const id = change.LogicalResourceId;
    if (proven.has(id)) return proven.get(id);
    if (visiting.has(id)) return false;
    visiting.add(id);
    const all = details(change);
    const result =
      change.Action === 'Modify' &&
      change.Replacement !== 'True' &&
      all.length > 0 &&
      all.every((detail) => {
        if (detail.Evaluation !== 'Dynamic') return false;
        const source = fixedValue(detail);
        return source !== undefined && source !== id && keepsIdentity(source, visiting);
      });
    visiting.delete(id);
    proven.set(id, result);
    return result;
  };
  return new Set(rows.filter((change) => isProven(change)));
}

/**
 * A bucket row that may change its LifecycleConfiguration, statically or not. It fails closed
 * (ICD-03 follow-ups): `Target`, `Target.Attribute` and `Target.Name` are all optional in the API,
 * so a modify row with no details, a detail without a target or attribute, or a property detail
 * that doesn't name its property, counts too.
 */
const changesLifecycle = (change) => {
  const list = details(change);
  if (change.Action === 'Modify' && list.length === 0) return true;
  return list.some((detail) => {
    const target = detail?.Target;
    if (!target?.Attribute) return true;
    return (
      target.Attribute === 'Properties' &&
      (target.Name === 'LifecycleConfiguration' || !target.Name)
    );
  });
};

/** Resource types whose change alters who may do what, so a pipeline never applies them unasked. */
const GUARDED_TYPES = ['AWS::Lambda::Permission', 'AWS::S3::BucketPolicy', 'AWS::SNS::TopicPolicy'];

/**
 * Decision 5: whether a change set needs the owner's explicit `allow-guarded-changes`. Rows proven
 * to be no-effect re-evaluations never trip. Any other row trips on a removal, a possible
 * replacement (except a conditional one on CDK's metadata row, which always reports Conditional),
 * an IAM, permission or policy type, or any SES identity. An unresolved dynamic row is judged like
 * any other, so a permission or a conditional replacement whose source may change trips.
 */
export function guardChangeSet(changeSet, { template } = {}) {
  const reasons = [];
  const reevaluated = [];
  const rows = resourceChanges(changeSet);
  const proven = provenReevaluations(rows, template);
  for (const change of rows) {
    const label = `${change.Action} ${change.ResourceType} ${change.LogicalResourceId}`;
    if (proven.has(change)) {
      reevaluated.push(label);
      continue;
    }
    const replaces =
      change.Replacement === 'True' ||
      (change.Replacement === 'Conditional' && change.ResourceType !== 'AWS::CDK::Metadata');
    if (
      change.Action === 'Remove' ||
      replaces ||
      change.ResourceType?.startsWith('AWS::IAM::') ||
      GUARDED_TYPES.includes(change.ResourceType) ||
      change.ResourceType === 'AWS::SES::EmailIdentity'
    ) {
      reasons.push(label);
    } else if (change.ResourceType === 'AWS::S3::Bucket' && changesLifecycle(change)) {
      // ICD-03: expiration deletes objects, and the pipeline's synth fixes the retention choice,
      // so a retention change needs the same explicit acknowledgement as a removal.
      reasons.push(label + ' (lifecycle: object expiration may change)');
    }
  }
  return { tripped: reasons.length > 0, reasons, reevaluated };
}

/**
 * A row that changes the resource itself: added, removed, replaced, or modified by a static
 * detail. Add and Remove rows carry no details, so they count by their action alone.
 */
const changesResource = (change) =>
  change.Action === 'Add' ||
  change.Action === 'Remove' ||
  change.Replacement === 'True' ||
  hasStatic(change);

/** Decision 4: a change to the CSP headers policy or the SPA rewrite function, lifecycle included. */
export function siteEdgeChanged(changeSet) {
  return resourceChanges(changeSet).some(
    (change) =>
      changesResource(change) &&
      (change.ResourceType === 'AWS::CloudFront::ResponseHeadersPolicy' ||
        (change.ResourceType === 'AWS::CloudFront::Function' &&
          change.LogicalResourceId?.startsWith('SiteSpaRewrite'))),
  );
}

/**
 * A change to the contact function (construct `Contact`, child `Function`, so a logical ID
 * starting `ContactFunction`), lifecycle included: its $LATEST changes, so backend CD must run.
 * Other functions, such as custom-resource handlers, aren't promoted by backend CD.
 */
export function lambdaChanged(changeSet) {
  return resourceChanges(changeSet).some(
    (change) =>
      change.ResourceType === 'AWS::Lambda::Function' &&
      change.LogicalResourceId?.startsWith('ContactFunction') &&
      changesResource(change),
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

/** CDK's own report that the stack is already up to date. */
const CDK_NO_CHANGES = /\(no changes\)|No changes are to be performed/;

/**
 * Whether preparation positively found nothing to change: CDK said so, or the change set failed
 * because it was empty. A change set that is merely missing is not evidence of either.
 */
export function noChanges({ cdkOutput = '', changeSet }) {
  if (CDK_NO_CHANGES.test(cdkOutput)) return true;
  return changeSet?.Status === 'FAILED' && NO_CHANGES.test(changeSet.StatusReason ?? '');
}

/**
 * What a pipeline prepare produced: `undefined` for a positive no-change result, or the executable
 * change set. `describe` returns the change set or throws. A change set CDK deleted is a no-op only
 * when CDK also reported no changes; any other absence, failure or unavailable status throws.
 */
export function preparedOutcome({ cdkOutput, describe, stack }) {
  let changeSet;
  try {
    changeSet = describe();
  } catch (error) {
    if (/ChangeSetNotFound/.test(String(error.stderr ?? error.message))) {
      if (noChanges({ cdkOutput })) return undefined;
      throw new Error(
        'The prepared change set disappeared without a no-change report from CDK. Prepare again.',
        { cause: error },
      );
    }
    throw error;
  }
  if (noChanges({ cdkOutput, changeSet })) return undefined;
  if (
    changeSet.Status !== 'CREATE_COMPLETE' ||
    changeSet.ExecutionStatus !== 'AVAILABLE' ||
    !changeSet.ChangeSetId
  ) {
    throw new Error('No executable change set was prepared for ' + stack + '.');
  }
  return changeSet;
}

const CHANGE_SET_REF = /^[A-Za-z][-A-Za-z0-9]{0,127}\/[-a-f0-9]{36}$/;

/**
 * The change set's name and unique ID, `<name>/<uuid>`: its ARN without the account, which GitHub
 * masks and would drop from a job output. The execute job rebuilds the ARN with changeSetArn.
 */
export function changeSetRef(arn) {
  const match = /^arn:aws:cloudformation:[a-z0-9-]+:\d{12}:changeSet\/(.+)$/.exec(arn ?? '');
  if (!match || !CHANGE_SET_REF.test(match[1])) {
    throw new Error('Not a CloudFormation change-set ARN.');
  }
  return match[1];
}

/** The full change-set ARN for a `<name>/<uuid>` reference, in the trusted target's account. */
export function changeSetArn(target, ref) {
  if (!CHANGE_SET_REF.test(ref ?? '')) {
    throw new Error('The change-set reference must be <name>/<uuid>.');
  }
  return 'arn:aws:cloudformation:' + target.region + ':' + target.account + ':changeSet/' + ref;
}

/** The pipeline's outputs for one prepared change set (or none). */
export function pipelineOutputs(changeSet, { template } = {}) {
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
  const guard = guardChangeSet(changeSet, { template });
  return {
    outputs: {
      'has-changes': 'true',
      'change-set-ref': changeSetRef(changeSet.ChangeSetId),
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

/** The reviewed template for the stack, from the verified assembly. */
export function reviewedTemplate(assembly, stack) {
  const manifest = JSON.parse(readFileSync(join(assembly, 'manifest.json'), 'utf8'));
  const file = manifest.artifacts?.[stack]?.properties?.templateFile;
  if (!file) throw new Error('The release assembly has no template for ' + stack + '.');
  return JSON.parse(readFileSync(join(assembly, file), 'utf8'));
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
  const { path: assembly } = verifyRelease(directory, target);
  const template = reviewedTemplate(assembly, target.stack);

  const cli = env.PORTFOLIO_CDK_CLI;
  if (!cli || !isAbsolute(cli))
    throw new Error(
      'Set PORTFOLIO_CDK_CLI to the absolute path of the standalone CDK CLI entry point.',
    );
  // CDK writes most of its report, the no-change line included, to stderr: keep both streams.
  const runCdk = (args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
    if (result.error || result.status !== 0) {
      throw Object.assign(new Error('CDK exited with ' + result.status), { output });
    }
    return { stdout: result.stdout, output };
  };
  if (runCdk(['--version']).stdout.trim().split(/\s+/)[0] !== CDK_CLI_VERSION) {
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
    ).output;
  } catch (error) {
    const diagnostic = error.output ?? error.message;
    if (context === 'pipeline' && noChanges({ cdkOutput: diagnostic })) return none();
    console.error(hide(diagnostic));
    console.error('CDK did not prepare the release change set.');
    process.exitCode = 1;
    return;
  } finally {
    staged.cleanup();
  }

  const changeSet = preparedOutcome({
    cdkOutput,
    stack: target.stack,
    describe: () =>
      JSON.parse(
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
            '{ChangeSetId:ChangeSetId,Status:Status,ExecutionStatus:ExecutionStatus,StatusReason:StatusReason,Changes:Changes}',
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        ),
      ),
  });
  if (!changeSet) {
    if (context === 'pipeline') return none();
    console.log('No changes to prepare.');
    return;
  }
  console.log('Prepared change set: ' + changeSet.ChangeSetId);
  console.log('Commit ' + commit + ' · Run ' + run + ' · Assembly SHA-256 ' + digest);
  if (context === 'pipeline') {
    report(env, pipelineOutputs(changeSet, { template }));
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

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

/**
 * `guard <describe-change-set.json> [template.json]`: replays the guard on a saved change set, with
 * no AWS call. Without the template, a re-evaluation whose source has no row can't be proven.
 */
export function guardCli(path, { templatePath, log = console.log } = {}) {
  const { tripped, reasons, reevaluated } = guardChangeSet(read(path), {
    template: templatePath ? read(templatePath) : undefined,
  });
  log('Guard: ' + (tripped ? 'tripped' : 'clean'));
  for (const reason of reasons) log('- trips: ' + reason);
  for (const row of reevaluated) log('- re-evaluated only: ' + row);
  return tripped ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [first, ...rest] = process.argv.slice(2);
    if (first === 'guard') process.exitCode = guardCli(rest[0], { templatePath: rest[1] });
    else prepare(first, ...rest);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
