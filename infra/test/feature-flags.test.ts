import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { App } from 'aws-cdk-lib';
import { CURRENTLY_RECOMMENDED_FLAGS } from 'aws-cdk-lib/cx-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePortfolioApp } from '../lib/portfolio-app';
import { formatChange, templateDiff } from '../scripts/template-diff';
import {
  decidedValue,
  EXPECTED_CHANGES,
  FLAG_BATCHES,
  type FlagBatch,
  PRE_EXISTING_FLAGS,
  REJECTED_FLAGS,
  resolvePartitionJoinsAt,
} from './flag-decisions';
import { fakeBuilds } from './support';

const cdkContext: Record<string, unknown> = JSON.parse(
  readFileSync(resolve(__dirname, '../cdk.json'), 'utf8'),
).context;
const recommended = CURRENTLY_RECOMMENDED_FLAGS as Record<string, unknown>;
const batchFlags = Object.values(FLAG_BATCHES).flat();
const decidedFlags = [...batchFlags, ...Object.keys(REJECTED_FLAGS)];

/** Synthesizes the real app wiring (check-only fixture) with the given context. */
function synthPortfolio(
  context: Record<string, unknown>,
  validation: boolean,
): { template: unknown; tags: Record<string, string> } {
  vi.stubEnv('PORTFOLIO_VALIDATION', String(validation));
  vi.stubEnv('PORTFOLIO_BOOTSTRAP_QUALIFIER', '');
  vi.stubEnv('HOSTED_ZONE_ID', '');
  const app = new App({
    context: { ...context, 'portfolio-synth-fixture': 'true' },
    analyticsReporting: true,
  });
  const stack = definePortfolioApp(app, fakeBuilds());
  const artifact = app.synth().getStackByName(stack.stackName);
  return { template: artifact.template, tags: artifact.tags };
}

const without = (context: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(context).filter(([key]) => !keys.includes(key)));

describe('CDK feature flag decisions', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('decides each flag at most once, and only flags aws-cdk-lib recommends', () => {
    expect(new Set(decidedFlags).size).toBe(decidedFlags.length);
    for (const flag of decidedFlags) expect(Object.keys(recommended)).toContain(flag);
  });

  it('configures every decided flag in cdk.json at its decided value', () => {
    for (const flag of decidedFlags) {
      expect({ flag, value: cdkContext[flag] }).toEqual({ flag, value: decidedValue(flag) });
    }
  });

  it('leaves undecided recommended flags unconfigured', () => {
    // Flags cdk.json already set before the decision record existed stay as they are.
    const configuredUndecided = Object.keys(recommended).filter(
      (flag) => !decidedFlags.includes(flag) && flag in cdkContext,
    );
    expect(configuredUndecided.toSorted()).toEqual(PRE_EXISTING_FLAGS.toSorted());
  });

  it('leaves no recommended flag undecided', () => {
    const known = [...decidedFlags, ...PRE_EXISTING_FLAGS];
    expect(Object.keys(recommended).filter((flag) => !known.includes(flag))).toEqual([]);
  });

  const batches: (FlagBatch | 'rejected')[] = [
    ...(Object.keys(FLAG_BATCHES) as FlagBatch[]),
    'rejected',
  ];
  it.each(batches.flatMap((batch) => [false, true].map((v) => [batch, v] as const)))(
    '%s batch changes the template exactly as reviewed (validation=%s)',
    (batch, validation) => {
      const keys = batch === 'rejected' ? Object.keys(REJECTED_FLAGS) : FLAG_BATCHES[batch];
      const before = synthPortfolio(without(cdkContext, keys), validation).template;
      const after = synthPortfolio(cdkContext, validation).template;
      expect(templateDiff(before, after).map(formatChange)).toEqual(EXPECTED_CHANGES[batch]);
    },
  );

  it.each([false, true])(
    'partition-literals batch only turns partition joins into arn:aws literals (validation=%s)',
    (validation) => {
      const keys = FLAG_BATCHES['partition-literals'];
      const before = synthPortfolio(without(cdkContext, keys), validation).template;
      const after = synthPortfolio(cdkContext, validation).template;
      // Outside the reviewed paths nothing changes; inside them only the partition joins resolve.
      expect(resolvePartitionJoinsAt(before, EXPECTED_CHANGES['partition-literals'])).toEqual(
        after,
      );
    },
  );

  it('keeps the project tag on the stack', () => {
    for (const validation of [false, true]) {
      expect(synthPortfolio(cdkContext, validation).tags).toEqual({ project: 'portfolio' });
    }
  });
});
