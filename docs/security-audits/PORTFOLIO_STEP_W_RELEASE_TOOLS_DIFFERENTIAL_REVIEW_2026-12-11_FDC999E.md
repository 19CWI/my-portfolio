# Portfolio Step W and release tools differential security review

## Executive summary

Reviewed `chore/step-w-and-release-tools` in `.claude/worktrees/ses-email-followups` on December 11, 2026. The comparison runs from `ad0cd9833b1956d52b21a089cc66713fb24dda8e`, the merge base with the local `origin/main` ref, to `fdc999e0203c381c0d70796344e229c62582a3e9`. All 11 changed files were reviewed.

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 2 |
| Low | 2 |

**Overall risk** Medium. **Recommendation** Conditional. Address the two freeze-helper findings before adopting it for production toolkit operations. The apex TXT permission withdrawal narrows the CloudFormation role as intended, and the deployment-state refresh addresses the stale checkout case in both Infra CD call sites. The Step W rollout remains conditional on the live prerequisites in the plan.

The highest-risk change is a new administrator CLI that creates, deletes and executes toolkit change sets. Its local blast radius is one CLI, with an account-level staging bucket policy and the release verification flow downstream. The review found four coverage gaps corresponding to the findings. The full root tooling suite passed all 460 tests.

## What changed

All six commits landed on December 11, 2026.

`ad0cd98` → `e6e5001` → `4e2cade` → `4483d2e` → `10f21a3` → `eddaa32` → `fdc999e`

| Commit | Change |
| --- | --- |
| `e6e5001` | Removes the temporary apex TXT statement and updates scoped Route 53 assertions. |
| `4e2cade` | Adds the administrator CLI for freezing and reopening asset publication. |
| `4483d2e` | Adds an operator CLI for reviewing application change sets. |
| `10f21a3` | Broadens pre-execution cleanup after the freeze CLI has obtained an ARN. |
| `eddaa32` | Refreshes the main tracking ref before deploy-state compares deployment records. |
| `fdc999e` | Wraps a deploy-state header comment. |

| File | Added | Removed | Change risk | Affected surface |
| --- | ---: | ---: | --- | --- |
| `README.md` | 14 | 4 | Low | Operator instructions before approval and reopening |
| `infra/bootstrap/README.md` | 12 | 6 | Low | Toolkit update procedures and Step W prerequisite |
| `infra/bootstrap/freeze-assets.mjs` | 302 | 0 | High | Administrator, `PortfolioToolkit`, staging bucket policy |
| `infra/bootstrap/freeze-assets.test.mjs` | 469 | 0 | Low | Freeze lifecycle stubs |
| `infra/bootstrap/policy.test.mjs` | 43 | 16 | Low | Synthesized IAM statements and normalized DNS matching |
| `infra/bootstrap/portfolio-mail-domain-policy.json` | 0 | 12 | High | One CloudFormation execution role and the apex TXT record set |
| `package.json` | 1 | 1 | Low | Root tooling test entry point |
| `scripts/deploy-state.mjs` | 8 | 3 | High | Infra CD plan and completion, two component chains |
| `scripts/deploy-state.test.mjs` | 80 | 3 | Low | Fetch success, failure and real Git history |
| `scripts/review-change-set.mjs` | 263 | 0 | High | Scoped CloudFormation reads, approval evidence and local files |
| `scripts/review-change-set.test.mjs` | 311 | 0 | Low | Operator review stubs and guard parity |
| **Total** | **1,503** | **45** | | **11 files** |

## Findings

### M-01 · The freeze gate does not verify the proposed toolkit template

**Medium · High confidence · `4e2cade` · One administrator CLI**

`infra/bootstrap/freeze-assets.mjs:L83–117`, `L198–234`, `L247–265`

The helper downloads the deployed template, stages it at a fixed file path shared across profiles and regions, and passes that path to the AWS CLI. The gate compares parameter values and a coarse resource row. It checks for an in-place change to `StagingBucketPolicy`, but never reads the template attached to the change set or compares it with the deployed template. The same row summarizes both a parameter-driven change and a change to the bucket policy document itself. The final check confirms the stack status and parameter value only.

This matters if the staged file changes before the CLI reads it, or if a concurrent toolkit update changes the deployed template between the original read and change-set creation. When the only reported resource difference is the bucket policy, the helper can get a green gate and operator confirmation for a change that also alters policy statements. Establishing that impact requires an administrator using the helper and a mismatched or stale template. The application release verifier applies its effective freeze check during Infra CD execution. The toolkit helper checks only stack status and the parameter after updating either direction. See `scripts/verify-release-assets.mjs:L84`, `L253–274`. [CloudFormation GetTemplate API](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_GetTemplate.html)

Create the update using the live template directly through CloudFormation, with `FreezeAssets` as the only override and explicit previous-value settings for the other parameters. Compare the exact proposed template to the current deployed template before prompting, and require the same stack identifier and an executable change set. If local staging remains, use an isolated directory per invocation. Add a gate test where the expected summary row accompanies a different template. The existing tests validate the row and parameter shape, but exercise no proposed-template comparison. [AWS CloudFormation change-set creation](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets-create.html)

### M-02 · A change set can survive a failed create-and-wait command

**Medium · High confidence · `4e2cade`, `10f21a3` · One administrator CLI and its next retry**

`infra/bootstrap/freeze-assets.mjs:L164–195`, `L220–245`, `L268–272`

The cleanup added in `10f21a3` works only once `arn` has been assigned. AWS CLI `deploy` creates the change set and waits for it before printing the success line containing the ARN. If creation returns successfully but waiting fails before that line, CloudFormation can retain a change set while the helper lacks the identifier required for cleanup. A set that subsequently becomes `AVAILABLE` blocks the next freeze or reopen attempt and still needs an administrator to identify and dispose of it. An unsuccessful command also loses its failure status in the helper because stdout and stderr are combined and sent through the same ARN parser as success output. The baseline manual procedure required a successful deploy and a new ARN. [AWS CLI deploy implementation](https://github.com/aws/aws-cli/blob/v2/awscli/customizations/cloudformation/deploy.py#L371-L417), [AWS CLI create and wait implementation](https://github.com/aws/aws-cli/blob/v2/awscli/customizations/cloudformation/deployer.py#L150-L193)

Use a unique, caller-owned change-set name and a structured create response. Capture ownership before waiting, reconcile ambiguous create responses against that same name and stack, and keep a failed command in the stop path. Use the owned identifier for cleanup on pre-execution failures. Preserve the existing caution after an execute request, where a failed response can be ambiguous. Test successful creation followed by a waiter error and verify that execution stays unreachable and cleanup targets only the owned set. The current cleanup tests begin after an ARN is available or assert refusal when deploy output lacks an ARN. See `infra/bootstrap/freeze-assets.test.mjs:L326–370`, `L405–469`.

### L-01 · The reviewer's shareable output includes unstructured AWS diagnostics

**Low · High confidence in the output path, conditional disclosure · `4483d2e` · One operator CLI**

`scripts/review-change-set.mjs:L24–28`, `L155–165`, `L254–261` and `README.md:L595–600`

The runbook says the terminal output can be shared without values. When an AWS command fails, the reviewer logs subprocess stdout and stderr after masking ARNs and 12-digit numbers. Other strings in those diagnostics remain readable. The top-level catch also prints original exception text, which can include input fragments on a JSON parse failure. The consequence is disclosure of any private value present in such a failure if the operator subsequently shares the output. The normal success path omits property and parameter values and the review found no evidence of a live disclosure. The branch's error test asserts ARN and account redaction using a change-set lookup error. See `scripts/review-change-set.test.mjs:L297–310`.

Use fixed messages with the operation and an allowlisted error category in the shareable stream. Keep any detailed diagnostics in a private channel and label them accordingly. Add a harmless sentinel to failure-path tests and assert that it stays out of the shareable output.

### L-02 · Reusing a review label can leave mixed or stale evidence

**Low · High confidence · `4483d2e` · One operator CLI and its saved approval evidence**

`scripts/review-change-set.mjs:L63–64`, `L191–208`, `L227–235`

The reviewer writes `change-set.json` into a reusable label directory before validating the stack and execution status, then saves both templates after the reads succeed. A rejected or interrupted second review under the same label can leave its change-set file next to both templates from the previous run. Concurrent calls can also target the same three names. An operator opening the saved folder as one approval record can see evidence from different change sets. The pipeline still independently checks the exact prepared ARN and template before execution. See `.github/workflows/cd-infra.yml:L212–231` and `scripts/verify-release-assets.mjs:L253–274`.

Validate before publishing files, use a fresh directory per reviewed change-set ID, and publish a complete bundle with its provenance together. Use the in-memory change set and template for the guard evaluation and reject collisions or keep separate versions. Add a test that performs a successful review and then a failed review with the same label and verifies the earlier evidence remains coherent. Existing tests use a fresh directory for every run and check that a refused review skips the template requests. See `scripts/review-change-set.test.mjs:L162–182`, `L281–295`. Node's file mode applies on creation and relies on inherited ACLs for Windows privacy, so treat the raw snapshots as private workstation data. [Node.js file permissions](https://nodejs.org/api/fs.html#fsopenpath-flags-mode-callback)

## Baseline controls and history

- **Apex TXT permission.** Baseline blame attributes `ApexSpfRecord` to `cc582283` (`ad0cd98:infra/bootstrap/portfolio-mail-domain-policy.json:L68–79`). It was a temporary allow for the hosted-zone apex and TXT type. At head, the remaining mail statements cover the DKIM selectors, MAIL FROM and DMARC, and the application execution policy's Route 53 statements cover site address records and pinned validation CNAMEs. The removal narrows access for the one role to which the mail policy is attached. See `infra/bootstrap/toolkit.mjs:L248–250`, `L480–501`, `infra/bootstrap/portfolio-execution-policy.json:L318–357`, and `infra/bootstrap/policy.test.mjs:L747–807`. [Route 53 record-set permissions](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resource-record-sets-permissions.html)
- **Step W sequencing.** The retained apex SPF declaration is in `infra/lib/constructs/mail-domain.ts:L127–135`. `RetainExceptOnCreate` preserves the resource in ordinary deletion paths but permits cleanup on rollback of its initial creation. Withdrawing the grant early can therefore interfere with creation or that rollback. The plan requires the release and rollback paths to settle and the assets to reopen before the IAM update. The tracked plan records authoritative DNS observations and leaves W unchecked. The branch establishes the desired policy, while the applied policy and current stack state remain unverified. See `docs/superpowers/plans/2026-12-11-ses-email-followups.md:L300–341`, `L628–651`. [CloudFormation DeletionPolicy](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html), [UpdateReplacePolicy](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-updatereplacepolicy.html)
- **Release authority.** Baseline IAM trust binds the pipeline roles to the respective production environments and workflows on `main`. The prepare role handles application change-set preparation. The approved execute job verifies the asset freeze, exact template, parameters and assets before it executes the verifier's ARN. The toolkit administrator controls `FreezeAssets`, which toggles a staging bucket policy deny for all principals. The review CLI is advisory and its zero exit for a replayed tripped guard is explicit and tested. See `infra/bootstrap/toolkit.mjs:L30–49`, `L112–135`, `L401`, `L449–462` and `.github/workflows/cd-infra.yml:L129–159`, `L212–231`.
- **Deploy-state correction.** `95745cd` introduced the deployment record and ancestry reads. `09dc621` hardened record validation, CSP checks and merge traversal. At `eddaa32`, `pendingDeploys` refreshes `origin/main` before comparing history. This follows `scripts/cd-freshness.mjs:L128–149` and addresses the documented false pending result for an overtaken run. A failed fetch reports both components pending and makes the completion call fail. A successful fetch updates the tracking ref under the normal checkout ref mapping, which the real-Git test exercises. Custom remote ref mappings lie outside that test. See `scripts/deploy-state.mjs:L24`, `L85`, `L289–295`, `L336–349`, `scripts/deploy-state.test.mjs:L641–673`, and the rollout plan at `L640–649`. [Git fetch ref mapping](https://git-scm.com/docs/git-fetch#_configured_remote_tracking_branches)

## Blast radius

Production call sites exclude tests and documentation. The runtime count includes entry points invoked by workflows or operators, while downstream decisions are counted separately.

| Change | Direct reach | Downstream effect | Priority |
| --- | --- | --- | --- |
| Toolkit `freezeGate` and `main` | One gate call in the module, one admin CLI, zero workflow invocations | One toolkit stack and its staging bucket policy, supporting the application release verifier | P2, high-risk change with low caller count |
| Mail-domain IAM policy | One managed policy attachment on the CloudFormation execution role | One declared apex TXT record set, plus the remaining mail grants checked for preservation | P2, high-risk change with low caller count |
| Operator review `main` | One local CLI, zero workflow invocations | One manual approval decision per use, three local evidence files, shared guard logic | P2, high-risk change with low caller count |
| `pendingDeploys` | One production call from its CLI, two CLI invocations in one workflow, two internal `onMain` checks | Two component chain decisions and one final completion decision | P2, high-risk change with low caller count |

The application flow is plan → operator review and toolkit freeze → approved execute → backend and frontend chains as needed → completion. The plan and completion jobs both call deploy-state. The freeze helper's short caller list still reaches the bucket policy used by application release verification. See `.github/workflows/cd-infra.yml:L77–81`, `L215–231`, `L238–306`.

## Test coverage and validation

| Area | Covered | Remaining gap |
| --- | --- | --- |
| Freeze helper | Positive and negative gate shapes, preflight, operator confirmation, post-ARN failure cleanup and ambiguous execute failure | Proposed template identity and cleanup when creation succeeds before wait fails |
| Review helper | Argument validation, scope, row details, pagination, guard parity, return codes and ARN/account masking | Unstructured error content and evidence consistency across repeated labels |
| IAM withdrawal | Exact statement inventory, apex TXT denied under sample and real-domain substitutions, DMARC preserved, policy size | Effective deployed policy and the rollout prerequisite are operational checks |
| Deploy-state | Fetch order, fetch failure, ordinary remote tracking, and real Git with a newer commit after the run began | Workflow execution with live credentials and production state remains unverified |

The four focused suites passed 143 tests. The complete `test:tools` Node command passed all 460 tests with zero failures or skips on Node 26.14.0. The pnpm wrapper could not verify its pinned version because the registry fetch failed, so the test command from `package.json` ran directly. The coverage assessment maps test cases to behavior. `git diff --check ad0cd98...fdc999e` passed.

## Disposition

- Resolve M-01 and M-02 before making the freeze helper the production operator path. Pair each change with its targeted regression coverage.
- Resolve L-01 before sharing review output from failed runs and L-02 before treating the saved directory as approval evidence across repeated reviews.
- Confirm the Step W rollout prerequisites from the existing plan before applying the narrowed toolkit policy, then verify the applied policy omits `ApexSpfRecord` and the live apex SPF record still resolves as expected.

## Methodology and limits

The repository has 276 tracked files, including 188 scripts, source and configuration files after excluding the workspace manifest and lockfile. The review was focused on the full 11-file diff and followed the sensitive paths through the existing workflow, IAM policy, release verification, guard and mail construct. Baseline context came from Git tree reads, path history and blame. Findings rely on source inspection, test coverage and documented AWS, Node and Git behavior. Confidence is high in the code paths and conditional for effects that depend on live CloudFormation timing, local permissions or operator actions. Live AWS and GitHub state remain unverified.
