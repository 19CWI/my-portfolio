// Freezes or reopens publication: a parameter-only PortfolioToolkit update (FreezeAssets=true or
// false) through the toolkit review flow, automated. Node built-ins only.
//
//   node infra/bootstrap/freeze-assets.mjs true|false [--profile admin] [--region us-east-1]
//
// It reuses the live toolkit template, so only the parameter changes. It refuses unless the
// toolkit is settled, the value differs and no toolkit change set is waiting; then it creates the
// change set, gates it (FreezeAssets plus one in-place Modify of StagingBucketPolicy, nothing
// else), and executes it only after the operator types `execute`. It never prints an ARN or an
// account ID. Exit codes: 0 done, 1 refused or stopped, 2 usage.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

export const STACK = 'PortfolioToolkit';
/** CloudFormation's limit for a template passed inline, which `deploy` does without a bucket. */
export const MAX_TEMPLATE_BYTES = 51200;
const EXPECTED_ROW = 'Modify StagingBucketPolicy AWS::S3::BucketPolicy Replacement=False';
const USAGE =
  'Usage: node infra/bootstrap/freeze-assets.mjs true|false [--profile admin] [--region us-east-1]';

/** Masks ARNs and 12-digit numbers (account IDs) in text that may come from AWS. */
export const redact = (text) =>
  String(text)
    .replace(/arn:aws[a-z-]*:[^\s"',]*/g, '<arn>')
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
 * The live toolkit template, compacted: `get-template`'s TemplateBody is a JSON string or an
 * already-parsed object. Throws unless it is the toolkit template and fits inline.
 */
export function decodeTemplate(body) {
  let template = body;
  if (typeof body === 'string') {
    try {
      template = JSON.parse(body);
    } catch {
      throw new Error('The live template is not JSON.');
    }
  }
  if (!template?.Resources?.WorkloadBoundary) {
    throw new Error('Expected the PortfolioToolkit template (no WorkloadBoundary).');
  }
  const compact = JSON.stringify(template);
  if (Buffer.byteLength(compact) > MAX_TEMPLATE_BYTES) {
    throw new Error('The live template exceeds 51,200 bytes.');
  }
  return compact;
}

/** The distinct change-set ARNs in `aws cloudformation deploy` output. */
export const changeSetArns = (output) => [
  ...new Set(String(output).match(/arn:aws[a-z-]*:cloudformation:[^\s:]+:\d{12}:changeSet\/\S+/g)),
];

/**
 * The gate: the change set is the toolkit's, ready to execute, changes exactly FreezeAssets to
 * `want` and holds exactly one row, an in-place Modify of StagingBucketPolicy. Returns the lines
 * to print and whether it passed. Only FreezeAssets' value is printed; another changed parameter
 * shows as `<changed>`, since values may be ARNs or addresses.
 */
export function freezeGate(changeSet, currentParameters, want) {
  const now = Object.fromEntries(
    (currentParameters ?? []).map((parameter) => [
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
  const lines = [
    ['change set', changeSet.StackName, changeSet.Status, changeSet.ExecutionStatus].join(' '),
    'params changed: ' + (changed.join(' ') || 'none'),
    ...rows.map((row) => 'row ' + row),
  ].map(redact);
  const ok =
    changeSet.StackName === STACK &&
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

export async function main(
  argv,
  {
    aws,
    prompt,
    log = console.log,
    workDir = join(homedir(), 'portfolio-releases', 'toolkit-freeze'),
  },
) {
  const options = cliOptions(argv);
  if (!options) {
    log(USAGE);
    return 2;
  }
  const { want } = options;
  const scope = ['--profile', options.profile, '--region', options.region];
  const call = (args, what = args[1]) => {
    try {
      return aws([...args, ...scope]);
    } catch (error) {
      const detail = awsOutput(error);
      throw new Stop(`aws ${what} failed` + (detail ? `: ${detail}` : ''));
    }
  };
  const json = (args) => JSON.parse(call([...args, '--output', 'json']));
  const stack = () =>
    json([
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      STACK,
      '--query',
      'Stacks[0].{StackStatus:StackStatus,Parameters:Parameters}',
    ]);

  // Once the change set exists, every exit that doesn't execute it deletes it. After the execute
  // call it is left alone: it may have started even if the call failed.
  let arn;
  let executeCalled = false;
  const removeChangeSet = () => {
    if (!arn || executeCalled) return;
    try {
      call(['cloudformation', 'delete-change-set', '--change-set-name', arn]);
      log('Change set deleted.');
    } catch (error) {
      log('STOP: could not delete the change set: ' + redact(error.message));
    }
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
    if (summaries.some((summary) => summary.ExecutionStatus === 'AVAILABLE')) {
      throw new Stop('a toolkit change set is already AVAILABLE');
    }

    // 2. The live template, compacted, in the private work folder.
    let compact;
    try {
      compact = decodeTemplate(
        json([
          'cloudformation',
          'get-template',
          '--stack-name',
          STACK,
          '--template-stage',
          'Original',
          '--query',
          'TemplateBody',
        ]),
      );
    } catch (error) {
      throw error instanceof Stop ? error : new Stop(error.message);
    }
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    const templateFile = join(workDir, 'toolkit-freeze-live.json');
    writeFileSync(templateFile, compact, { mode: 0o600 });

    // 3. The change set, not executed.
    let output;
    try {
      output = aws([
        'cloudformation',
        'deploy',
        '--stack-name',
        STACK,
        '--template-file',
        templateFile,
        '--capabilities',
        'CAPABILITY_NAMED_IAM',
        '--no-execute-changeset',
        '--parameter-overrides',
        `FreezeAssets=${want}`,
        ...scope,
      ]);
    } catch (error) {
      output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    }
    const arns = changeSetArns(output);
    if (arns.length !== 1) {
      log(redact(output).trim());
      throw new Stop('no single new change-set ARN');
    }
    [arn] = arns;

    // 4. The gate.
    const changeSet = json(['cloudformation', 'describe-change-set', '--change-set-name', arn]);
    writeFileSync(join(workDir, 'freeze-change-set.json'), JSON.stringify(changeSet, null, 2), {
      mode: 0o600,
    });
    const gate = freezeGate(changeSet, stack().Parameters, want);
    for (const line of gate.lines) log(line);
    log(gate.ok ? 'GATE: ok' : 'GATE: UNEXPECTED');
    if (!gate.ok) throw new Stop('unexpected change set (not executed)');

    // 5. Confirmation, then execution.
    const answer = await prompt(`Type 'execute' to set FreezeAssets=${want}: `);
    if (String(answer ?? '').trim() !== 'execute') throw new Stop('not confirmed');
    executeCalled = true;
    call(['cloudformation', 'execute-change-set', '--change-set-name', arn]);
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

async function ask(question) {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await readline.question(question);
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
