// Summarizes and guards a `terraform show -json` plan without printing any attribute value, and
// digests it so `apply` can refuse a re-plan that differs from the reviewed one (Part K).
// Node built-ins only: the OIDC job doesn't run `pnpm install`.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The only resource types Part K may touch. No option widens this. */
export const ALLOWED_TYPES = ['cloudflare_web_analytics_site'];

const isNoOp = (actions) => actions.length === 1 && actions[0] === 'no-op';

/**
 * The action sequences the guard knows (TFCD-05). Anything else, such as `forget` (which detaches
 * a resource from state without a delete) or an action Terraform adds later, trips.
 */
const ALLOWED_ACTIONS = new Set(
  [['no-op'], ['create'], ['update'], ['delete'], ['delete', 'create'], ['create', 'delete']].map(
    (actions) => actions.join(','),
  ),
);
const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** `value` with every path that `sensitive` marks `true` replaced by "<sensitive>". */
function redact(value, sensitive) {
  if (sensitive === true) return '<sensitive>';
  if (Array.isArray(sensitive) && Array.isArray(value)) {
    return value.map((item, index) => redact(item, sensitive[index]));
  }
  if (isPlainObject(sensitive) && isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redact(item, sensitive[key])]),
    );
  }
  return value;
}

/** Whether a `*_sensitive` marker marks any path. */
function marksSensitive(sensitive) {
  if (sensitive === true) return true;
  if (Array.isArray(sensitive)) return sensitive.some(marksSensitive);
  if (isPlainObject(sensitive)) return Object.values(sensitive).some(marksSensitive);
  return false;
}

/** JSON with object keys sorted at every depth, so key order never changes the digest. */
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isPlainObject(value)) {
    return (
      '{' +
      Object.keys(value)
        .toSorted()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value ?? null);
}

/**
 * The plan's actionable rows and their digest. A row is actionable unless it's an ordinary no-op
 * or a data-source read; a no-op that imports or moves counts. The digest binds each row's
 * address, actions, import ID, move source, prior and planned objects and unknown markers
 * (TFCD-02), with sensitive values replaced, so it never depends on a secret.
 */
export function summarizePlan(plan) {
  const rows = (plan.resource_changes ?? [])
    .filter(({ change, previous_address: movedFrom }) => {
      const { actions } = change;
      if (actions.length === 1 && actions[0] === 'read') return false;
      return !isNoOp(actions) || Boolean(change.importing) || Boolean(movedFrom);
    })
    .toSorted((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));

  const digested = rows.map(({ address, change, previous_address: movedFrom }) => ({
    address,
    actions: change.actions,
    importing: change.importing?.id ?? null,
    movedFrom: movedFrom ?? null,
    before: redact(change.before ?? null, change.before_sensitive),
    after: redact(change.after ?? null, change.after_sensitive),
    afterUnknown: change.after_unknown ?? null,
  }));
  return {
    changes: rows.map(({ address, type, change, previous_address: movedFrom }) => ({
      address,
      type,
      actions: [...change.actions],
      importing: Boolean(change.importing),
      movedFrom: movedFrom ?? null,
      sensitive: marksSensitive(change.before_sensitive) || marksSensitive(change.after_sensitive),
    })),
    digest: createHash('sha256').update(canonical(digested)).digest('hex'),
  };
}

/**
 * Independent checks: an unlisted type always trips; an unlisted action sequence (a forget, say)
 * always trips; a move always trips; a write (anything but a
 * no-op) with a sensitive value always trips, since the digest can't bind it; a delete (or
 * replace) trips unless allowDestroy; with importOnly, every row must be a no-op import and the imported addresses must
 * equal the list. Reasons name addresses, types and actions, never values.
 */
export function guardPlan(summary, { allowedTypes, allowDestroy = false, importOnly } = {}) {
  const reasons = [];
  for (const { address, type, actions, movedFrom, sensitive } of summary.changes) {
    if (!allowedTypes.includes(type)) reasons.push(`${address}: type ${type} is not allowed`);
    if (!ALLOWED_ACTIONS.has(actions.join(','))) {
      reasons.push(`${address}: ${actions.join(', ')} is not an allowed action`);
    }
    if (movedFrom) reasons.push(`${address}: moved from ${movedFrom}; moves aren't allowed`);
    if (sensitive && !isNoOp(actions)) {
      reasons.push(`${address}: ${actions.join(', ')} has a sensitive value the digest can't bind`);
    }
    if (actions.includes('delete') && !allowDestroy) {
      reasons.push(`${address}: ${actions.join(', ')} destroys without --allow-destroy`);
    }
  }
  if (Array.isArray(importOnly)) {
    const expected = new Set(importOnly);
    const imported = new Set();
    for (const { address, actions, importing } of summary.changes) {
      if (importing && isNoOp(actions)) imported.add(address);
      else reasons.push(`${address}: ${describe({ actions, importing })} in an import-only plan`);
    }
    for (const address of imported) {
      if (!expected.has(address)) reasons.push(`${address}: unexpected import`);
    }
    for (const address of expected) {
      if (!imported.has(address)) reasons.push(`${address}: expected import is missing`);
    }
  }
  return { tripped: reasons.length > 0, reasons };
}

/** The action column: "import", "import, update", "delete, create", … */
function describe({ actions, importing }) {
  if (!importing) return actions.join(', ');
  return isNoOp(actions) ? 'import' : 'import, ' + actions.join(', ');
}

/** The step summary: address and action only. */
function table(summary, guard) {
  const lines = ['### Terraform plan', ''];
  if (summary.changes.length === 0) lines.push('No changes.');
  else {
    lines.push('| Address | Action |', '| --- | --- |');
    for (const change of summary.changes) {
      lines.push(`| \`${change.address.replaceAll('|', '\\|')}\` | ${describe(change)} |`);
    }
  }
  lines.push('', `Guard: **${guard.tripped ? 'tripped' : 'clean'}**`);
  for (const reason of guard.reasons) lines.push(`- ${reason.replaceAll('|', '\\|')}`);
  return lines.join('\n') + '\n';
}

/** `[planPath, { allowDestroy, importOnly }]`, or null on a usage error. */
function parseArgs(args) {
  const [planPath, ...rest] = args;
  if (!planPath || planPath.startsWith('--')) return null;
  const options = { allowDestroy: false, importOnly: undefined };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--allow-destroy') options.allowDestroy = true;
    else if (rest[i] === '--import-only' && rest[i + 1] && !rest[i + 1].startsWith('--')) {
      options.importOnly = [...(options.importOnly ?? []), rest[++i]];
    } else return null;
  }
  return [planPath, options];
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, ...args] = process.argv.slice(2);
  const parsed = command === 'summarize' ? parseArgs(args) : null;
  if (!parsed) {
    console.error(
      'Usage: node scripts/terraform-plan.mjs summarize <plan.json> [--allow-destroy] [--import-only <address>]...',
    );
    process.exitCode = 2;
  } else if (!process.env.GITHUB_OUTPUT) {
    // The digest is what apply compares; without somewhere to write it, the run proves nothing.
    console.error('GITHUB_OUTPUT is not set, so the digest has nowhere to go.');
    process.exitCode = 2;
  } else {
    const [planPath, options] = parsed;
    const summary = summarizePlan(JSON.parse(readFileSync(planPath, 'utf8')));
    const guard = guardPlan(summary, { allowedTypes: ALLOWED_TYPES, ...options });
    const result = guard.tripped ? 'tripped' : 'clean';
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `digest=${summary.digest}\nchanges=${summary.changes.length}\nguard=${result}\n`,
    );
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, table(summary, guard));
    } else console.error('GITHUB_STEP_SUMMARY is not set; skipping the step summary.');
    console.log(`changes=${summary.changes.length} guard=${result} digest=${summary.digest}`);
    for (const reason of guard.reasons) console.error('Guard: ' + reason);
    if (guard.tripped) process.exitCode = 1;
  }
}
