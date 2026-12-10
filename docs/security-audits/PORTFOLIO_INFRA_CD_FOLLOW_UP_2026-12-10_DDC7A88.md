# Infrastructure CD security review follow-up

Reviewed `41348ce6e9fef1e85825db9e0c3a396b782e6d70..ddc7a880d23724fbbcdc8ca51f80f4912f77ccfc` on `feat/fetch-cdk-cli`. One draft PR can cover I3 and I4. Keep production approval conditional on the remaining lifecycle guard case. [Previous follow-up](PORTFOLIO_INFRA_CD_FOLLOW_UP_2026-12-10_41348CE.md)

## ICD-01 · Addressed

Both chained deploys use the real `--refuse` CLI after their own `prod` approval. That mode now adds infra control paths to each component's path set, so the freshness check catches a control fix that landed after the empty plan started, including on a rerun of the component job. Direct deploys retain their component path sets. Temporary Git history tests cover both components and two infra-only control paths. [Path selection](../../scripts/cd-freshness.mjs#L99-L120) · [CLI wiring](../../scripts/cd-freshness.mjs#L181-L198) · [Frontend caller](../../.github/workflows/cd-frontend.yml#L93-L124) · [Backend caller](../../.github/workflows/cd-backend.yml#L87-L118) · [Regression test](../../scripts/cd-freshness.test.mjs#L292-L318)

## ICD-03 · Partially addressed

The guard catches a bucket modification with an empty detail list and a detail explicitly marked `Properties` with no property name. A nonempty detail list can also contain an entry whose `Target` or `Target.Attribute` is absent. The predicate first requires `Attribute === 'Properties'`, so these entries are treated as clean when no other detail trips the guard. CloudFormation marks both fields optional. G1's release notes record a tags change, and the fixture labels its detailed fields as reconstructed. This leaves the treatment of incomplete lifecycle details unverified on AWS and incomplete in the predicate. [Predicate](../../scripts/prepare-release.mjs#L161-L174) · [Current tests](../../scripts/prepare-release.test.mjs#L104-L135) · [Recorded G1 result](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1648-L1661) · [Fixture provenance](../../scripts/fixtures/change-set-g1-removals.json#L1-L2) · [CloudFormation Target field](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChangeDetail.html) · [CloudFormation Attribute field](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceTargetDefinition.html)

Treat a missing target or attribute on a bucket modification as ambiguous and require the guarded dispatch. Add regression cases for both omissions and keep the current test that permits a clearly identified tags-only change.

## Verification

All 417 tooling and toolkit policy tests passed with zero skips. Oxlint with warnings denied, repository formatting, and branch whitespace checks passed. `actionlint` 1.7.12 passed on all workflows with the requested `concurrency.queue` compatibility exception. The commit contains a valid SSH signature. The sandbox denied access to the allowed-signers file, so local verification of the signer's authorization remains incomplete. ICD-02 and ICD-04 retain their hosted rollout checks.
