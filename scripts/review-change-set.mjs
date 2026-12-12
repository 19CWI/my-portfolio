// A read-only review of a prepared PortfolioStack change set before approving cd-infra's
// `execute`. Node built-ins only.
//
//   node scripts/review-change-set.mjs <name>/<uuid> [--label <label>]
//     [--profile portfolio-execute] [--region us-east-1] [--stack PortfolioStack]
//
// <name>/<uuid> is the end of the plan job's "Prepared change set: …:changeSet/<name>/<uuid>"
// line. The ARN is rebuilt from the caller's account and never printed. Once the change set is
// confirmed AVAILABLE and both templates are read, the plain change set, the deployed and proposed
// templates and a provenance record are written together into a fresh directory,
// ~/portfolio-releases/change-sets/<label>/ (the label defaults to <name>-<uuid>; a used directory
// gets a numbered sibling, never overwritten). Standard output names paths, rows and the guard's
// verdict, never values, so it can be shared. A failure prints only the operation and a category;
// its details go to a private log under the work folder's _diagnostics/.
// Exit codes: 0 reviewed (even if the guard trips), 1 wrong or unavailable change set, 2 usage.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  changeSetArn,
  guardChangeSet,
  lambdaChanged,
  siteEdgeChanged,
} from './prepare-release.mjs';

const USAGE =
  'Usage: node scripts/review-change-set.mjs <name>/<uuid> [--label <label>] [--profile portfolio-execute] [--region us-east-1] [--stack PortfolioStack]';
const LABEL = /^[A-Za-z0-9][-A-Za-z0-9_.]{0,199}$/;
const MAX_PAGES = 100;
const DIAGNOSTICS = '_diagnostics';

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
  options.label ??= options.ref.replace('/', '-');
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

/**
 * A stop with a shareable message (`<operation> failed (<category>)` or a fixed sentence) and
 * private details for the log.
 */
class Stop extends Error {
  constructor(message, details = '') {
    super(message);
    this.details = details;
  }
}

/** A failure of the AWS CLI itself: a non-zero exit, or a CLI that could not start. */
const isCliFailure = (error) => error?.status !== undefined || typeof error?.code === 'string';
const stamp = () => {
  const digits = new Date().toISOString().replace(/\D/g, '');
  return `${digits.slice(0, 8)}-${digits.slice(8, 14)}-${randomBytes(3).toString('hex')}`;
};
/** A path to print: under the home directory it starts with `~/`, so it names no user. */
function displayPath(path) {
  const home = homedir();
  return path.startsWith(home + sep)
    ? '~/' + path.slice(home.length + 1).replaceAll(sep, '/')
    : path;
}

/**
 * Creates a fresh, private directory for one bundle: `<root>/<label>`, or `<label>-2`, `-3`, …
 * when that one is already in use. Never reuses a non-empty directory.
 */
function freshDirectory(root, label) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (let index = 1; index < 1000; index += 1) {
    const dir = join(root, index === 1 ? label : `${label}-${index}`);
    try {
      mkdirSync(dir, { mode: 0o700 });
      return dir;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (readdirSync(dir).length === 0) return dir;
    }
  }
  throw new Error('No free bundle directory for ' + label);
}

/** Writes the whole review bundle at once, after every read succeeded. Returns its directory. */
function saveBundle(root, label, files) {
  const dir = freshDirectory(root, label);
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  }
  return dir;
}

/** The guard's verdict in guardCli's own lines, on the in-memory change set and template. */
function guardLines(changeSet, template) {
  const { tripped, reasons, reevaluated } = guardChangeSet(changeSet, { template });
  return [
    'Guard: ' + (tripped ? 'tripped' : 'clean'),
    ...reasons.map((reason) => '- trips: ' + reason),
    ...reevaluated.map((row) => '- re-evaluated only: ' + row),
  ];
}

export async function main(
  argv,
  {
    aws,
    log = console.log,
    workRoot = join(homedir(), 'portfolio-releases', 'change-sets'),
    writeBundle = saveBundle,
  },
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
      if (!isCliFailure(error)) throw error;
      throw new Stop(
        `${args[1]} failed (aws error)`,
        [error.message, error.stdout, error.stderr].filter(Boolean).join('\n'),
      );
    }
  };
  const json = (args) => {
    const text = call([...args, '--output', 'json']);
    try {
      return JSON.parse(text);
    } catch {
      throw new Stop(`${args[1]} failed (invalid JSON)`, String(text));
    }
  };
  try {
    const account = call([
      'sts',
      'get-caller-identity',
      '--query',
      'Account',
      '--output',
      'text',
    ]).trim();
    if (!/^\d{12}$/.test(account)) {
      throw new Stop('get-caller-identity failed (unexpected account)', account);
    }
    const arn = changeSetArn({ region: options.region, account }, options.ref);

    // The plain change set, as the pipeline's guard reads it, every page merged.
    const describe = ['cloudformation', 'describe-change-set', '--change-set-name', arn];
    const changeSet = json(describe);
    const changes = [...(changeSet.Changes ?? [])];
    for (let pages = 1; changeSet.NextToken; pages += 1) {
      if (pages >= MAX_PAGES) throw new Stop('describe-change-set failed (too many pages)');
      const page = json([...describe, '--starting-token', changeSet.NextToken]);
      changes.push(...(page.Changes ?? []));
      changeSet.NextToken = page.NextToken;
    }
    delete changeSet.NextToken;
    changeSet.Changes = changes;

    // Validated before anything is written.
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
      const response = json([
        'cloudformation',
        'get-template',
        '--stack-name',
        options.stack,
        '--template-stage',
        'Original',
        ...extra,
      ]);
      try {
        return decodeTemplateBody(response);
      } catch (error) {
        throw new Stop('get-template failed (invalid template)', error.message);
      }
    };
    const deployed = template([]);
    const proposed = template(['--change-set-name', arn]);

    // The complete bundle, written together into its own directory.
    const dir = writeBundle(workRoot, options.label, {
      'change-set.json': changeSet,
      'deployed.json': deployed,
      'proposed.json': proposed,
      'review.json': {
        changeSet: options.ref,
        stack: options.stack,
        region: options.region,
        reviewedAt: new Date().toISOString(),
      },
    });
    print('Saved: ' + displayPath(dir));

    const diff = templateDiff(deployed, proposed);
    for (const line of diff.length ? diff : ['= template unchanged']) print(line);
    for (const line of rowLines(changeSet)) print(line);
    for (const line of guardLines(changeSet, proposed)) print(line);
    print(
      `lambda-changed=${lambdaChanged(changeSet)} site-edge-changed=${siteEdgeChanged(changeSet)}`,
    );
    return 0;
  } catch (error) {
    // Standard output is shareable: a fixed message only. The details stay in a private log.
    const known = error instanceof Stop;
    print('STOP: ' + (known ? error.message : 'review failed (unexpected error)'));
    const details = known ? error.details : String(error?.stack ?? error);
    if (details) {
      try {
        const dir = join(workRoot, DIAGNOSTICS);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = join(dir, `${options.label}-${stamp()}.log`);
        writeFileSync(file, `${known ? error.message : 'unexpected error'}\n${details}\n`, {
          mode: 0o600,
        });
        print('Details (private): ' + displayPath(file));
      } catch {
        print('Details could not be saved.');
      }
    }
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
    .catch(() => {
      console.log('STOP: review failed (unexpected error)');
      process.exitCode = 1;
    });
}
