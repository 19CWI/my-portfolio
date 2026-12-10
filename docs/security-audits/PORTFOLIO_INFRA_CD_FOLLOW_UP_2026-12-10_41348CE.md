# Infrastructure CD security review follow-up

## Decision

**Conditional approval. Address the remaining empty-plan freshness gap before production rollout.** The key separation and archive checks satisfy the original source-level findings. The lifecycle guard works for the tested CloudFormation detail shape. Confirm that response on a validation change set before relying on the guard to protect contact retention.

Reviewed `27bb7dd4bc9b0fa00ce2433f1b1dbe959fd4fe30..41348ce6e9fef1e85825db9e0c3a396b782e6d70` on `feat/fetch-cdk-cli`. The remediation commit changes 11 files, with 415 insertions and 46 deletions, including the baseline report. [Original differential review](PORTFOLIO_INFRA_CD_DIFFERENTIAL_REVIEW_2026-12-10_27BB7DD.md)

| Finding | Disposition | Remaining work |
| --- | --- | --- |
| ICD-01 · Medium | Partially addressed | Check infra freshness when handing an empty plan to the component deploys. |
| ICD-02 · Medium | Addressed in source | Confirm the dedicated pipeline identity and recipients in the hosted environments at rollout. |
| ICD-03 · Medium | Guard verified against local fixtures | Confirm the real lifecycle change detail returned by CloudFormation, or compare the deployed and proposed lifecycle configurations directly. |
| ICD-04 · Low | Addressed in source | Verify the hosted build output and artifact handoff on the first validation run. |

## ICD-01 · Empty plans can still hand off a stale deployment decision

`CONTROL_PATHS.infra` now includes the infra workflow, reusable build, prepare and verify scripts, CLI fetcher, release and archive scripts, and deployment-state logic. The existing execute gate therefore catches infra-control changes that have landed by the time it runs. The plan gate catches changes that have landed by the time planning starts. Six control-only cases exercise this path matching in temporary Git repositories. [Infra control paths](../../scripts/cd-freshness.mjs#L60-L96) · [Control-only history cases](../../scripts/cd-freshness.test.mjs#L292-L317) · [Execute freshness gate](../../.github/workflows/cd-infra.yml#L138-L159)

The remaining gap affects both chained deploys. The plan checks freshness before reading live state, fetching and verifying the artifact, and preparing the change set. It can run for up to 30 minutes. If an infra-only control fix lands after the check and the plan finishes with no stack changes but a pending component, execute is skipped and the corresponding chain remains eligible. Its own freshness check uses only the frontend or backend path set, which excludes infra-only controls. GitHub job-only reruns can also reuse the previous plan's outputs, so a late check confined to the plan job covers freshly completed plans but leaves that retry path open. The remaining exposure concerns a stale component deployment decision under the existing `prod` approvals and publication checks. [Plan entry and timeout](../../.github/workflows/cd-infra.yml#L40-L68) · [Prepare and execute condition](../../.github/workflows/cd-infra.yml#L124-L141) · [Both chain conditions](../../.github/workflows/cd-infra.yml#L238-L265) · [Backend component check](../../.github/workflows/cd-backend.yml#L108-L118) · [Frontend component check](../../.github/workflows/cd-frontend.yml#L114-L124) · [GitHub job rerun behavior](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)

Recheck infra freshness at the empty-plan handoff and carry enough context into the reusable jobs for that check to run before a chained production write, including on a job-only retry. Add coverage for a control-only commit arriving after the plan's initial check. The implementation report says there are no previously queued infra runs. Hosted run history remains unverified.

## ICD-02 · Dedicated release identities

The manual caller selects `owner` and the infra caller selects `pipeline`. A pipeline build requires a recipient distinct from the configured owner recipient. Both infra consumers use `PORTFOLIO_PIPELINE_AGE_IDENTITY` and the runbook places the owner identity on the workstation. The two build callers and two decrypt steps form the affected surface. A local shell smoke test with a stubbed `age` executable confirmed the selected recipient in each caller mode and rejection of a missing or equal pipeline recipient. Hosted secret values and cryptographic decryption with the real keys remain unverified. [Manual caller](../../.github/workflows/deploy.yml#L27-L38) · [Infra caller](../../.github/workflows/cd-infra.yml#L29-L39) · [Recipient selection](../../.github/workflows/release-build.yml#L131-L163) · [Environment setup](../../README.md#L214-L240)

## ICD-03 · Guarded lifecycle modifications

The guard reports an `AWS::S3::Bucket` lifecycle change when a detail identifies the `LifecycleConfiguration` property. The regression test verifies the logical ID in the summary, static and dynamic matches, and clean outcomes for a tags-only bucket change and the same property label on a different resource type. An ordinary infra run still synthesizes expiration on. A detected lifecycle modification fails the plan unless the dispatch explicitly allows guarded changes, after which the usual `prod` approval applies. [Fixed synth input](../../.github/workflows/cd-infra.yml#L29-L38) · [Lifecycle guard](../../scripts/prepare-release.mjs#L161-L207) · [Regression test](../../scripts/prepare-release.test.mjs#L104-L132) · [Workflow stop and approval](../../.github/workflows/cd-infra.yml#L130-L146)

The test supplies the expected `Target.Attribute` and `Target.Name` fields. The guard relies on that exact attribute and name, and AWS marks the API fields optional. If CloudFormation returns an incomplete detail for a lifecycle modification, the new condition cannot distinguish it from an ordinary bucket modification. Before using the guard on a stack with a retention override, capture the detail for an unexecuted validation change set. A deployed-versus-proposed lifecycle comparison would make the acknowledgement independent of the provider's detail fields. [CloudFormation resource target fields](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceTargetDefinition.html)

## ICD-04 · Verification before extraction

The reusable build passes ciphertext and plaintext tar digests through build job and workflow outputs. Both consumers verify the ciphertext before invoking `age`, then let the existing archive helper validate the plaintext digest, paths and entry types before extraction. Both register an exit trap for the temporary identity file. The plan assumes the prepare role after the archive check and CLI fetch, and execute assumes its roles after extraction. The local shell smoke test ran the checked-in shell blocks with stubbed decryption and real tar, SHA-256 and Node checks. It confirmed rejection of each wrong digest, extraction of a release-shaped archive with the expected digests, and removal of the temporary identity file on success and on plaintext verification failure. [Build outputs](../../.github/workflows/release-build.yml#L26-L65) · [Plan consumer and prepare role](../../.github/workflows/cd-infra.yml#L94-L123) · [Execute consumer and role](../../.github/workflows/cd-infra.yml#L183-L211) · [Archive helper](../../scripts/artifact-archive.mjs#L42-L76)

## Verification

- All **416 tooling and toolkit policy tests passed** with zero skips. Oxlint with warnings denied, repository formatting, and the commit-range whitespace check passed.
- The offline workflow smoke test used the checked-in shell blocks, synthetic inputs and an `age` stub. The Windows sandbox blocked the installed age executable. The smoke test verified wiring and archive handling. GitHub runner inputs, actual age decryption, environment configuration and AWS behavior remain rollout verification.
- Git reported a good SSH signature on `41348ce`. The sandbox denied access to the allowed-signers file, so signer authorization could not be established locally.
