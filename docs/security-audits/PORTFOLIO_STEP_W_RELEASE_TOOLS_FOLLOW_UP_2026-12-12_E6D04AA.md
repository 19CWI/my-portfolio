# Portfolio Step W and release tools security follow-up

**Reviewed December 12, 2026** · `chore/step-w-and-release-tools` · `e6d04aae62d16b530dd0be09ebb0792c76a78109`

## Summary

The proposed-template check, the separation of review diagnostics, and the isolation of review bundles address M-01, L-01, and L-02 from the [original review](PORTFOLIO_STEP_W_RELEASE_TOOLS_DIFFERENTIAL_REVIEW_2026-12-11_FDC999E.md). M-02's lost-ARN failure path is addressed. Cleanup still depends on CloudFormation accepting the delete request, and preflight does not detect a change set that is still being created.

**Recommendation** Conditional for production use of the freeze helper. Bind confirmation to the exact change-set ARN before the first live freeze. Record how to recover an interrupted or still-pending change set. The review helper's original findings are closed on the reviewed code.

| Severity | Remaining follow-up findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 0 |
| Low | 2 |

## Scope and history

The follow-up compares `fdc999e`, the original audit head, with `e6d04aa`. It covers eight files and five commits, with 942 lines added and 348 removed. The branch is 11 commits ahead of local `origin/main` at `ad0cd98`. No remote ref in the local repository contains the reviewed head.

| Commit | Reviewed change |
| --- | --- |
| `103426f` | Records the original audit. |
| `de9b487` | Uses CloudFormation's previous template, compares the proposed template and stack ID, and attempts cleanup by generated name. |
| `43383fa` | Isolates private diagnostics, saves separate review bundles, and evaluates the guard in memory. |
| `b986d12` | Hoists the broken-fetch test stub for lint. |
| `e6d04aa` | Preserves a change set on an explicit name collision and reserves fresh review directories with exclusive creation. |

The new code still reaches one toolkit administrator CLI and one advisory review CLI. Neither is a workflow call site. The deploy-state correction still has two existing Infra CD calls, at `.github/workflows/cd-infra.yml:L81` and `L306`. No production logic changed in its lint follow-up.

## Original findings

| Finding | Disposition | Evidence at `e6d04aa` |
| --- | --- | --- |
| **M-01** · Proposed toolkit template was unchecked | **Closed for the original defect.** See F-01 for the separate execution identity regression. | `freeze-assets.mjs:L227–255` removes the shared template file and sends the target value plus previous-value settings. `L98–119` requires the stack ID, structural template equality, one parameter change and the expected resource row. Tests reject the expected row with a changed template or stack ID at `freeze-assets.test.mjs:L455–478`. |
| **M-02** · Helper could lose the identifier before cleanup | **Original failure path addressed.** Cleanup still has the service-state limitation in F-02. | `freeze-assets.mjs:L188–205`, `L236–265` establishes the name before creation and stops on every nonzero command. Explicit `AlreadyExists` suppresses cleanup for a conflicting name. Tests cover create failure, a missing set, name conflict and wait failure at `freeze-assets.test.mjs:L398–453`. |
| **L-01** · Shareable output included raw AWS diagnostics | **Closed.** | `scripts/review-change-set.mjs:L234–252`, `L332–349`, `L363–368` emits a fixed category and keeps failure text in a local log. Sentinel tests check AWS errors, malformed JSON, and the unexpected-error path at `scripts/review-change-set.test.mjs:L355–394`. Raw diagnostics rely on the workstation's filesystem permissions, including inherited Windows ACLs. |
| **L-02** · Reused labels mixed review evidence | **Closed.** | `scripts/review-change-set.mjs:L184–205`, `L280–327` validates the set and reads both templates before saving, creates a fresh directory even if an existing one is empty, includes a provenance file and evaluates the guard in memory. Tests cover earlier evidence surviving a failed repeat, numbered siblings, an empty existing directory and the in-memory guard at `scripts/review-change-set.test.mjs:L406–504`. A failed local write can still leave an incomplete fresh folder. The CLI reports success only after its writes and review finish. |

## Follow-up findings

### F-01 · Execution can resolve a different change set after confirmation

**Low severity · High confidence in the identifier mismatch · Introduced in `de9b487`**

The freeze tool discards the structured `CreateChangeSet` response and never retains the `ChangeSetId` returned by `DescribeChangeSet`. Its template lookup and execute call resolve the same name against `PortfolioToolkit` at separate times, with a human confirmation prompt before execution. A separate authorized toolkit operation that replaces a change set under the same name could leave the confirmation attached to a different object. The generated name and required toolkit permissions limit exposure. This is a regression from `fdc999e:infra/bootstrap/freeze-assets.mjs:L245–261`, which used the same AWS-issued ARN for description and execution. See `infra/bootstrap/freeze-assets.mjs:L193`, `L258–285` and the happy-path test at `infra/bootstrap/freeze-assets.test.mjs:L310–369`. [CreateChangeSet response](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html), [DescribeChangeSet response](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeChangeSet.html), [ExecuteChangeSet inputs](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ExecuteChangeSet.html)

Parse and retain the ARN from successful creation. Use that ARN for waiting, description, proposed-template retrieval, execution and cleanup when available. Verify the described ID and stack match the create response and the preflight stack. Keep the generated name for reconciling a create call whose outcome is unknown. Assert ARN use across the happy path.

### F-02 · A change set that is still being created can survive cleanup and pass the next preflight

**Low severity · High confidence in the control flow · `de9b487`, with the preflight predicate inherited from `4e2cade`**

When a create or waiter call fails, the helper tries one delete. CloudFormation can return `InvalidChangeSetStatus` while creation is in progress. The helper logs the failed delete and stops. If an operator reruns before the earlier set becomes `AVAILABLE`, the preflight skips that earlier set because it checks only `ExecutionStatus === 'AVAILABLE'`. A Ctrl-C can leave the same pending state because the helper has no interrupt cleanup. The abandoned set can later become available and require operator cleanup. The existing tests cover a failed delete and an available set separately. See `infra/bootstrap/freeze-assets.mjs:L194–205`, `L216–226`, `L265`, `L291–296` and `infra/bootstrap/freeze-assets.test.mjs:L373–388`, `L567–588`. [DeleteChangeSet errors](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DeleteChangeSet.html), [DescribeChangeSet execution states](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeChangeSet.html)

Block preflight for pending toolkit change sets as well as available ones. Document the generated change-set name and the recovery path after a failed delete or interruption. If the tool retries cleanup, bound the retry to the owned set and treat service confirmation as the deletion result. Add coverage for an in-progress set and a failed deletion following a waiter error.

## Merge and rollout

- The root `package.json` diff matches both direct push workflows when the branch merges into `main`. Approval can cause production writes even if the build bytes match. Frontend CD republishes pages and updates its release record, and backend CD refreshes the live alias description even when it reuses the same version. See `.github/workflows/cd-frontend.yml:L8–26`, `.github/workflows/cd-backend.yml:L9–27`, `scripts/frontend-deploy.mjs:L184–225`, `L270–273`, and `scripts/backend-deploy.mjs:L420–436`.
- The branch still narrows the desired apex TXT policy as reviewed. Applying that policy depends on the existing Step W rollout prerequisites. The deployed policy, freeze/reopen behavior and first live application change-set review remain unverified.

## Verification

The follow-up used Git diff and blame, the existing audit baseline, local tooling tests and lint, and AWS's documented response and status contracts. The root tooling command from `package.json` ran directly with Node 26.14.0 and passed all 475 tests, with zero failures and zero skips. The worktree's Oxlint 1.96.0 passed with `--deny-warnings`. `git diff --check fdc999e...e6d04aa` passed. The workspace was clean at intake. Live AWS behavior remains unverified.
