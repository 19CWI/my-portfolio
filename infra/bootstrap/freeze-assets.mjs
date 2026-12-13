// Freezes or reopens publication: a parameter-only PortfolioToolkit update (FreezeAssets=true or
// false) through the toolkit review flow, automated. Node built-ins only.
//
//   node infra/bootstrap/freeze-assets.mjs true|false [--profile admin] [--region us-east-1]
//
// It refuses unless the toolkit is settled, the value differs and no toolkit change set is
// waiting. It then creates its own uniquely named change set on the stack's previous template,
// with FreezeAssets as the only value and every other parameter's previous value. It gates the
// change set: the same stack ID, a proposed template equal to the deployed one, FreezeAssets as
// the only change and one in-place Modify of StagingBucketPolicy, nothing else. It executes only
// after the operator types `execute`, and deletes the change set on every other stop. It never
// prints an ARN or an account ID. Exit codes: 0 done, 1 refused or stopped, 2 usage.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const STACK = 'PortfolioToolkit';
const EXPECTED_ROW = 'Modify StagingBucketPolicy AWS::S3::BucketPolicy Replacement=False';
const PARAMETER_KEY = /^[A-Za-z0-9]{1,255}$/;
/** Change-set states that block a new freeze: still being created, ready, or executing. */
const BLOCKING_STATUS = ['CREATE_PENDING', 'CREATE_IN_PROGRESS'];
const BLOCKING_EXECUTION = ['AVAILABLE', 'EXECUTE_IN_PROGRESS'];
const USAGE =
  'Usage: node infra/bootstrap/freeze-assets.mjs true|false [--profile admin] [--region us-east-1]';

/** Masks ARNs and 12-digit numbers (account IDs) in text that may come from AWS. */
export const redact = (text) =>
  String(text)
    .replace(/arn:aws[a-z-]*:[^\s"',\]]*/g, '<arn>')
    .replace(/\d{12}/g, '<account>');

/** Parses `true|false [--profile <p>] [--region <r>]`, or undefined. */
export function cliOptions(argv) {
  const options = { want: undefined, profile: 'admin', region: 'us-east-1' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--profile' || arg === '--region') {
      const value = argv[(index += 1)];
      if (!value || value.startsWith('--')) return undefined;
      options[arg.slice(2)] = value;
    } else if ((arg === 'true' || arg === 'false') && options.want === undefined) {
      options.want = arg;
    } else {
      return undefined;
    }
  }
  return options.want ? options : undefined;
}

/**
 * A unique change-set name this run owns: `freeze-assets-<want>-<UTC yyyymmdd-HHMMss>-<6 hex>`.
 * CloudFormation names match `[a-zA-Z][-a-zA-Z0-9]*`, at most 128 characters. The hyphen in the
 * stamp keeps it from reading as a 12-digit account ID, which output masking would hide.
 */
export function changeSetName(want, now = new Date(), hex = randomBytes(3).toString('hex')) {
  const digits = now.toISOString().replace(/\D/g, '');
  return `freeze-assets-${want}-${digits.slice(0, 8)}-${digits.slice(8, 14)}-${hex}`;
}

/** A template from `get-template`'s TemplateBody: a JSON string or an already-parsed object. */
export function decodeTemplate(body) {
  if (body === undefined || body === null) throw new Error('The response has no template.');
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('The template is not JSON.');
  }
}

/**
 * The gate: the described change set is the one this run created (its ChangeSetId is the create
 * response's Id), on the toolkit stack (its StackId equals the create response's, the preflight
 * read's and the re-read's), ready to execute, on a proposed template structurally equal to the
 * deployed one, changes exactly FreezeAssets to `want` and holds exactly one row, an in-place
 * Modify of StagingBucketPolicy. Returns the lines to print and whether it passed. Only
 * FreezeAssets' value is printed; another changed parameter shows as `<changed>`, since values may
 * be ARNs or addresses.
 */
export function freezeGate({
  changeSet,
  stack,
  created,
  preflightStackId,
  want,
  deployedTemplate,
  proposedTemplate,
}) {
  const now = Object.fromEntries(
    (stack?.Parameters ?? []).map((parameter) => [
      parameter.ParameterKey,
      parameter.ParameterValue,
    ]),
  );
  const changed = (changeSet.Parameters ?? [])
    .filter((parameter) => now[parameter.ParameterKey] !== parameter.ParameterValue)
    .map(({ ParameterKey: key, ParameterValue: value }) =>
      key === 'FreezeAssets' ? `${key}=${value}` : `${key}=<changed>`,
    );
  const rows = (changeSet.Changes ?? []).map(({ ResourceChange: change = {} }) =>
    [
      change.Action,
      change.LogicalResourceId,
      change.ResourceType,
      'Replacement=' + (change.Replacement ?? ''),
    ].join(' '),
  );
  const sameChangeSet =
    typeof created?.Id === 'string' && created.Id !== '' && changeSet.ChangeSetId === created.Id;
  const stackIds = [changeSet.StackId, created?.StackId, preflightStackId, stack?.StackId];
  const sameStack =
    typeof stackIds[0] === 'string' &&
    stackIds[0] !== '' &&
    stackIds.every((id) => id === stackIds[0]);
  const sameTemplate =
    deployedTemplate !== undefined && isDeepStrictEqual(deployedTemplate, proposedTemplate);
  const lines = [
    ['change set', changeSet.StackName, changeSet.Status, changeSet.ExecutionStatus].join(' '),
    'change set id: ' + (sameChangeSet ? 'same' : 'DIFFERENT'),
    'stack id: ' + (sameStack ? 'same' : 'DIFFERENT'),
    'template: ' + (sameTemplate ? 'unchanged' : 'CHANGED'),
    'params changed: ' + (changed.join(' ') || 'none'),
    ...rows.map((row) => 'row ' + row),
  ].map(redact);
  const ok =
    changeSet.StackName === STACK &&
    sameChangeSet &&
    sameStack &&
    sameTemplate &&
    changeSet.Status === 'CREATE_COMPLETE' &&
    changeSet.ExecutionStatus === 'AVAILABLE' &&
    !changeSet.NextToken &&
    changed.length === 1 &&
    changed[0] === `FreezeAssets=${want}` &&
    rows.length === 1 &&
    rows[0] === EXPECTED_ROW;
  return { ok, lines };
}

class Stop extends Error {}

const awsOutput = (error) => redact(`${error.stdout ?? ''}${error.stderr ?? ''}`).trim();
const freezeValue = (parameters) =>
  parameters?.find((parameter) => parameter.ParameterKey === 'FreezeAssets')?.ParameterValue;
/** A settled, successful stack status: `*_COMPLETE` and no rollback. */
const settled = (status) =>
  typeof status === 'string' && status.endsWith('_COMPLETE') && !status.includes('ROLLBACK');
/** What a failed delete says about the change set, from the service's own error. */
const outcome = (error) =>
  /ChangeSetNotFound|does not exist/.test(error.detail ?? '') ? 'not found' : 'failed';

export async function main(argv, { aws, prompt, log = console.log }) {
  const options = cliOptions(argv);
  if (!options) {
    log(USAGE);
    return 2;
  }
  const { want } = options;
  const scope = ['--profile', options.profile, '--region', options.region];
  /** Any non-zero exit is a stop, never output to parse. */
  const call = (args) => {
    try {
      return aws([...args, ...scope]);
    } catch (error) {
      const what = args[1] === 'wait' ? `wait ${args[2]}` : args[1];
      const detail = awsOutput(error);
      const stop = new Stop(`aws ${what} failed` + (detail ? `: ${detail}` : ''));
      stop.detail = detail;
      throw stop;
    }
  };
  const json = (args) => {
    const text = call([...args, '--output', 'json']);
    try {
      return JSON.parse(text);
    } catch {
      throw new Stop(`aws ${args[1]} returned invalid JSON`);
    }
  };
  const stack = () =>
    json([
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      STACK,
      '--query',
      'Stacks[0].{StackId:StackId,StackStatus:StackStatus,Parameters:Parameters}',
    ]);
  /** The deployed template, or with `target` (the change set's ARN) its proposed one. */
  const template = (target = ['--stack-name', STACK]) => {
    try {
      return decodeTemplate(
        json([
          'cloudformation',
          'get-template',
          ...target,
          '--template-stage',
          'Original',
          '--query',
          'TemplateBody',
        ]),
      );
    } catch (error) {
      throw error instanceof Stop ? error : new Stop(error.message);
    }
  };

  // From the create call on, this run owns the change set: by the ARN the create call returned,
  // or, while the create call's outcome is unknown, by the generated name on the toolkit stack.
  // Every exit that doesn't execute it deletes it. After the execute call it is left alone: it may
  // have started even if the call failed.
  let name;
  let arn;
  let executeCalled = false;
  const owned = () =>
    arn ? ['--change-set-name', arn] : ['--change-set-name', name, '--stack-name', STACK];
  const remove = () => call(['cloudformation', 'delete-change-set', ...owned()]);
  const removeChangeSet = () => {
    if ((!arn && !name) || executeCalled) return;
    let failure;
    try {
      remove();
      log('Change set deleted.');
      return;
    } catch (error) {
      failure = error;
    }
    // Still being created: wait once for creation to end (its own failure doesn't matter), then
    // try one more delete. Bounded, and only ever the owned change set.
    if (outcome(failure) === 'failed' && /InvalidChangeSetStatus/.test(failure.detail ?? '')) {
      try {
        call(['cloudformation', 'wait', 'change-set-create-complete', ...owned()]);
      } catch {
        // The retry below reports what the service says.
      }
      try {
        remove();
        log('Change set deleted.');
        return;
      } catch (error) {
        failure = error;
      }
    }
    if (outcome(failure) === 'not found') log('No change set to delete.');
    else log('STOP: could not delete the change set: ' + redact(failure.message));
  };
  try {
    // 1. Preflight.
    const before = stack();
    const current = freezeValue(before.Parameters);
    log(`${STACK}: ${before.StackStatus}, FreezeAssets=${current}, target ${want}`);
    if (!settled(before.StackStatus)) {
      throw new Stop('the toolkit is not in a settled, successful state');
    }
    if (current === want) throw new Stop(`FreezeAssets is already ${want}`);
    const summaries = json([
      'cloudformation',
      'list-change-sets',
      '--stack-name',
      STACK,
      '--query',
      'Summaries',
    ]);
    // Any toolkit change set still being created, ready or executing blocks this one.
    for (const summary of Array.isArray(summaries) ? summaries : []) {
      const condition = BLOCKING_STATUS.includes(summary?.Status)
        ? summary.Status
        : BLOCKING_EXECUTION.includes(summary?.ExecutionStatus)
          ? summary.ExecutionStatus
          : undefined;
      if (condition) throw new Stop(`a toolkit change set is ${condition}`);
    }
    if (!Array.isArray(summaries)) throw new Stop('aws list-change-sets returned no list');
    const keys = (before.Parameters ?? []).map((parameter) => parameter.ParameterKey);
    if (!keys.includes('FreezeAssets') || !keys.every((key) => PARAMETER_KEY.test(key))) {
      throw new Stop('unexpected toolkit parameter keys');
    }
    const deployedTemplate = template();
    if (!deployedTemplate?.Resources?.WorkloadBoundary) {
      throw new Stop('Expected the PortfolioToolkit template (no WorkloadBoundary).');
    }

    // 2. The change set, on the previous template: only FreezeAssets carries a value.
    name = changeSetName(want);
    log(`Change set ${name}`);
    const create = [
      'cloudformation',
      'create-change-set',
      ...owned(),
      '--change-set-type',
      'UPDATE',
      '--use-previous-template',
      '--capabilities',
      'CAPABILITY_NAMED_IAM',
      '--output',
      'json',
      // Shorthand, one list item per argument: no quoting, so nothing differs on Windows.
      '--parameters',
      ...keys.map((key) =>
        key === 'FreezeAssets'
          ? `ParameterKey=FreezeAssets,ParameterValue=${want}`
          : `ParameterKey=${key},UsePreviousValue=true`,
      ),
    ];
    let created;
    try {
      created = JSON.parse(call(create));
    } catch (error) {
      // A set that already had this name isn't this run's: never delete it.
      if (/AlreadyExists/.test(error.detail ?? '')) name = undefined;
      throw error instanceof Stop ? error : new Stop('aws create-change-set returned invalid JSON');
    }
    // Bind to the ARN CloudFormation issued for this name; otherwise the outcome is unknown and
    // cleanup stays by name.
    const issued = new RegExp(
      String.raw`^arn:aws[a-z-]*:cloudformation:[a-z0-9-]+:\d{12}:changeSet/${name}/[-0-9a-f]+$`,
    );
    if (
      typeof created?.Id !== 'string' ||
      !issued.test(created.Id) ||
      typeof created.StackId !== 'string'
    ) {
      throw new Stop('aws create-change-set returned no usable change-set ID');
    }
    arn = created.Id;
    call(['cloudformation', 'wait', 'change-set-create-complete', ...owned()]);

    // 3. The gate.
    const changeSet = json(['cloudformation', 'describe-change-set', ...owned()]);
    const gate = freezeGate({
      changeSet,
      stack: stack(),
      created,
      preflightStackId: before.StackId,
      want,
      deployedTemplate,
      proposedTemplate: template(owned()),
    });
    for (const line of gate.lines) log(line);
    log(gate.ok ? 'GATE: ok' : 'GATE: UNEXPECTED');
    if (!gate.ok) throw new Stop('unexpected change set (not executed)');

    // 4. Confirmation, then execution.
    const answer = await prompt(`Type 'execute' to set FreezeAssets=${want}: `);
    if (String(answer ?? '').trim() !== 'execute') throw new Stop('not confirmed');
    executeCalled = true;
    call(['cloudformation', 'execute-change-set', ...owned()]);
    call(['cloudformation', 'wait', 'stack-update-complete', '--stack-name', STACK]);
    const after = stack();
    log(`${STACK}: ${after.StackStatus}, FreezeAssets=${freezeValue(after.Parameters)}`);
    return after.StackStatus === 'UPDATE_COMPLETE' && freezeValue(after.Parameters) === want
      ? 0
      : 1;
  } catch (error) {
    // The original error is reported first; the cleanup's own failure only adds a line.
    if (error instanceof Stop) log('STOP: ' + error.message);
    removeChangeSet();
    if (!(error instanceof Stop)) throw error;
    return 1;
  }
}

const runAws = (args) =>
  execFileSync('aws', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AWS_PAGER: '' },
  });

/**
 * Asks once on a terminal. Closed input (EOF) and Ctrl-C reject with a Stop, so `main` deletes
 * the change set and exits 1: readline's own question() never settles when its input closes.
 */
export async function ask(question, { input = process.stdin, output = process.stdout } = {}) {
  const readline = createInterface({ input, output });
  const abandoned = new Promise((_, reject) => {
    readline.once('close', () => reject(new Stop('no answer at the prompt (input closed)')));
    readline.once('SIGINT', () => reject(new Stop('interrupted at the prompt')));
  });
  abandoned.catch(() => {});
  try {
    return await Promise.race([readline.question(question), abandoned]);
  } finally {
    readline.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2), { aws: runAws, prompt: ask })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(redact(error.message));
      process.exitCode = 1;
    });
}
