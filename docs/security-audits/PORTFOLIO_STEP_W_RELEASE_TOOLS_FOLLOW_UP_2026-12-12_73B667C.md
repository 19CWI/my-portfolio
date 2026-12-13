# Portfolio Step W and release tools security follow-up

**Reviewed December 12, 2026** · `chore/step-w-and-release-tools` · `73b667c6fcb0cf6105fc676e7744983b6eb9cef3`

## Summary

Both findings from the [previous follow-up](PORTFOLIO_STEP_W_RELEASE_TOOLS_FOLLOW_UP_2026-12-12_E6D04AA.md) are closed in the reviewed code. The freeze helper binds approval to the CloudFormation-issued ARN, blocks existing in-flight change sets, and attempts a bounded cleanup if the service initially refuses deletion. The additional prompt fix routes EOF and terminal Ctrl-C through the same cleanup. A local check exercised both prompt cases through `main` with stubbed AWS calls.

**Recommendation** Approve this remediation on the reviewed code. Live AWS validation remains pending for the first operator run. No new security findings were identified.

## Scope and history

The follow-up compares `e6d04aa` with `73b667c`. It covers four files, three commits, 426 additions and 60 deletions. The branch is 14 commits ahead of the local `origin/main` ref at `ad0cd98`. No local remote-tracking ref contains the reviewed head.

| Commit | Reviewed change |
| --- | --- |
| `a681829` | Commits the previous audit. |
| `53bc367` | Pins the change-set ARN, blocks pending and executing changes, and retries deletion once after an invalid-status response. |
| `73b667c` | Handles prompt EOF and SIGINT and clarifies the manual recovery instructions. |

The production code change is confined to one administrator CLI, with zero automated workflow callers. Its privileged boundary remains the `PortfolioToolkit` change set and the staging bucket policy, which the application release verifier checks independently.

## Disposition

### F-01 · Closed · Execution is bound to the change set that passed review

The branch at `e6d04aa` looked up the change set by name before and after confirmation. The current code parses the create response, validates that the ARN names the generated change set, and uses the ARN for the waiter, description, proposed template, execution, and cleanup. Before prompting, the gate requires the described change-set ID to equal the create response's ID. It also requires the same stack ID in create, describe, preflight and the current stack read. The generated name remains the cleanup fallback when the create outcome is unknown. See `infra/bootstrap/freeze-assets.mjs:L112–140`, `L211–221`, `L308–350`. [CreateChangeSet response](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html), [Waiter ARN input](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/change-set-create-complete.html), [GetTemplate ARN input](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_GetTemplate.html)

The happy-path test asserts that every later change-set call uses the created ARN. Additional cases refuse malformed responses, an unexpected change-set ID and a mismatched stack ID. See `infra/bootstrap/freeze-assets.test.mjs:L362–428`, `L496–518`, `L628–655`.

### F-02 · Closed · Preflight blocks in-flight sets and cleanup retries

The branch at `e6d04aa` checked only `AVAILABLE` and issued a single delete. The current preflight also refuses `CREATE_PENDING`, `CREATE_IN_PROGRESS` and `EXECUTE_IN_PROGRESS`. If the first cleanup attempt returns `InvalidChangeSetStatus`, the helper waits once and retries deletion once on the owned identifier. It reports a failed retry after the original failure. Tests cover each blocking state, successful retry, a set that disappears, and a second delete failure. See `infra/bootstrap/freeze-assets.mjs:L24–25`, `L220–246`, `L258–276` and `infra/bootstrap/freeze-assets.test.mjs:L447–474`, `L564–626`. [ChangeSetSummary states](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ChangeSetSummary.html), [DeleteChangeSet errors](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DeleteChangeSet.html)

An interruption during an AWS command can still leave work in CloudFormation. The original invocation prints its generated name for administrator recovery. The waiter is bounded and can fail without a terminal status, so the operator should use the actual CloudFormation state when interpreting the recovery steps. If execute may have been submitted, check the stack and change-set execution status before attempting deletion. See `infra/bootstrap/README.md:L289–296`. [AWS CLI waiter behavior](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/change-set-create-complete.html), [CloudFormation execution behavior](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ExecuteChangeSet.html)

### Prompt abandonment · Verified locally

`ask` now rejects on readline's `close` and terminal `SIGINT`. `main` handles that rejection before its execute call, attempts cleanup, and returns exit 1. The committed tests cover EOF at the prompt and cleanup on a rejected prompt. An additional local check drove both EOF and terminal Ctrl-C through the actual `ask` and `main` functions with stubbed AWS responses. Each path returned 1, made one delete call using the issued ARN, made zero execute calls, and kept the ARN out of the captured logs. See `infra/bootstrap/freeze-assets.mjs:L347–362`, `L377–388` and `infra/bootstrap/freeze-assets.test.mjs:L760–768`, `L804–814`.

## Merge and live verification

The root `package.json` change matches both component deploy workflows on push to `main`. If the backend deploy is rejected and the live alias still records an older ancestor, a later Infra CD plan can mark the backend pending because `package.json` is in the backend history scan. It chains backend CD only when the plan succeeds and Infra execution succeeds or is skipped. The chained deploy still has its own `prod` approval. See `scripts/cd-freshness.mjs:L25–33`, `scripts/deploy-state.mjs:L183–231`, `.github/workflows/cd-infra.yml:L238–251`, and `.github/workflows/cd-backend.yml:L85–94`.

AWS documentation confirms the response fields, waiter ARN input, and invalid deletion state handled by the code. The actual CLI response, waiter, staging policy behavior and cleanup timing in the production account remain unverified. The apex TXT withdrawal still depends on the existing Step W rollout prerequisites.

## Verification

The root tooling command from `package.json` ran directly with Node 26.14.0 and passed all 484 tests, with zero failures and zero skips. The worktree's Oxlint passed with `--deny-warnings`. `git diff --check e6d04aa...73b667c` passed. The workspace was clean at intake. AWS behavior was reviewed against official documentation and exercised locally with stubs.
