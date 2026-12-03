import { CURRENTLY_RECOMMENDED_FLAGS } from 'aws-cdk-lib/cx-api';

/**
 * The reviewed decision for every CDK feature flag that aws-cdk-lib recommends. Adopted flags are
 * grouped by the batch that enabled them; rejected flags are pinned to false with the reason.
 * infra/test/feature-flags.test.ts checks cdk.json against this record and pins each batch's exact
 * template change. Procedure: docs/superpowers/plans/2026-12-02-synth-fixture-and-feature-flags.md.
 */
export type FlagBatch = 'core' | 'used-modules' | 'unused-modules' | 'partition-literals';

export const FLAG_BATCHES: Record<FlagBatch, string[]> = {
  // Batch 1a: core flags. Zero template change; explicitStackTags needs the stack's own tags
  // (lib/portfolio-app.ts) to keep the project stack tag.
  core: [
    '@aws-cdk/core:annotationsInValidationReport',
    '@aws-cdk/core:aspectPrioritiesMutating',
    '@aws-cdk/core:cfnIncludeRejectComplexResourceUpdateCreatePolicyIntrinsics',
    '@aws-cdk/core:defaultCrossStackReferences',
    '@aws-cdk/core:explicitStackTags',
    '@aws-cdk/core:includePrefixInUniqueNameGeneration',
    '@aws-cdk/core:target-partitions',
    '@aws-cdk/core:validateAgainstDefaultRules',
    '@aws-cdk/core:validateSnapshotRemovalPolicy',
  ],
  'used-modules': [],
  'unused-modules': [],
  'partition-literals': [],
};

export const REJECTED_FLAGS: Record<string, { value: false; reason: string }> = {
  '@aws-cdk/core:enableAdditionalMetadataCollection': {
    value: false,
    reason:
      'Expands CDK usage telemetry; no functional benefit; would modify CDKMetadata in every release.',
  },
};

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
