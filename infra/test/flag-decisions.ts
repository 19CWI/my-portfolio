import { CURRENTLY_RECOMMENDED_FLAGS } from 'aws-cdk-lib/cx-api';

/**
 * The reviewed decision for every CDK feature flag that aws-cdk-lib recommends. Adopted flags are
 * grouped by the batch that enabled them; rejected flags are pinned to false with the reason.
 * infra/test/feature-flags.test.ts checks cdk.json against this record and pins each batch's exact
 * template change. Procedure: docs/superpowers/plans/2026-12-02-synth-fixture-and-feature-flags.md.
 */
export type FlagBatch = 'core' | 'used-modules' | 'unused-modules' | 'partition-literals';

export const FLAG_BATCHES: Record<FlagBatch, string[]> = {
  core: [],
  'used-modules': [],
  'unused-modules': [],
  'partition-literals': [],
};

export const REJECTED_FLAGS: Record<string, { value: false; reason: string }> = {};

/** formatChange lines each batch makes to both the production and the validation template. */
export const EXPECTED_CHANGES: Record<FlagBatch | 'rejected', string[]> = {
  core: [],
  'used-modules': [],
  'unused-modules': [],
  'partition-literals': [],
  rejected: [],
};

export function decidedValue(flag: string): unknown {
  return flag in REJECTED_FLAGS
    ? REJECTED_FLAGS[flag].value
    : (CURRENTLY_RECOMMENDED_FLAGS as Record<string, unknown>)[flag];
}
