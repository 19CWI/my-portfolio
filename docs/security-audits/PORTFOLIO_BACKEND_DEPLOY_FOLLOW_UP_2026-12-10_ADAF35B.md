# Backend deployment differential review follow-up

Reviewed December 10, 2026 on `feat/backend-deploy` at `adaf35be946a426bf13b5eaddf869534878f25b8`. The follow-up covers `2770449..adaf35b`, including `01119208d205e7e505c5d6ed4130541b8f7af496` and the plan update in `adaf35b`. The full branch still diverges from the local `origin/main` at `e751df9`. Both follow-up commits contain SSH signatures. [Original H2 differential review](PORTFOLIO_BACKEND_DEPLOY_DIFFERENTIAL_REVIEW_2026-12-09_2770449.md)

## Decision

**Hold the H2 PR in its current form.** The code now blocks backend writes on the committed `function` stage and the plan correctly moves H4 before H3. The operator README still says H3 must precede H4, the runtime stage gate accepts failed CloudFormation states, and rollback still lacks a rule for which published versions are trusted recovery targets. H3 remains absent from the branch, so these gaps have no new automatic production entry point at this revision.

## Finding disposition

| Finding | Disposition | Evidence |
| --- | --- | --- |
| H2-01 · candidate exposed before smoke | **Partially resolved** | The stack now publishes `ContactOrigin`. Both CLI paths reject a missing output, the `function` stage, and an in-progress update. Failed stack states can still pass, and the operator README contradicts the new rollout order. |
| H2-02 · concurrent writes | **Alias and publication checks verified** | Both alias writers use the revision captured by `GetAlias`. `PublishVersion` uses the matching ZIP hash and the observed `$LATEST` revision. The first upload remains unconditional. |
| H2-03 · rollback eligibility | **Partially resolved** | The target must pass the current probe and match the `$LATEST` configuration projection. Published versions still have no promotion history or eligibility check. |
| H2-04 · generic 400 accepted | **Resolved** | The script requires the contact-specific response shape and refuses a generic 400 or a missing field error. Parse errors use fixed diagnostics. |
| H2-05 · missing deploy freshness path | **Resolved in the helper** | A deploy-helper-only commit supersedes backend and infra in the fixture. H3 still needs matching push filters. |
| H2-06 · incomplete configuration comparison | **Accepted for this stack** | The added settings cover the applicable gap and one test keeps README and script field lists aligned. The code comment should describe the supported contact projection. |
| H2-07 · rollback command omits stack | **Resolved** | The success summary preserves an alternate stack and has a regression test. |

## H2-01 · Remaining high-risk rollout gap

The `ContactOrigin` output is set from the same configuration that selects the CloudFront origin (`infra/lib/portfolio-stack.ts:48–57,159–161`). In `scripts/backend-deploy.mjs:139–164`, however, the status gate rejects only strings ending in `_IN_PROGRESS`. `UPDATE_FAILED` and `UPDATE_ROLLBACK_FAILED` pass the predicate. In those states, CloudFormation allows partial resource changes to remain, so an alias-valued stack output cannot establish which origin CloudFront actually serves. If the deployed origin and output disagree, an authorized run can again upload to the serving `$LATEST` before smoke. The existing stage tests cover missing and non-alias outputs and in-progress status. Add failed-status cases with an alias-valued output. [CloudFormation stack status definitions](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/view-stack-events.html) · [CloudFormation failed update recovery](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-continueupdaterollback.html)

The new H4 plan requires the version 1 code and configuration check before cutover (`docs/superpowers/plans/2026-12-02-publication-and-cicd.md:2379–2395`). The operator runbook still requires backend CD to have already promoted `live` (`README.md:505–509`). The script expressly prohibits that order. Releasing step 4 also introduces the comparison as applicable only after the alias stage (`README.md:321–340`). A reviewer reading the runbook has no consistent path to validate version 1 and switch the origin.

Require a known stable stack status, with unrecognized or failed states refusing before Lambda writes. Align the README with H4 before H3 and give the pre-cutover comparison an explicit entry point while `function` still serves. Coordinate manual origin changes and backend writes under one operator procedure. Hold uploads through cutover recovery and verify the actual deployed CloudFront origin before resuming them. A stack status read by itself cannot coordinate two writers.

## H2-03 · Remaining medium-risk rollback gap

`rollback` checks that the version exists, compares its configuration with `$LATEST`, invokes it, and conditionally moves `live` (`scripts/backend-deploy.mjs:365–394`). The tests establish refusal when the target fails the probe today (`scripts/backend-deploy.test.mjs:485–514`). Publication occurs before smoke and promotion (`scripts/backend-deploy.mjs:286–325`). A published candidate left behind by a failed or interrupted release can pass a later probe and become eligible despite never having served. An old candidate can also still pass the validation probe after a security fix changes unrelated handler behavior. The probe confirms the rejection path for an empty request. It provides no release history or evidence that accepted submissions work.

Using `$LATEST` as the only reference can also rule out a previously healthy target after an infrastructure update changes the staged configuration while `live` continues to run its existing snapshot. Some configuration changes should intentionally prevent a rollback. The release policy needs to distinguish those changes from unrelated staging drift, and the printed recovery command should reflect that policy.

For routine rollback, require a recorded previously promoted target that remains eligible, including a bootstrap record for H4’s version 1. Retain the fresh smoke and the conditional alias write. Document when a staged configuration change intentionally requires a forward fix. If maintainers choose a narrower policy, record the accepted risk of selecting unpromoted or superseded versions and keep routine recovery and exceptional recovery distinct.

## Other follow-through

- **H2-02.** The new preconditions protect the specific publish and alias operations. `update-function-code` still runs without `--revision-id` at `scripts/backend-deploy.mjs:261–275`, despite the header saying every write is conditional. A separate authorized writer can put newer bytes in `$LATEST` before this upload, and the upload can replace them without a conflict. Bind the upload to a pre-upload function revision or scope the guarantee to publication and alias writes and enforce one writer across GitHub and manual operation. [AWS UpdateFunctionCode](https://docs.aws.amazon.com/lambda/latest/api/API_UpdateFunctionCode.html) · [AWS PublishVersion](https://docs.aws.amazon.com/lambda/latest/api/API_PublishVersion.html) · [AWS UpdateAlias](https://docs.aws.amazon.com/lambda/latest/api/API_UpdateAlias.html)
- **H2-05.** `scripts/cd-freshness.mjs:50–74` and `scripts/cd-freshness.test.mjs:286–294` cover the helper change. The H3 bullet still describes `backend/**` plus `SHARED_PATHS` (`docs/superpowers/plans/2026-12-02-publication-and-cicd.md:2362–2368`). Reference `COMPONENT_PATHS.backend` there, then verify the actual trigger list when H3 lands.
- **H2-06.** Excluding the service-managed runtime patch is reasonable while the function uses automatic runtime updates. Deferring `ConfigSha256` until its behavior is verified is also reasonable. The list at `scripts/backend-deploy.mjs:33–57` is a projection for this provisioned ZIP Lambda. AWS documents additional settings such as `DurableConfig` and `CapacityProviderConfig`. Revisit the field list when the infrastructure starts using them. [Lambda runtime updates](https://docs.aws.amazon.com/lambda/latest/dg/runtimes-update.html) · [AWS GetFunctionConfiguration](https://docs.aws.amazon.com/lambda/latest/api/API_GetFunctionConfiguration.html)

## Independent checks

- All 285 Node tooling tests passed, including the 25 deployment-script tests. The focused infra stack spec passed 52 tests, including synthesis of all three `ContactOrigin` stages.
- The focused backend Lambda spec could not start because SWC rejected the Windows native cache under this sandbox account. The amended handler assertions were inspected. The implementer reports 23 passing backend tests and 115 passing infra tests in their environment.
- `git diff --check e751df9...adaf35b` passed. Review evidence is limited to the local commits, AWS reference documentation and local tests. The CloudFront cutover, real Lambda retry behavior and commit signature verification by GitHub remain outside these checks.
