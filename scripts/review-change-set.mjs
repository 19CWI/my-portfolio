// A read-only review of a prepared PortfolioStack change set before approving cd-infra's
// `execute`. Node built-ins only.
//
//   node scripts/review-change-set.mjs <name>/<uuid> [--label <label>]
//     [--profile portfolio-execute] [--region us-east-1] [--stack PortfolioStack]
//
// <name>/<uuid> is the end of the plan job's "Prepared change set: …:changeSet/<name>/<uuid>"
// line. The ARN is rebuilt from the caller's account and never printed. The plain change set and
// the deployed and proposed templates are saved under ~/portfolio-releases/change-sets/<label>/;
// the output names paths, rows and the guard's verdict, never values, so it can be shared.
// Exit codes: 0 reviewed (even if the guard trips), 1 wrong or unavailable change set, 2 usage.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { changeSetArn, guardCli, lambdaChanged, siteEdgeChanged } from './prepare-release.mjs';

const USAGE =
  'Usage: node scripts/review-change-set.mjs <name>/<uuid> [--label <label>] [--profile portfolio-execute] [--region us-east-1] [--stack PortfolioStack]';
const LABEL = /^[A-Za-z0-9][-A-Za-z0-9_.]{0,127}$/;
const MAX_PAGES = 100;

/** Masks ARNs and 12-digit numbers (account IDs) in text that may come from AWS. */
const redact = (text) =>
  String(text)
    .replace(/arn:aws[a-z-]*:[^\s"',\]]*/g, '<arn>')
    .replace(/\d{12}/g, '<account>');

/** Whether `ref` is a `<name>/<uuid>` change-set reference, by prepare-release's own rule. */
const isRef = (ref) => {
  try {
    changeSetArn({ region: 'us-east-1', account: '000000000000' }, ref);
    return true;
  } catch {
    return false;
  }
};

/** Parses the command line, or undefined. */
export function cliOptions(argv) {
  const options = {
    ref: undefined,
    label: undefined,
    profile: 'portfolio-execute',
    region: 'us-east-1',
    stack: 'PortfolioStack',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const flag = /^--(label|profile|region|stack)$/.exec(arg)?.[1];
    if (flag) {
      const value = argv[(index += 1)];
      if (!value || value.startsWith('--')) return undefined;
      options[flag] = value;
    } else if (options.ref === undefined && isRef(arg)) {
      options.ref = arg;
    } else {
      return undefined;
    }
  }
  if (!options.ref) return undefined;
  options.label ??= options.ref.split('/')[0];
  return LABEL.test(options.label) ? options : undefined;
}

/** The template in a `get-template` response: its TemplateBody is a JSON string or an object. */
export function decodeTemplateBody(response) {
  const body = response?.TemplateBody;
  if (body === undefined || body === null) throw new Error('The response has no TemplateBody.');
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('The template body is not JSON.');
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const pointer = (path, key) => `${path}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`;

function equal(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => equal(item, b[index]))
    );
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]))
    );
  }
  return a === b;
}

/**
 * A structural diff as JSON Pointer paths only: `+` added, `-` removed, `~` changed. Object key
 * order is ignored; arrays compare in order, and a changed array is reported at its own path.
 */
export function templateDiff(before, after, path = '') {
  if (!isObject(before) || !isObject(after)) {
    return equal(before, after) ? [] : [`~ ${path || '/'}`];
  }
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted();
  return keys.flatMap((key) => {
    const at = pointer(path, key);
    if (!Object.hasOwn(after, key)) return [`- ${at}`];
    if (!Object.hasOwn(before, key)) return [`+ ${at}`];
    return templateDiff(before[key], after[key], at);
  });
}

const orDash = (value) => (value === undefined || value === null || value === '' ? '-' : value);

/** Every row, then each of its details: target, recreation, evaluation, source, cause. */
export function rowLines(changeSet) {
  return (changeSet.Changes ?? []).flatMap(({ ResourceChange: change }) => {
    if (!change) return [];
    return [
      `row ${change.Action} ${change.ResourceType} ${change.LogicalResourceId} Replacement=${orDash(change.Replacement)}`,
      ...(change.Details ?? []).map(
        (detail) =>
          '    ' +
          [
            detail.Target?.Attribute,
            detail.Target?.Name,
            detail.Target?.RequiresRecreation,
            detail.Evaluation,
            detail.ChangeSource,
            detail.CausingEntity,
          ]
            .map(orDash)
            .join(' '),
      ),
    ];
  });
}

class Stop extends Error {}

export async function main(
  argv,
  { aws, log = console.log, workRoot = join(homedir(), 'portfolio-releases', 'change-sets') },
) {
  const options = cliOptions(argv);
  if (!options) {
    log(USAGE);
    return 2;
  }
  const print = (line) => log(redact(line));
  const scope = ['--profile', options.profile, '--region', options.region];
  const call = (args) => {
    try {
      return aws([...args, ...scope]);
    } catch (error) {
      const detail = redact(`${error.stdout ?? ''}${error.stderr ?? ''}`).trim();
      throw new Stop(`aws ${args[1]} failed` + (detail ? `: ${detail}` : ''));
    }
  };
  const json = (args) => JSON.parse(call([...args, '--output', 'json']));
  try {
    const account = call([
      'sts',
      'get-caller-identity',
      '--query',
      'Account',
      '--output',
      'text',
    ]).trim();
    if (!/^\d{12}$/.test(account)) throw new Stop('the caller account is not a 12-digit ID');
    const arn = changeSetArn({ region: options.region, account }, options.ref);

    // The plain change set, as the pipeline's guard reads it, every page merged.
    const describe = ['cloudformation', 'describe-change-set', '--change-set-name', arn];
    const changeSet = json(describe);
    const changes = [...(changeSet.Changes ?? [])];
    for (let pages = 1; changeSet.NextToken; pages += 1) {
      if (pages >= MAX_PAGES) throw new Stop('the change set has too many pages');
      const page = json([...describe, '--starting-token', changeSet.NextToken]);
      changes.push(...(page.Changes ?? []));
      changeSet.NextToken = page.NextToken;
    }
    delete changeSet.NextToken;
    changeSet.Changes = changes;

    const work = join(workRoot, options.label);
    mkdirSync(work, { recursive: true, mode: 0o700 });
    const save = (name, value) => {
      const file = join(work, name);
      writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
      return file;
    };
    const changeSetFile = save('change-set.json', changeSet);

    const { StackName, Status, ExecutionStatus } = changeSet;
    print(`change set ${StackName} ${Status} ${ExecutionStatus} rows: ${changes.length}`);
    if (
      StackName !== options.stack ||
      Status !== 'CREATE_COMPLETE' ||
      ExecutionStatus !== 'AVAILABLE'
    ) {
      throw new Stop(`not an AVAILABLE, CREATE_COMPLETE change set for ${options.stack}`);
    }

    const template = (extra) => {
      try {
        return decodeTemplateBody(
          json([
            'cloudformation',
            'get-template',
            '--stack-name',
            options.stack,
            '--template-stage',
            'Original',
            ...extra,
          ]),
        );
      } catch (error) {
        throw error instanceof Stop ? error : new Stop(error.message);
      }
    };
    const deployed = template([]);
    const proposed = template(['--change-set-name', arn]);
    save('deployed.json', deployed);
    const proposedFile = save('proposed.json', proposed);

    const diff = templateDiff(deployed, proposed);
    for (const line of diff.length ? diff : ['= template unchanged']) print(line);
    for (const line of rowLines(changeSet)) print(line);
    guardCli(changeSetFile, { templatePath: proposedFile, log: print });
    print(
      `lambda-changed=${lambdaChanged(changeSet)} site-edge-changed=${siteEdgeChanged(changeSet)}`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    print('STOP: ' + error.message);
    return 1;
  }
}

const runAws = (args) =>
  execFileSync('aws', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AWS_PAGER: '' },
  });

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2), { aws: runAws })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(redact(error.message));
      process.exitCode = 1;
    });
}
