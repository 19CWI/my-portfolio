import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALLOWED_TYPES, guardPlan, summarizePlan } from './terraform-plan.mjs';

const CLI = fileURLToPath(new URL('terraform-plan.mjs', import.meta.url));
const SITE = 'cloudflare_web_analytics_site.portfolio';
// Sentinels: none may ever reach stdout, stderr or the step summary.
const SECRET = 'SENTINEL-sensitive-site-token';
const VALUE = 'SENTINEL-plain-attribute-value';
const IMPORT_ID = 'SENTINEL-account/SENTINEL-site-tag';

// Shaped like `terraform show -json <planfile>` (developer.hashicorp.com/terraform/internals/json-format):
// resource_changes[] carries address, mode, type and name, and `change` holds actions, before,
// after, after_unknown, before_sensitive, after_sensitive and, only while importing,
// importing: { id }. A moved resource also has previous_address beside address.
function row(
  address,
  actions,
  { after: afterValue, importing, sensitive, before, beforeSensitive, unknown, movedFrom } = {},
) {
  const [resourceType, name] = address.split('.');
  const change = {
    actions,
    before:
      before ??
      (actions.includes('create') && !actions.includes('delete') ? null : { host: VALUE }),
    after:
      afterValue ??
      (actions.length === 1 && actions[0] === 'delete'
        ? null
        : { account_id: 'acct', host: VALUE, auto_install: false, site_token: SECRET }),
    after_unknown: unknown ?? {},
    before_sensitive: beforeSensitive ?? {},
    // A pure delete has no after, so nothing in it is sensitive.
    after_sensitive:
      sensitive ?? (actions.length === 1 && actions[0] === 'delete' ? false : { site_token: true }),
  };
  if (importing) change.importing = { id: IMPORT_ID };
  return {
    address,
    ...(movedFrom ? { previous_address: movedFrom } : {}),
    mode: actions[0] === 'read' ? 'data' : 'managed',
    type: resourceType,
    name,
    provider_name: 'registry.terraform.io/cloudflare/cloudflare',
    change,
  };
}

const plan = (...rows) => ({
  format_version: '1.2',
  terraform_version: '1.17.3',
  resource_changes: rows,
});

const importPlan = () => plan(row(SITE, ['no-op'], { importing: true }));

/** An update whose sensitive values sit at the top level and nested in objects and arrays. */
const withSecret = (secret) =>
  row(SITE, ['update'], {
    after: {
      host: 'a.example',
      site_token: secret,
      rules: [
        { name: 'one', key: secret },
        { name: 'two', key: 'public' },
      ],
      headers: { auth: secret, plain: 'p' },
      whole: { a: secret, b: [secret] },
    },
    sensitive: {
      site_token: true,
      rules: [{ key: true }, {}],
      headers: { auth: true, plain: false },
      whole: true,
    },
  });

const dir = mkdtempSync(join(tmpdir(), 'terraform-plan-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
let runs = 0;

/** Runs the CLI on a plan; returns its outputs, step summary, stdout, stderr and exit status. */
function run(planJson, flags = [], { output = true, summary = true } = {}) {
  const id = ++runs;
  const planPath = join(dir, `plan-${id}.json`);
  const outputPath = join(dir, `output-${id}`);
  const summaryPath = join(dir, `summary-${id}.md`);
  writeFileSync(planPath, JSON.stringify(planJson));
  writeFileSync(outputPath, '');
  writeFileSync(summaryPath, '');
  const env = { ...process.env };
  delete env.GITHUB_OUTPUT;
  delete env.GITHUB_STEP_SUMMARY;
  if (output) env.GITHUB_OUTPUT = outputPath;
  if (summary) env.GITHUB_STEP_SUMMARY = summaryPath;
  const result = spawnSync(process.execPath, [CLI, 'summarize', planPath, ...flags], {
    encoding: 'utf8',
    env,
  });
  const outputs = Object.fromEntries(
    readFileSync(outputPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(/=(.*)/s).slice(0, 2)),
  );
  return {
    outputs,
    summary: readFileSync(summaryPath, 'utf8'),
    stdout: result.stdout,
    stderr: result.stderr,
    status: result.status,
  };
}

const guard = (summary, options = {}) =>
  guardPlan(summary, { allowedTypes: ALLOWED_TYPES, allowDestroy: false, ...options });

describe('summarizePlan', () => {
  it('keeps a pending import as one actionable no-op row', () => {
    const { changes, digest } = summarizePlan(importPlan());
    assert.deepEqual(changes, [
      {
        address: SITE,
        type: 'cloudflare_web_analytics_site',
        actions: ['no-op'],
        importing: true,
        movedFrom: null,
        // The fixture marks site_token; the guard passes it because an import is a no-op.
        sensitive: true,
      },
    ]);
    assert.match(digest, /^[0-9a-f]{64}$/);
  });

  // TFCD-02: a moved resource is actionable even as a no-op, so the guard sees it.
  it('keeps a move as an actionable row', () => {
    const old = 'cloudflare_web_analytics_site.old';
    const { changes } = summarizePlan(plan(row(SITE, ['no-op'], { movedFrom: old })));
    assert.equal(changes.length, 1);
    assert.equal(changes[0].movedFrom, old);
  });

  // TFCD-02: a delete's target is its before; an unknown after is only in after_unknown.
  it('changes the digest when the prior object, an unknown marker or a move changes', () => {
    const digest = (options, actions = ['update']) =>
      summarizePlan(plan(row(SITE, actions, { after: { host: 'a.example' }, ...options }))).digest;
    assert.notEqual(
      summarizePlan(plan(row(SITE, ['delete'], { before: { id: 'one' } }))).digest,
      summarizePlan(plan(row(SITE, ['delete'], { before: { id: 'two' } }))).digest,
    );
    assert.notEqual(digest({}), digest({ unknown: { host: true } }));
    assert.notEqual(digest({}), digest({ movedFrom: 'cloudflare_web_analytics_site.old' }));
    // A sensitive before value stays out of the digest, as an after value does.
    assert.equal(
      digest({ before: { token: SECRET }, beforeSensitive: { token: true } }),
      digest({ before: { token: 'other' }, beforeSensitive: { token: true } }),
    );
  });

  it('drops ordinary no-op and read rows', () => {
    const { changes } = summarizePlan(
      plan(row(SITE, ['no-op']), row('cloudflare_zones.all', ['read'])),
    );
    assert.deepEqual(changes, []);
    assert.deepEqual(summarizePlan({ format_version: '1.2' }).changes, []);
  });

  it('digests the same plan equally whatever its key order', () => {
    const a = row(SITE, ['update'], {
      after: { host: 'a.example', nested: { x: 1, y: [1, 2] }, site_token: SECRET },
    });
    const reordered = JSON.parse(JSON.stringify(a), function (key, value) {
      return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).toReversed())
        : value;
    });
    assert.notDeepEqual(Object.keys(reordered.change), Object.keys(a.change));
    assert.equal(summarizePlan(plan(a)).digest, summarizePlan(plan(reordered)).digest);
  });

  it('changes the digest when an after value, action or import ID changes', () => {
    const base = summarizePlan(plan(row(SITE, ['update'], { after: { host: 'a.example' } })));
    const changedAfter = summarizePlan(
      plan(row(SITE, ['update'], { after: { host: 'b.example' } })),
    );
    const changedAction = summarizePlan(
      plan(row(SITE, ['delete', 'create'], { after: { host: 'a.example' } })),
    );
    assert.notEqual(base.digest, changedAfter.digest);
    assert.notEqual(base.digest, changedAction.digest);
    const imported = importPlan();
    const otherId = importPlan();
    otherId.resource_changes[0].change.importing.id = 'other/id';
    assert.notEqual(summarizePlan(imported).digest, summarizePlan(otherId).digest);
  });

  it('ignores sensitive values, nested in objects and arrays, in the digest', () => {
    const one = summarizePlan(plan(withSecret(SECRET)));
    const two = summarizePlan(plan(withSecret('a-different-secret')));
    assert.equal(one.digest, two.digest);

    // A non-sensitive sibling still counts.
    const changed = withSecret(SECRET);
    changed.change.after.rules[1].key = 'changed';
    assert.notEqual(one.digest, summarizePlan(plan(changed)).digest);
  });
});

describe('guardPlan', () => {
  it('passes an import-only plan that imports exactly the listed address', () => {
    assert.deepEqual(guard(summarizePlan(importPlan()), { importOnly: [SITE] }), {
      tripped: false,
      reasons: [],
    });
  });

  it('passes a plan with no actionable rows, with or without import-only', () => {
    const summary = summarizePlan(plan(row(SITE, ['no-op'])));
    assert.equal(guard(summary).tripped, false);
    // After the import, K6 removes the import block and --import-only together.
    assert.equal(guard(summary, { importOnly: [SITE] }).tripped, true);
  });

  it('trips import-only on an update, a create, a second import or a missing import', () => {
    const other = 'cloudflare_web_analytics_site.other';
    const cases = {
      update: plan(row(SITE, ['update'])),
      'import with update': plan(row(SITE, ['update'], { importing: true })),
      create: plan(row(SITE, ['no-op'], { importing: true }), row(other, ['create'])),
      'second import': plan(
        row(SITE, ['no-op'], { importing: true }),
        row(other, ['no-op'], { importing: true }),
      ),
      'missing import': plan(row(SITE, ['no-op'])),
      'wrong import': plan(row(other, ['no-op'], { importing: true })),
    };
    for (const [name, value] of Object.entries(cases)) {
      const result = guard(summarizePlan(value), { importOnly: [SITE] });
      assert.equal(result.tripped, true, name);
      assert.ok(result.reasons.length > 0, name);
    }
  });

  it('trips on a delete or replace unless destroy is allowed', () => {
    for (const actions of [['delete'], ['delete', 'create'], ['create', 'delete']]) {
      const summary = summarizePlan(plan(row(SITE, actions, { sensitive: {} })));
      assert.equal(guard(summary).tripped, true, actions.join());
      assert.equal(guard(summary, { allowDestroy: true }).tripped, false, actions.join());
    }
  });

  it('trips on an unlisted type with or without allowDestroy', () => {
    for (const actions of [['create'], ['update'], ['delete']]) {
      const summary = summarizePlan(plan(row('cloudflare_dns_record.www', actions)));
      for (const allowDestroy of [false, true]) {
        const result = guard(summary, { allowDestroy });
        assert.equal(result.tripped, true, `${actions} allowDestroy=${allowDestroy}`);
        assert.ok(result.reasons.some((reason) => reason.includes('cloudflare_dns_record')));
      }
    }
    // An unlisted import trips too, even when its address is listed.
    const dns = 'cloudflare_dns_record.www';
    const summary = summarizePlan(plan(row(dns, ['no-op'], { importing: true })));
    assert.equal(guard(summary, { importOnly: [dns] }).tripped, true);
  });

  // TFCD-02: moves aren't reviewed by address and action, so none passes, whatever the options.
  it('trips on any move, with or without allowDestroy or import-only', () => {
    const old = 'cloudflare_web_analytics_site.old';
    for (const actions of [['no-op'], ['update']]) {
      const summary = summarizePlan(plan(row(SITE, actions, { movedFrom: old, sensitive: {} })));
      for (const options of [{}, { allowDestroy: true }, { importOnly: [SITE] }]) {
        const result = guard(summary, options);
        assert.equal(result.tripped, true, `${actions} ${JSON.stringify(options)}`);
        assert.ok(result.reasons.some((reason) => reason.includes('moved from ' + old)));
      }
    }
  });

  // TFCD-02: the public digest can't bind a sensitive value, so a write that has one fails closed
  // (#22 decides how to bind it). An import writes only state, so it passes.
  it('trips on a write with a sensitive value, and passes the import', () => {
    const cases = [
      [row(SITE, ['update']), true],
      [row(SITE, ['create']), true],
      [row(SITE, ['update'], { sensitive: {} }), false],
      [row(SITE, ['update'], { sensitive: { rules: [{}, { key: true }] } }), true],
      [row(SITE, ['delete'], { beforeSensitive: { site_token: true } }), true],
      [row(SITE, ['delete']), false],
    ];
    for (const [value, tripped] of cases) {
      const result = guard(summarizePlan(plan(value)), { allowDestroy: true });
      assert.equal(result.tripped, tripped, JSON.stringify(value.change.actions));
      if (tripped) assert.ok(result.reasons.some((reason) => reason.includes('sensitive')));
    }
    assert.equal(guard(summarizePlan(importPlan()), { importOnly: [SITE] }).tripped, false);
  });

  // TFCD-05: only known action sequences pass. A forget detaches the site from state without a
  // delete, so it trips with every option, as does any action Terraform adds later.
  it('trips on a forget or an unknown action, whatever the options', () => {
    for (const actions of [['forget'], ['create', 'forget'], ['delete', 'forget'], ['teleport']]) {
      const summary = summarizePlan(plan(row(SITE, actions, { sensitive: {} })));
      assert.equal(summary.changes.length, 1, actions.join());
      for (const options of [{}, { allowDestroy: true }, { importOnly: [SITE] }]) {
        const result = guard(summary, options);
        assert.equal(result.tripped, true, `${actions} ${JSON.stringify(options)}`);
        assert.ok(
          result.reasons.some((reason) => reason.includes('not an allowed action')),
          actions.join(),
        );
      }
    }
    for (const actions of [
      ['create'],
      ['update'],
      ['delete'],
      ['delete', 'create'],
      ['create', 'delete'],
    ]) {
      const summary = summarizePlan(plan(row(SITE, actions, { sensitive: {} })));
      assert.equal(guard(summary, { allowDestroy: true }).tripped, false, actions.join());
    }
  });

  it('allows exactly the Web Analytics site for Part K', () => {
    assert.deepEqual(ALLOWED_TYPES, ['cloudflare_web_analytics_site']);
  });
});

describe('terraform-plan.mjs summarize', () => {
  it('reports a pending import as one clean change', () => {
    const result = run(importPlan(), ['--import-only', SITE]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.outputs.changes, '1');
    assert.equal(result.outputs.guard, 'clean');
    assert.equal(result.outputs.digest, summarizePlan(importPlan()).digest);
    assert.match(result.summary, /^\| Address \| Action \|$/m);
    assert.ok(result.summary.includes(`| \`${SITE}\` | import |`), result.summary);
  });

  it('reports the post-import plan as no changes and clean', () => {
    const result = run(plan(row(SITE, ['no-op'])));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.outputs.changes, '0');
    assert.equal(result.outputs.guard, 'clean');
    assert.match(result.summary, /No changes/);
  });

  it('writes guard=tripped and fails on a tripped guard', () => {
    for (const [value, flags] of [
      [plan(row(SITE, ['update'])), ['--import-only', SITE]],
      [plan(row(SITE, ['delete'])), []],
      [plan(row('cloudflare_dns_record.www', ['delete'])), ['--allow-destroy']],
    ]) {
      const result = run(value, flags);
      assert.equal(result.outputs.guard, 'tripped', flags.join(' '));
      assert.equal(result.outputs.changes, '1');
      assert.match(result.outputs.digest, /^[0-9a-f]{64}$/);
      assert.equal(result.status, 1);
    }
    const allowed = run(plan(row(SITE, ['delete'])), ['--allow-destroy']);
    assert.equal(allowed.outputs.guard, 'clean');
    assert.equal(allowed.status, 0, allowed.stderr);
  });

  it('never prints an attribute value, sensitive or not, or the import ID', () => {
    const value = plan(
      row(SITE, ['no-op'], { importing: true }),
      row('cloudflare_dns_record.www', ['create'], {
        after: { content: VALUE, token: SECRET, nested: [{ secret: SECRET }] },
        sensitive: { token: true, nested: [{ secret: true }] },
      }),
    );
    for (const flags of [[], ['--import-only', SITE], ['--allow-destroy']]) {
      const result = run(value, flags);
      for (const [stream, text] of Object.entries({
        stdout: result.stdout,
        stderr: result.stderr,
        summary: result.summary,
        outputs: JSON.stringify(result.outputs),
      })) {
        for (const sentinel of [SECRET, VALUE, 'SENTINEL']) {
          assert.ok(!text.includes(sentinel), `${stream} leaked ${sentinel} (${flags})`);
        }
      }
      assert.ok(result.summary.includes('cloudflare_dns_record.www'));
    }
  });

  it('fails clearly without GITHUB_OUTPUT, and skips the summary without GITHUB_STEP_SUMMARY', () => {
    const noOutput = run(importPlan(), [], { output: false });
    assert.equal(noOutput.status, 2);
    assert.match(noOutput.stderr, /GITHUB_OUTPUT/);
    assert.equal(noOutput.summary, '');

    const noSummary = run(importPlan(), ['--import-only', SITE], { summary: false });
    assert.equal(noSummary.status, 0, noSummary.stderr);
    assert.equal(noSummary.outputs.guard, 'clean');
  });

  it('rejects unknown flags and a missing plan path', () => {
    for (const args of [['--allow-destroyy'], ['--import-only']]) {
      const result = run(importPlan(), args);
      assert.equal(result.status, 2, args.join(' '));
      assert.deepEqual(result.outputs, {});
    }
    const missing = spawnSync(process.execPath, [CLI, 'summarize'], { encoding: 'utf8' });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /Usage/);
  });
});
