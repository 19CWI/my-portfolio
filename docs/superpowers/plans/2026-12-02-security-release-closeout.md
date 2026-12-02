# Security Release Close-out Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended: almost every step is an operator command with a pasted result, so a fresh subagent per task gains nothing) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the security release (ROADMAP P0 #1–#3): the contact Lambda fix is live and one
synthetic submission yields exactly one owner email; the leftover old site bucket is gone; every
finding of the 2026-11-30 differential review is closed against its tests and recorded live
evidence, with the deployed commit and change-set ARNs written down.

**Architecture:** No application code changes. The agent and the operator work side by side: the
operator runs every AWS command (profile `admin`, or the `portfolio-prepare` /
`portfolio-execute` operator profiles, region `us-east-1`) and pastes the output back; the agent
runs repo tests, read-only `curl` and `gh` checks, parses the pasted output, and decides each
stop/go gate. Task 1 is a read-only inventory that decides whether a release is still needed
(Branch A: already deployed, verify only; Branch B: release through README › Releasing). The only
repository changes are records: the remediation plan, ROADMAP, the committed `TODO.md`, and (if
Task 1 shows it was the vehicle) the SES configuration-set plan's Part B checkboxes.

**Tech Stack:** AWS CLI v2, CloudFormation change sets through `PortfolioToolkit`, AWS WAF v2,
CloudWatch, S3, `gh`, `jq`, `curl`, Node 24 / pnpm 11 (`pnpm test:tools`, Vitest).

**Spec:** [ROADMAP.md › P0 #1–#3](../../../ROADMAP.md),
[the differential review](../../security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md), and
[the remediation plan](2026-12-01-security-audit-remediation.md) whose checkboxes this plan closes.
Operator rollout style follows
[the SES configuration-set plan › Part B](2026-12-01-ses-configuration-set.md).

## Open questions (operator decides before the task that needs it)

| #   | Question                                                                                                                                                                                                                                              | Default if you don't answer                                                           | Needed by |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------- |
| Q1  | Are prior validation records available for the signed-origin rejection, WAF limits and rule priority that ROADMAP #3 asks to verify?                                                                                                                  | Record available evidence and leave any unverified behavior open.                     | Task 4    |
| Q4  | Several remediation-plan boxes describe paths that were superseded when the stack was deleted and recreated (Releases 1–3 of Task 4, the isolated validation stack). Tick them with an "N/A — superseded" note, or leave them unticked with the note? | Tick with a bold **N/A (superseded)** note, so the checklist reads closed.            | Task 6    |
| Q5  | `TODO.md` is committed with an older text, and your main checkout has an uncommitted rewrite. Should the branch use a copy of your rewrite for the records update?                                                                                    | Update the branch's committed version and preserve the main checkout's local rewrite. | Task 6    |
| Q6  | Does the old site bucket contain assets or older versions you want to retain? If so, which versions should the backup include?                                                                                                                        | Pause before deletion until the operator confirms retention and any backup.           | Task 5    |
| Q7  | Teardown of `~/.portfolio-migration`: reinstall the pinned CDK CLI per README (step 3 of the workstation setup, integrity-checked) or move the existing extracted copy?                                                                               | Reinstall per README into `~/portfolio-cdk-cli`.                                      | Task 7    |
| Q8  | Which migration leftovers can the operator remove after preserving the release records and artifacts?                                                                                                                                                 | Retain each target pending explicit approval.                                         | Task 7    |

## Facts found while writing this plan (2026-12-02, `main` = `<pre-purge commit>`)

These contradict or sharpen ROADMAP/TODO. The executor re-checks them in Task 1 rather than trusting
either source.

1. **#1 may already be deployed.** ROADMAP and `TODO.md` say the contact form returns 502. But the
   SES plan's spec cites a CloudWatch log of a request that reached `ses:SendEmail` on 2026-12-01
   (so the Lambda was starting), and its B6 section says "Done 2026-12-02, after the rollout", with
   "Validation send: the contact form". Its B0–B5 boxes are unticked. The fix (`<pre-purge commit>`, "fix
   lambda") and the SES configuration set (`<pre-purge commit>`…`<pre-purge commit>`) are both on `main`.
2. **"Steps 14–16" and "step 5" in the operator's TODO are not README steps.** README › Releasing has
   five steps, and its step 5 is "Publish media". They are steps of the local, uncommitted
   `scripts/migrate-fresh-deploy.sh` (gitignored through `.git/info/exclude`): 14
   `prepare_change_set`, 15 `execute_change_set`, 16 `verify`, 5 `delete_retained_buckets`. That
   script's prepare → execute path has **no asset freeze and no `pnpm release:verify`**, which the
   README now requires (M-01). This plan uses the README path, not the script.
3. **The README change is committed and merged** (PR #3, `<pre-purge commit>`); the main checkout's only local
   change is `TODO.md`. The operator TODO's "README runbook change isn't committed" is stale.
4. The operator TODO calls narrowing the toolkit's `*` IDs "roadmap #10"; it is **#11** (#10 is alarms).
5. **The current site bucket very likely shares the old bucket's prefix.** The stack was recreated
   with the same construct path, so CloudFormation's name is
   `portfoliostack-sitesitebucket7ca177d5-<random>` for both. Toolkit parameter
   `SiteBucketPattern` (`portfoliostack-sitesitebucket*`) matches both. Deletion must use the exact
   name and be compared with the stack's `SiteBucketName` output and the bucket's
   `aws:cloudformation:stack-id` tag (Task 5).
6. `origin/fix/security-audit` is merged into `origin/main`, and `.worktrees/security-audit/` still
   exists in the main checkout.
7. The remediation plan proposed 90 days for current contact objects; the shipped code
   (`infra/lib/constructs/contact-service.ts:50-59`), README › Contact retention and ROADMAP use
   **180 days** current / **7 days** noncurrent, plus an expired-delete-marker rule. 180 is the
   owner's decision; record it as such.
8. Release artifacts are kept **7 days** (`deploy.yml` `retention-days: 7`) and the workflow builds
   only `main`'s head. The only rollback point for an older release is its local download
   (`~/portfolio-releases/<run_id>` or `~/.portfolio-migration/release-<run_id>`), so Task 7 must not
   delete the download of the release that is live.
9. Baseline in this worktree: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check` passes; tools 35,
   infra 28, backend 21, frontend 64 tests.

## Global Constraints

- Use region `us-east-1` for release and inventory commands. Profiles: `admin` for reads, toolkit deploys and bucket
  deletion; `portfolio-prepare` only for `pnpm release:prepare`; `portfolio-execute` only for
  `describe-change-set` / `execute-change-set` / `wait`. Never the root user (the `default` profile
  signs in as root: never omit `--profile`).
- The agent runs repo commands, read-only GitHub checks and GET requests for public site pages.
  The operator runs AWS commands and submits the one synthetic contact request in Task 3.
- Operator commands run in **one Git Bash session** from the up-to-date main checkout
  (`C:/Users/iwamo/Development/personal/portfolio`, which has the root `.env` that
  `release:prepare`, `release:verify` and `assets:sync` read). If the session is lost, rerun Task 1
  Step 2 (read-only) to restore the variables.
- Task 4 uses deployed configuration, repository assertions and previously recorded evidence.
- Execute only the change-set ARN that was reviewed, frozen and verified (README › Releasing step 3).
  Reopen publication after Task 3 passes or after resolving a failed release or previous freeze.
- Redact account IDs, private email addresses and message contents in pasted output and committed
  records. Use `<account>` in ARNs, keeping the change-set name and ID. Inspect the staged diff
  for account IDs and addresses before committing.
- Gates are explicit: a step marked **STOP/GO** waits for the operator to type `go` after the
  agent states what will happen and why the evidence supports it.

## Error-resolution protocol (applies to every operator step)

1. **Stop.** On any unexpected exit or output, pause and share the command and its diagnostic
   output with account IDs, private addresses, and message data redacted.
2. **Classify (agent).** Put the failure in one class:

   | Class                           | Typical signature                                                                                                            | First response                                                                                                                                                       |
   | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Auth / credentials              | `ExpiredToken`, `Unable to locate credentials`, `The security token included in the request is invalid`, `aws login` prompts | `aws login --profile admin`, then `aws sts get-caller-identity --profile admin` (ARN must be `:user/…` or an assumed role, never `:root`). Re-export operator creds. |
   | Permission denied by toolkit    | `cdk-portfolio-cfn-exec-role… is not authorized`, `portfolio-portfolio-prepare-… is not authorized`                          | README › Toolkit changes and troubleshooting table. A code change (policy + `policy.test.mjs` test) and a toolkit redeploy, never an ad-hoc IAM edit.                |
   | Freeze state                    | `AccessDenied` on `PutObject` to `cdk-portfolio-assets-…` while preparing; or `release:verify` "freeze" failure              | `FreezeAssets` is in the wrong state for the phase. Read it (Task 1 Step 3) before changing it.                                                                      |
   | Change-set failure              | change set `FAILED`, "didn't contain changes", prepare exit 1 or 2                                                           | Exit 2 = SES identity removal/replacement: stop. For "no changes", reconcile the live deployment against Task 1. For other failures, read `StatusReason`.            |
   | Stack update failure / rollback | `wait stack-update-complete` fails; `UPDATE_ROLLBACK_COMPLETE` / `UPDATE_ROLLBACK_FAILED`                                    | Run the failed-events query (README › Releasing step 3). `UPDATE_ROLLBACK_FAILED`: infra/bootstrap/README › Prepare, freeze and execute (recovery operator).         |
   | Drift / unexpected state        | toolkit template ≠ rendered `main` template; stack not `*_COMPLETE`; bucket tag names a live stack                           | Stop. Explain which commit or manual change caused it before anything else.                                                                                          |
   | Throttling                      | `Throttling`, `Rate exceeded`, `TooManyRequestsException`                                                                    | Read-only calls: wait 30 s and rerun once. Mutating calls: never rerun blindly; first read the resulting state.                                                      |
   | Resource in use / conflict      | `BucketNotEmpty`, `OperationAborted`, `ChangeSetNotFound`, stack `*_IN_PROGRESS`                                             | Read current state; wait for in-progress operations; re-list before retrying.                                                                                        |
   | Live behavior mismatch          | an HTTP status or log line differs from "Expected"                                                                           | Possible security finding. Record it verbatim; do not "fix" it in the same session without a plan update.                                                            |

3. **Diagnose before fixing.** The agent invokes superpowers:systematic-debugging, states a single
   hypothesis and the read-only command that tests it, and asks the operator to run it. Fixes come
   only after the root cause is evidenced.
4. **Destructive or irreversible steps are never retried blindly.** That means `execute-change-set`,
   `delete-objects`, `delete-bucket`, toolkit deploys, `rm -rf`, `git push --delete`. Re-read state
   first; a partially completed destructive step resumes from the observed state, not from the top.
5. **Rollback rules.**
   - Failed stack update: CloudFormation already rolled back; confirm `UPDATE_ROLLBACK_COMPLETE`, then
     reopen publication (`FreezeAssets=false`) only after the cause is understood.
   - Update succeeded but Task 3 fails (5xx, no email): decide with the operator between a forward
     fix (code + new release) and re-preparing the **previous** release from its local download
     (README › Releasing steps 2–3 with the old `release_dir`, `commit`, `run_id`,
     `assembly_sha256`). The workflow can't rebuild an old commit.
   - Bucket deletion is irreversible. Task 5 verifies the old bucket and records the retention
     decision before asking for approval.

---

## Review Focus

1. **Deleting the live site bucket instead of the old one.** Both names share
   `portfoliostack-sitesitebucket7ca177d5-`. Task 5 compares the exact name with the
   `SiteBucketName` output and the bucket's `aws:cloudformation:stack-id` tag with the live stack ID
   before either gate.
2. **Declaring #1 done from a stale deployment.** "The form works" isn't the criterion; Task 1 ties
   the live change set to a commit that contains `<pre-purge commit>`, and Task 3 ties one response `id` to
   exactly one `Stored message` log line and one email.
3. **Origin restrictions.** Task 4 matches the live Lambda URL auth, CloudFront origin access
   control and function policy against the repository assertions. Prior observations count as live
   evidence when they can be tied to the current deployment.
4. **WAF enforcement and rule ordering.** Task 4 verifies the attached ACL configuration and
   checks historical data. Each claim about behavior under load needs its own evidence.
5. **Executing a change set whose assets could still change.** Task 2 keeps the README order:
   prepare → freeze → `release:verify` exit 0 → execute → Task 3 → reopen.

---

## Task 0 (agent): baseline

**Files:** none.

- [ ] **Step 1:** In this worktree, use the existing dependencies. Install if needed with
      `pnpm.cmd install --frozen-lockfile --prefer-offline`. In PowerShell, set
      `$env:HOSTED_ZONE_ID = 'Z0123456789ABCDEFGHIJ'` and run `pnpm.cmd check` in the same session.
      Expected: exit 0; `ℹ pass 35` (tools), infra `28 passed`, backend `21 passed`, frontend `64 passed`.
- [ ] **Step 2:** Check the linked worktree, `HEAD` and cached `origin/main` locally. This first
      worktree keeps its existing base. During the release inventory, establish the actual GitHub
      `main` SHA through a read-only GitHub query and review changes to the release inputs before
      any Branch B build. Use that SHA for Tasks 1 and 2.

---

## Task 1 (operator, read-only; agent decides): live inventory and branch decision

**Files:** none.

- [x] **Step 1 (OPERATOR): identity.**

```sh
export AWS_PAGER='' AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1
cd C:/Users/iwamo/Development/personal/portfolio && git status --short && git log --oneline -1
aws sts get-caller-identity --profile admin --query Arn --output text
```

Confirm the `admin` identity is an IAM user or assumed role in the expected production account.
Compare the account against the production release setting locally and report the match, with
the ARN redacted. Record the main checkout's SHA and status. Changes to release inputs or a
checkout behind the reviewed GitHub SHA require review before Task 2.

- [x] **Step 2 (OPERATOR): stack, outputs and contact function.** These variables are reused by later tasks.

```sh
aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin \
  --query 'Stacks[0].{Status:StackStatus,Created:CreationTime,Updated:LastUpdatedTime,ChangeSet:ChangeSetId}' --output json
aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output table
out() { aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --output text \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"; }
distribution_id=$(out DistributionId); site_bucket=$(out SiteBucketName); messages_bucket=$(out MessagesBucketName)
fn=$(aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --output text \
  --query "StackResources[?ResourceType=='AWS::Lambda::Function' && starts_with(LogicalResourceId,'ContactFunction')].PhysicalResourceId | [0]")
aws lambda get-function-configuration --function-name "$fn" --profile admin \
  --query '{Runtime:Runtime,Handler:Handler,LastModified:LastModified,CodeSha256:CodeSha256,LogGroup:LoggingConfig.LogGroup,EnvKeys:keys(Environment.Variables)}'
log_group=$(aws lambda get-function-configuration --function-name "$fn" --profile admin --query LoggingConfig.LogGroup --output text)
echo "fn=$fn log_group=$log_group distribution=$distribution_id site=$site_bucket messages=$messages_bucket"
```

Expected steady state: status `CREATE_COMPLETE` or `UPDATE_COMPLETE`, runtime `nodejs24.x`, and
nonempty function, log group, distribution and bucket outputs. Record the live change-set name,
runtime, code hash and environment keys for Step 5. The desired release uses the
`portfolio-<12 hex>-<run id>-<8 hex>` name format, sets `SES_CONFIGURATION_SET`, and has no
`AUTO_REPLY` keys. Older results are evidence for Step 5.

- [x] **Step 3 (OPERATOR): toolkit state and drift.**

```sh
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin \
  --query "Stacks[0].{Status:StackStatus,Updated:LastUpdatedTime,Params:Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']}" --output json
release_tmp=$(mktemp -d)
node infra/bootstrap/toolkit.mjs "$release_tmp/toolkit.json"
aws cloudformation get-template --stack-name PortfolioToolkit --profile admin \
  --query TemplateBody --output json > "$release_tmp/toolkit-live.json"
node -e 'const assert = require("node:assert/strict"); const fs = require("node:fs"); const read = path => { const value = JSON.parse(fs.readFileSync(path, "utf8")); return typeof value === "string" ? JSON.parse(value) : value }; assert.deepEqual(read(process.argv[1]), read(process.argv[2])); console.log("TOOLKIT-MATCHES")' "$release_tmp/toolkit-live.json" "$release_tmp/toolkit.json"
```

Expected: `FreezeAssets` = `false`, and `TOOLKIT-MATCHES`. Share the redacted parameters (they contain the
account ID; the agent doesn't copy it into the repo).

- [x] **Step 4 (OPERATOR): every executed change set since the recreation, and local release downloads.**

```sh
aws cloudtrail lookup-events --profile admin \
  --lookup-attributes AttributeKey=EventName,AttributeValue=ExecuteChangeSet \
  --start-time 2026-12-01T00:00:00Z --query 'Events[].CloudTrailEvent' --output json \
  > "${release_tmp:?Run Task 1 Step 3 to initialize release_tmp}/execute-change-sets.json" &&
node.exe -e '
  const events = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  for (const entry of events) {
    const event = JSON.parse(entry);
    const changeSet = event.requestParameters?.changeSetName
      ?.replace(/^arn:[^:]+:cloudformation:[^:]+:[0-9]{12}:changeSet\//, "");
    if (!/^portfolio-[a-f0-9]{12}-[0-9]+-[a-f0-9]{8}(?:\/[a-f0-9-]+)?$/.test(changeSet ?? "")) continue;
    const identity = event.userIdentity;
    const role = identity?.arn?.match(/:assumed-role\/([^/]+)\//)?.[1] ?? "unidentified";
    console.log(event.eventTime, event.errorCode ?? "OK", changeSet, role);
  }
' "$release_tmp/execute-change-sets.json"
grep -h 'Prepared change set\|Commit ' ~/.portfolio-migration/prepare-*.log 2>/dev/null
ls -d ~/portfolio-releases/* ~/.portfolio-migration/release-* 2>/dev/null
aws cloudformation list-stacks --profile admin \
  --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE UPDATE_ROLLBACK_COMPLETE REVIEW_IN_PROGRESS ROLLBACK_COMPLETE \
  --query 'StackSummaries[].[StackName,StackStatus]' --output text
```

Keep the downloaded event JSON local. Share only matched portfolio lines and check them against
the configured execution role, successful stack completion and local prepare records. An accepted
request alone does not prove deployment succeeded. For any portfolio validation stack, record
its observed status for follow-up.

- [x] **Step 5 (AGENT): decide the branch.** From the live `ChangeSet` name take `<commit12>` and
      `<run>`. Run `gh run view <run> --json headSha,conclusion,createdAt,workflowName,headBranch,event`.
      Check the full SHA against the prefix and confirm a successful manual release build from
      `main`. Correlate the recorded execution, its final stack status and the active Lambda
      configuration with the prepare record or reviewed release artifact when available. Then:

```sh
git merge-base --is-ancestor <pre-purge commit> <headSha> && echo HAS-LAMBDA-FIX
git merge-base --is-ancestor <pre-purge commit> <headSha> && echo HAS-SES-SET
git diff --name-only <headSha> <reviewed-main-sha>
```

**Branch A (verify only)** when the active deployment is tied to a successful main release
containing both fixes and its configuration matches the intended signed origin, SES settings and
retention. A newer revision alone does not require a release for ROADMAP #1.

**Branch B (release)** when the inventory establishes that a required fix or setting is missing.
Review changes in build and packaging inputs, including the workflow, `scripts/` and workspace
configuration, and verify production inputs before authorizing Task 2. If the current deployment
cannot be attributed to a reviewed release, record the gap and pause for an operator decision
using the available release records. Record the active commit, run ID and redacted ARN where
verified. Task 6 retains those records.

**Decision (2026-12-02): Branch A.** The completed stack update matches a successful `main`
release containing both fixes. The live Lambda code digest matches the reviewed artifact.
The operator confirmed the live signed origin, SES configuration set and contact retention.

Also curl, no credentials: `curl -sL -o /dev/null -w '%{http_code} %{url_effective}\n' https://iwamototech.ca/`
→ `200 https://iwamototech.ca/about`.

**Known failure modes**

| Symptom                 | Meaning / fix                                                                                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ARN ends in `:root`     | Wrong profile. Stop; README › One-time workstation setup step 1.                                                                                                                                                       |
| `FreezeAssets` = `true` | Establish why publication is frozen and check for pending or in-progress changes. On Branch A, reopen after Task 3 passes. On Branch B, reconcile the previous release and obtain approval to reopen before preparing. |
| No `TOOLKIT-MATCHES`    | Toolkit drift. If the diff is exactly a merged, reviewed `infra/bootstrap/` change, redeploy per SES plan B1 (a STOP/GO gate). Anything else: stop and explain it.                                                     |
| `ChangeSet` is `null`   | Check the execution history, stack events and retained release records for provenance. If unresolved, record the gap.                                                                                                  |
| `lookup-events` empty   | Check the account, region and time range. Use stack events and retained release records if the event history does not cover the rollout.                                                                               |

---

## Task 2 (operator; Branch B only): release the Lambda fix

**Files:** none.

**Disposition:** N/A (Branch A). The active release already contains the Lambda fix.

- [ ] **Step 1 (OPERATOR): build.** README › Releasing step 1, verbatim
      (`gh workflow run deploy.yml --ref main -f target=production -f origin-stage=signed -f expire-messages=true` …).
      Paste `run_id`, `commit`, `assembly_sha256`, `release_dir`. Verify `commit` equals the
      reviewed GitHub `main` SHA and the run conclusion is `success`. Re-review if `main` advanced.
- [ ] **Step 2 (OPERATOR): prepare.** README › Releasing step 2, verbatim. Share the output with
      the account ID and private addresses redacted. Keep the exact change-set ARN locally.
      Expected: `Prepared change set: <arn>`, `Commit <commit> · Run <run_id> · Assembly SHA-256 <digest>`,
      exit 0. Save `change_set_arn`.
- [ ] **Step 3 (OPERATOR): inspect** (execute profile):

```sh
aws cloudformation describe-change-set --change-set-name "$change_set_arn" --profile portfolio-execute --output table \
  --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]'
```

Explain each row using the reviewed release inputs and identified fix. For a missing Lambda
code update, expect an in-place contact function modification. Pause for review on any
`Remove`, `Replacement: True` or `Replacement: Conditional` row.

- [ ] **Step 4 — STOP/GO: freeze.** Agent summarizes the change set and asks for `go`. Then:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$release_tmp/toolkit.json" \
  --capabilities CAPABILITY_NAMED_IAM --parameter-overrides FreezeAssets=true --profile admin
AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"; echo "exit=$?"
```

Expected: `Successfully created/updated stack - PortfolioToolkit`, then
`Verified N frozen objects in cdk-portfolio-assets-… and M change-set asset references for <arn>`
and `exit=0`. On failure, stop before executing and diagnose the freeze or verification
problem. Review the disposition of this change set before reopening publication.

- [ ] **Step 5 — STOP/GO: execute.** Agent re-checks: verify exit 0, the ARN matches Step 2, the
      Step 3 table is unchanged. On `go`, README › Releasing step 3's execute block for the recorded
      ARN only, then `wait stack-update-complete`. Paste the output. Expected: no output from `wait`
      and exit 0.
- [ ] **Step 6 (OPERATOR): post-update startup errors.**

```sh
aws logs tail "$log_group" --since 30m --profile admin \
  | grep -E 'Missing required environment variable|Runtime\.|ERROR' ; echo "matches=$?"
```

Check that the log read itself succeeded. Use timestamps to distinguish pre-update entries
from runtime errors after the update. Record post-update failures for diagnosis before the smoke
submission.

**Known failure modes**

| Symptom                                                     | Meaning / fix                                                                                                                                               |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workflow fails in `pnpm check`                              | `gh run view "$run_id" --log-failed`; a repo fix through a PR, then rebuild. Never edit the artifact.                                                       |
| `Release assembly digest does not match`                    | Download again (README troubleshooting table).                                                                                                              |
| Prepare exit 2                                              | The change set removes or replaces an SES identity. Stop; never execute it.                                                                                 |
| Prepare: `The submitted information didn't contain changes` | Return to Task 1 and reconcile the desired change with the observed live state before assigning a branch.                                                   |
| `is not authorized to perform` at prepare or execute        | Toolkit gap: README troubleshooting rows; code change with a `policy.test.mjs` test, toolkit redeploy, then a fresh release.                                |
| `release:verify` nonzero                                    | Stop before executing. Diagnose the failure and review the change-set disposition before reopening publication.                                             |
| `wait stack-update-complete` fails                          | Inspect the actual stack status and failed events per README › Releasing step 3. Verify the rollback outcome before deciding whether to reopen publication. |
| `UPDATE_ROLLBACK_FAILED`                                    | infra/bootstrap/README › Prepare, freeze and execute: fix the denied rollback action, `continue-update-rollback` with the admin path.                       |

---

## Task 3 (operator + agent): one synthetic submission, exactly one owner email (closes #1)

**Files:** none.

- [x] **Step 1 (AGENT): preflight.** After Task 1 confirms Branch A or Task 2 completes, verify
      the public contact page loads and the expected distribution is deployed. Record the
      release provenance alongside the submission evidence.

- [x] **Step 2 (OPERATOR): submit once through the public contact form.** Use synthetic data,
      a unique subject such as `Security release closeout <UTC timestamp>`, and a controlled
      sender address distinct from the owner inbox. Include Unicode in the message to
      exercise the normal browser path. Record the UTC time and the HTTP status and `id`
      from the contact response in the browser network panel. Expect `200` with
      `{"ok":true,"id":"<uuid>"}`. Pause if the outcome is uncertain.

- [x] **Step 3 (OPERATOR): correlate the stored record.** Search the function's log group
      from the recorded submission time for the exact response UUID. Expect exactly one
      `Stored message <uuid> at <key>` and no `Owner notification failed` line for that UUID.
      Use the object key from that line to inspect only the matching record and share just
      its field names. Expect `["email","id","message","name","receivedAt","subject"]`.
      Keep unrelated requests and their data out of the record.

- [x] **Step 4 (OPERATOR): confirm delivery.** Check that exactly one owner notification
      carries the unique subject and that its Reply-To matches the synthetic sender.
      Confirm zero messages with that subject at the controlled sender address. Report the
      counts and whether Reply-To matched, keeping both addresses private.

- [x] **Step 5 (AGENT): verdict.** Mark ROADMAP #1 complete after Steps 2–4 pass. A response
      alone does not verify delivery because the Lambda records a successful store before
      attempting SES and logs send failures separately.

- [ ] **Step 6 (OPERATOR, if `FreezeAssets` is true): reopen publication** per SES plan B5
      after Step 5 passes. If the smoke check failed, resolve the release disposition
      before changing the freeze state.

      **Disposition:** N/A. Task 1 confirmed publication was already open.

---

## Task 4 (operator + agent): live evidence for each finding

**Files:** none (evidence goes into Task 6).

- [x] **Step 1 (AGENT): repo evidence.** In this worktree, run and keep the result lines:

| Finding | Command                                                                                                                                                                                   | Expected                                                                                                                                                                                          |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H-01    | `node --test scripts/deploy-workflow.test.mjs scripts/deploy-assembly.test.mjs scripts/release-packaging.test.mjs scripts/verify-release-assets.test.mjs infra/bootstrap/policy.test.mjs` | all pass, including `manual releases are main-only, publish artifacts and have no AWS access`                                                                                                     |
| M-01    | `pnpm --filter @portfolio/backend test contact.service` and `pnpm --filter @portfolio/infra test -t "recipient"`                                                                          | 5 passed (includes `sends only the owner notification with a stale auto-reply setting`); 1 passed, 27 skipped (`requires every recipient to match the owner and requires the recipient key`)      |
| M-02    | `pnpm --filter @portfolio/frontend test prerender ContactForm`                                                                                                                            | 2 files, 20 passed, including `disables native contact submission in the prerendered page`, `hashes the exact UTF-8 JSON body in production`, `sends no request when the production digest fails` |
| M-03    | `pnpm.cmd --filter @portfolio/infra test -t "rate limits"`, `pnpm.cmd --filter @portfolio/infra test -t "canonical POST"`, and `pnpm.cmd --filter @portfolio/backend test contact.lambda` | `attaches IP and aggregate API rate limits in that order`, `only admits canonical POST /api/contact with a body hash at the viewer`, and the three contact Lambda tests pass.                     |
| L-01    | `pnpm --filter @portfolio/infra test -t "expires messages"`                                                                                                                               | `expires messages, noncurrent versions, and empty delete markers under messages/ only` passes                                                                                                     |
| L-02    | `pnpm --filter @portfolio/frontend test localMedia` (on this Windows host the junction fixture runs here: the remediation plan's "separate junction check")                               | 7 passed                                                                                                                                                                                          |
| L-03    | `node --test scripts/assets-sync.test.mjs`                                                                                                                                                | 5 tests pass, including `does not follow directory links in the publication tree`                                                                                                                 |
| L-04    | `pnpm --filter @portfolio/backend test bootstrap`                                                                                                                                         | passes (`127.0.0.1`, IPv4)                                                                                                                                                                        |

- [x] **Step 2 (AGENT): M-02 live markup** (no credentials):

```sh
curl -s https://iwamototech.ca/contact/ | grep -oE 'method="post"|<fieldset disabled=""|<noscript>Enable JavaScript[^<]*'
```

Expected: all three, the same as the local build (`frontend/dist/contact/index.html`).

- [x] **Step 3 (OPERATOR): M-03 deployed ingress configuration.** Read the Lambda URL
      configuration and the function resource policy. Verify `AWS_IAM` and confirm both
      Lambda invocation permissions are restricted to CloudFront and the current distribution.
      Inspect the deployed distribution's `/api/*` target and assigned origin access control
      for Lambda with SigV4 signing enabled. Confirm the current stack lists no API Gateway HTTP
      API resources and check any retained inventory of the old ingress against AWS. Compare
      with the CDK assertions in `infra/test/portfolio-stack.test.ts`.

      Record the date, release and observation from any existing unsigned-origin rejection
      evidence for this deployment. If it cannot be attributed to the current ingress
      configuration, record the behavior as unverified. Keep endpoint and policy output private
      and share only the relevant redacted checks.

      **Evidence gap:** No unsigned-origin rejection observation attributable to the current
      deployment has been supplied. Runtime rejection remains unverified.

- [x] **Step 4 (OPERATOR): M-03 web ACL configuration and association.**

```sh
aws cloudfront get-distribution-config --id "$distribution_id" --profile admin --query DistributionConfig.WebACLId --output text
aws wafv2 list-web-acls --scope CLOUDFRONT --profile admin --query "WebACLs[?Name=='PortfolioStack-contact'].[Id,ARN]" --output text
acl_id=$(aws wafv2 list-web-acls --scope CLOUDFRONT --profile admin --output text --query "WebACLs[?Name=='PortfolioStack-contact'].Id | [0]")
aws wafv2 get-web-acl --scope CLOUDFRONT --name PortfolioStack-contact --id "$acl_id" --profile admin --output table \
  --query 'WebACL.Rules[].{Name:Name,Priority:Priority,Key:Statement.RateBasedStatement.AggregateKeyType,Limit:Statement.RateBasedStatement.Limit,Window:Statement.RateBasedStatement.EvaluationWindowSec,Code:Action.Block.CustomResponse.ResponseCode,Path:Statement.RateBasedStatement.ScopeDownStatement.ByteMatchStatement.SearchString}'
```

Expected: the distribution's `WebACLId` equals the listed ARN; rules `ContactRateIP` priority 0,
`IP`, limit 10, window 60, code 429; `ContactRateCONSTANT` priority 1, `CONSTANT`, limit 60, window
60, code 429; path `/api/` (the CLI may print it base64-encoded as `L2FwaS8=`).

- [ ] **Step 5 (OPERATOR): historical WAF metrics.** If the operator has a dated observation
      from the current deployment or a prior validation record, retrieve its per-rule
      `BlockedRequests` time series from `AWS/WAFV2`. Discover the active metric
      dimensions with `list-metrics` and use those exact dimensions for the query.
      Record the UTC window, deployment, environment, ACL, rule and count. Compare with
      existing contact Lambda invocation counts for the same window when relevant.

- [x] **Step 6 (AGENT): evaluate M-03 evidence.** Record the attached ACL, priorities and
      scope as configuration evidence. Historical metrics alone indicate which rules
      blocked requests. A claim about behavior under load also needs a correlated observation
      of the request mix, expected behavior and response statuses. A missing series leaves
      the behavior unverified. Keep any such gap open in Task 6.

      **Result:** The operator confirmed the ACL association, scope, rule priorities and limits.
      WAF behavior under load and unsigned-origin rejection remain open pending attributable
      observations.

- [x] **Step 7 (OPERATOR): L-01 lifecycle and versioning.**

```sh
aws s3api get-bucket-lifecycle-configuration --bucket "$messages_bucket" --profile admin --output json
aws s3api get-bucket-versioning --bucket "$messages_bucket" --profile admin --output text
```

Expected: two `Enabled` rules on prefix `messages/` (shown as `Filter.Prefix` or `Prefix`): one
with `Expiration.Days` 180 and `NoncurrentVersionExpiration.NoncurrentDays` 7, one with
`Expiration.ExpiredObjectDeleteMarker` true; versioning `Enabled`.

- [x] **Step 8 (OPERATOR): M-01 recipient scope and H-01 operator boundary.**

```sh
role=$(aws lambda get-function-configuration --function-name "$fn" --profile admin --query Role --output text); role=${role##*/}
for p in $(aws iam list-role-policies --role-name "$role" --profile admin --query PolicyNames --output text); do
  aws iam get-role-policy --role-name "$role" --policy-name "$p" --profile admin \
    --query "PolicyDocument.Statement[?contains(to_string(Action),'ses:SendEmail')].{Resource:Resource,Conditions:keys(Condition)}"
done
aws iam list-open-id-connect-providers --profile admin --query OpenIDConnectProviderList --output text; echo "oidc-done"
for s in CDKToolkit PortfolioGithubOidcStack; do aws cloudformation describe-stacks --stack-name $s --profile admin 2>&1 | tail -1; done
for r in portfolio-portfolio-prepare-us-east-1 portfolio-portfolio-execute-us-east-1; do
  aws iam get-role --role-name $r --profile admin --query 'Role.AssumeRolePolicyDocument.Statement[].Principal' --output json
done
acct=$(aws sts get-caller-identity --profile admin --query Account --output text)
stack_arn=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --query 'Stacks[0].StackId' --output text)
sim() { aws iam simulate-principal-policy --profile admin --policy-source-arn "arn:aws:iam::$acct:role/$1" \
  --action-names "${@:2}" --resource-arns "$stack_arn" --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output text; }
sim portfolio-portfolio-prepare-us-east-1 cloudformation:ExecuteChangeSet
sim portfolio-portfolio-execute-us-east-1 cloudformation:ExecuteChangeSet cloudformation:CreateChangeSet cloudformation:UpdateStack
```

Inspect the full relevant policy locally, including the workload boundary. Verify that the
`ses:SendEmail` resources are the identity pattern and exact
`configuration-set/PortfolioStack-contact-mail`, the required recipient is the configured owner
and the required sender matches the release setting. Share the matches without printing private
addresses. Confirm the former portfolio GitHub IAM role and stacks no longer exist. If a
GitHub OIDC provider is present, inspect the relevant role trust policies for portfolio access.
Confirm the prepare and execute role principals match the toolkit's configured operator ARNs and
the simulations show prepare
`ExecuteChangeSet implicitDeny`; execute `ExecuteChangeSet allowed`, `CreateChangeSet implicitDeny`,
`UpdateStack implicitDeny`.

- [x] **Step 9 (AGENT): H-01 GitHub side.**
      `gh secret list`, `gh secret list --env prod`, `gh variable list --json name -q '.[].name'`.
      Confirm former AWS deploy secrets are absent and workflow permissions match the
      credential-free boundary. Check the expected release variables by name. An unrelated
      variable or secret needs review only if it affects this boundary.

**Known failure modes**

| Symptom                                                                     | Meaning / fix                                                                                                 |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Live ACL configuration differs from the intended configuration              | Verify the distribution association and release before attributing the gap. Record the difference for review. |
| Historical metrics are missing or cannot be tied to the observed requests   | Record the available configuration evidence and leave the live behavior unverified.                           |
| `simulate-principal-policy` returns `AccessDenied`                          | Record the trust-policy evidence and which permission checks remain unverified.                               |
| `get-bucket-lifecycle-configuration` returns `NoSuchLifecycleConfiguration` | Keep L-01 open and check the release inputs and current bucket identity.                                      |

---

## Task 5 (operator): delete the old site bucket (closes #2)

**Files:** none.

- [x] **Step 1 (OPERATOR): identify, read-only.** In `us-east-1` with profile `admin`, verify
      the IAM caller is in the expected production account from Task 1. Record the current
      `PortfolioStack` stack ID, the `SiteBucketName` output and the deployed distribution ID.
      Inspect `portfoliostack-sitesitebucket7ca177d5-hlj08wnax3vj` by its exact name. Confirm
      the expected bucket owner, region, versioning, CloudFormation stack tag and access
      policy, along with object, version and delete-marker counts. Keep the object inventory
      private. If the bucket is absent, verify the account and absence before marking #2
      done. Treat access or lookup failures as unresolved.

      Start in the same Git Bash session, where `acct` is the account checked in Task 4 Step 8.
      Share the confirmation line, location and versioning status, or a redacted error.

```sh
old_bucket='portfoliostack-sitesitebucket7ca177d5-hlj08wnax3vj'
bucket_read_args=(--profile admin --region us-east-1 --no-cli-pager)
if account_now=$(aws sts get-caller-identity "${bucket_read_args[@]}" --query Account --output text) &&
   [[ "$account_now" =~ ^[0-9]{12}$ && "$account_now" == "${acct:-}" ]] &&
   current_site=$(aws cloudformation describe-stacks --stack-name PortfolioStack "${bucket_read_args[@]}" \
     --query "Stacks[0].Outputs[?OutputKey=='SiteBucketName'].OutputValue | [0]" --output text) &&
   [[ -n "$current_site" && "$current_site" != None && "$current_site" != "$old_bucket" ]]; then
  echo "Account matches; the current site bucket differs from the old bucket."
  aws s3api head-bucket --bucket "$old_bucket" --expected-bucket-owner "$account_now" "${bucket_read_args[@]}" > /dev/null &&
    aws s3api get-bucket-location --bucket "$old_bucket" --expected-bucket-owner "$account_now" "${bucket_read_args[@]}" \
      --query LocationConstraint --output json &&
    aws s3api get-bucket-versioning --bucket "$old_bucket" --expected-bucket-owner "$account_now" "${bucket_read_args[@]}" \
      --query Status --output json
else
  echo "Stop: the expected account or distinct current site bucket could not be verified."
fi
```

      The location query returns `null` for `us-east-1`. Confirm bucket lineage, distribution
      relationship, policy and inventory counts before asking for a retention decision.

- [x] **Step 2 (AGENT): gate check.** Confirm the target differs from the current site bucket,
      belongs to the deleted stack and has no relationship to the current CloudFront
      distribution. Reconcile a missing tag with the deleted stack's resource inventory before
      continuing. A shared name prefix, older creation date or missing tag alone is insufficient.

      **Verified:** The bucket owner and `us-east-1` location match, and versioning is enabled.
      Exactly one deleted `PortfolioStack` inventory lists the exact bucket as `DELETE_SKIPPED`.
      The deployed distribution uses the current bucket, and the old bucket has no bucket policy.
      The old bucket holds 19 current objects, including two under `assets/`, with zero
      noncurrent versions and zero delete markers.

- [x] **Step 3 (OPERATOR): retention decision.** Confirm whether to retain any assets or older
      versions. If keeping former current versions, verify a backup against the approved
      inventory. If retaining historical versions, back up those explicit version IDs, then
      verify they are recoverable. A normal S3 sync covers current objects. Record the
      operator's decision before asking to delete anything.

      **Decision:** The operator declined a backup for the 19 current objects in
      `portfoliostack-sitesitebucket7ca177d5-hlj08wnax3vj`, including both assets.

- [x] **Step 4 — STOP/GO (OPERATOR): empty and delete.** Restate the exact bucket, its
      region and ownership match, the current live bucket identity, the version and
      delete-marker counts, and the retention decision. Immediately before the first deletion,
      verify the `admin` caller and owner again in `us-east-1` and reread the live stack's
      `SiteBucketName` and stack ID. Stop if they differ from the reviewed values or any check
      fails. Use the exact old name, `--profile admin`, `--region us-east-1` and
      `--expected-bucket-owner` on bucket operations that support it. Keep the account ID local.

      List a batch of up to 500 object versions and delete markers. Require a successful
      list and parse, and review the keys and version IDs in the batch before calling
      `delete-objects`. Require both a successful command exit and an empty `Errors`
      array; an HTTP success can still include per-object errors. Stop on a failure,
      preserve the response and reinspect the remaining versions before retrying.
      Repeat only while the verified inventory decreases. After successful listings
      confirm zero current objects, versions and markers, recheck account, region,
      ownership and the live bucket identity before calling `delete-bucket`.

      **Decision:** The operator approved permanent removal of the exact old bucket and its 19
      reviewed objects with no backup.

      In the same Git Bash session, generate and review the deletion payload locally. This block
      only reads AWS resources.

```sh
bucket_read_args=(--profile admin --region us-east-1 --no-cli-pager)
check_old_bucket() {
  local caller stack site location versioning
  [[ "$old_bucket" == portfoliostack-sitesitebucket7ca177d5-hlj08wnax3vj &&
     "$acct" =~ ^[0-9]{12}$ && "$account_now" == "$acct" &&
     -n "$current_site" && "$current_site" != None && "$current_site" != "$old_bucket" &&
     "$live_stack" == "arn:aws:cloudformation:us-east-1:$acct:stack/PortfolioStack/"* ]] || return 1
  caller=$(aws sts get-caller-identity "${bucket_read_args[@]}" --query Account --output text) &&
    [[ "$caller" == "$acct" ]] &&
    stack=$(aws cloudformation describe-stacks --stack-name PortfolioStack "${bucket_read_args[@]}" --query 'Stacks[0].StackId' --output text) &&
    [[ "$stack" == "$live_stack" ]] &&
    site=$(aws cloudformation describe-stacks --stack-name PortfolioStack "${bucket_read_args[@]}" \
      --query "Stacks[0].Outputs[?OutputKey=='SiteBucketName'].OutputValue | [0]" --output text) &&
    [[ "$site" == "$current_site" ]] &&
    aws s3api head-bucket --bucket "$old_bucket" --expected-bucket-owner "$acct" "${bucket_read_args[@]}" > /dev/null &&
    location=$(aws s3api get-bucket-location --bucket "$old_bucket" --expected-bucket-owner "$acct" "${bucket_read_args[@]}" --query LocationConstraint --output json) &&
    [[ "$location" == null ]] &&
    versioning=$(aws s3api get-bucket-versioning --bucket "$old_bucket" --expected-bucket-owner "$acct" "${bucket_read_args[@]}" --query Status --output text) &&
    [[ "$versioning" == Enabled ]]
}
read_old_bucket_versions() {
  aws s3api list-object-versions --bucket "$old_bucket" --expected-bucket-owner "$acct" "${bucket_read_args[@]}" \
    --query '{Versions:Versions[].{Key:Key,VersionId:VersionId,IsLatest:IsLatest},DeleteMarkers:DeleteMarkers}' --output json
}
old_bucket_delete_payload() {
  node.exe -e '
    const {readFileSync} = require("node:fs");
    const {Versions: versions, DeleteMarkers: markers} = JSON.parse(readFileSync(process.argv[1], "utf8"));
    if (!Array.isArray(versions) || versions.length !== 19 || (markers ?? []).length !== 0 ||
        versions.some(v => v.IsLatest !== true || typeof v.Key !== "string" || !v.Key ||
          typeof v.VersionId !== "string" || !v.VersionId) ||
        versions.filter(v => v.Key.startsWith("assets/")).length !== 2 ||
        new Set(versions.map(v => v.Key)).size !== 19) {
      throw new Error("Inventory differs from the reviewed 19 current objects and 2 assets");
    }
    const objects = versions.map(({Key, VersionId}) => ({Key, VersionId}));
    objects.sort((left, right) => left.Key.localeCompare(right.Key));
    console.log(JSON.stringify({Objects: objects, Quiet: false}, null, 2));
  ' "$1"
}
if check_old_bucket && old_delete_tmp=$(mktemp -d) &&
   read_old_bucket_versions > "$old_delete_tmp/versions.json" &&
   old_bucket_delete_payload "$old_delete_tmp/versions.json" > "$old_delete_tmp/reviewed.json"; then
  cat "$old_delete_tmp/reviewed.json"
else
  old_delete_tmp=''
  echo 'Stop: bucket identity or inventory did not match.'
fi
```

      Review all 19 key and version ID pairs from the first block. After the local review, run the
      next block in the same shell. It compares the fresh inventory with the reviewed payload and
      deletes only those versions. Keep the payload and S3 response local.

```sh
if [[ -n "${old_delete_tmp:-}" && -s "$old_delete_tmp/reviewed.json" ]] &&
   check_old_bucket &&
   read_old_bucket_versions > "$old_delete_tmp/fresh-versions.json" &&
   old_bucket_delete_payload "$old_delete_tmp/fresh-versions.json" > "$old_delete_tmp/fresh.json" &&
   cmp -s "$old_delete_tmp/reviewed.json" "$old_delete_tmp/fresh.json" &&
   payload_path=$(cygpath -m "$old_delete_tmp/reviewed.json") &&
   AWS_CLI_FILE_ENCODING=UTF-8 MSYS2_ARG_CONV_EXCL='file://' aws s3api delete-objects \
     --bucket "$old_bucket" --expected-bucket-owner "$acct" "${bucket_read_args[@]}" \
     --delete "file://$payload_path" --output json > "$old_delete_tmp/delete-result.json" &&
   node.exe -e '
     const result = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
     const errors = result.Errors ?? [];
     if (!Array.isArray(errors) || errors.length || (result.Deleted ?? []).length !== 19) {
       throw new Error("S3 did not confirm all 19 version deletions. Inspect the response locally.");
     }
     console.log("S3 confirmed 19 version deletions and zero errors.");
   ' "$old_delete_tmp/delete-result.json" &&
   read_old_bucket_versions > "$old_delete_tmp/remaining.json" &&
   node.exe -e '
     const remaining = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
     if ((remaining.Versions ?? []).length || (remaining.DeleteMarkers ?? []).length) {
       throw new Error("Versions or delete markers remain. Stop.");
     }
   ' "$old_delete_tmp/remaining.json" &&
   current_count=$(aws s3api list-objects-v2 --bucket "$old_bucket" --expected-bucket-owner "$acct" \
     "${bucket_read_args[@]}" --query 'length(Contents || `[]`)' --output json) &&
   [[ "$current_count" == 0 ]] &&
   check_old_bucket &&
   aws s3api delete-bucket --bucket "$old_bucket" --expected-bucket-owner "$acct" "${bucket_read_args[@]}"; then
  echo 'Old site bucket deletion succeeded.'
else
  echo 'Stop: a recheck or deletion failed. Review the local response before retrying.'
fi
```

- [x] **Step 5 (OPERATOR): confirm.** Verify the exact bucket is now absent from the
      expected account and that the production site's public homepage still returns
      `200`. Record both results.

      **Verified:** S3 confirmed 19 version deletions with zero errors and removed the
      bucket. The account inventory returned zero matches. The public homepage returned
      HTTP 200 after deletion.

---

## Task 6 (agent): records

**Files:**

- Modify: `docs/superpowers/plans/2026-12-01-security-audit-remediation.md` (checkboxes; new `## Close-out evidence (2026-12-0X)` section before `## Review follow-up`)
- Modify: `ROADMAP.md` (P0 #1–#3 and Phase 1.5 to reflect verified status)
- Modify: `TODO.md` (per Q5)
- Modify: `docs/superpowers/plans/2026-12-01-ses-configuration-set.md` (B0–B5 boxes backed by
  records from the rollout)

- [x] **Step 1: evidence section.** One table row per finding: finding, repo evidence (Task 4
      Step 1 test names), live evidence (the exact observed values from Tasks 3–5), status
      (Closed / Open with reason). Then a **Releases** table, one row per executed change set
      from Task 1 Step 4 (and Task 2 if run): date, commit (full SHA from `gh run view`), run ID,
      assembly SHA-256 (when known), change-set ARN with the account redacted, outcome. Record gaps
      per finding, the under-load evidence per Q1 and the 180-day retention decision (fact 7).
- [x] **Step 2: checkboxes.** Check each box only when its stated work is evidenced. For an obsolete
      path, document what superseded it and apply the operator's Q4 decision. Use these checks:

| Section                          | Disposition                                                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release preparation and H-01     | Check execution and trust evidence against the required release boundary. Look for an actual rollback rehearsal record before marking it performed.                                       |
| M-01, M-02 and L-01 through L-04 | Check each item against the corresponding test, local check and rollout evidence where required.                                                                                          |
| M-03                             | The three migration releases were superseded by the fresh stack at `signed`. Leave behavior under load or signed-origin rejection open when Tasks 4 Steps 3–6 lack attributable evidence. |
| Final verification               | Verify items 1–3 individually. Items 4–5 belong to ROADMAP #7 and #8.                                                                                                                     |

- [x] **Step 3: ROADMAP.** Update P0 #1 and #2 independently when Tasks 3 and 5 verify completion.
      Link the evidence section from #3 and keep #3 and Phase 1.5 open while a required finding
      lacks evidence. Update the 502 statement and M-03 line to reflect the observed behavior.
- [x] **Step 4: TODO.md.** Per Q5, update the branch copy for completed items. Leave the local
      rewrite in the main checkout untouched.
- [x] **Step 5: verify and commit.**

Run Task 0's PowerShell check and `git diff --check`. Verify that remaining unchecked items
match the recorded gaps and publication follow-ups. Stage the reviewed records by exact path.
Inspect the staged diff for private data, then commit with a message that reflects the verified
status.

The agent doesn't push. The operator reviews and opens the PR.

---

## Task 7 (operator): migration teardown and local cleanup

**Why here:** `~/.portfolio-migration` and `scripts/migrate-fresh-deploy.sh` exist only to perform
the migration this release finishes; the folder holds the pinned CDK CLI that `PORTFOLIO_CDK_CLI`
may point at, the first release's prepare log (Task 1's records source), and possibly a backup of
old contact messages (personal data). Removing them is the last step of the same release, and it
must come after Task 6 has copied the records out. Include `.env.prod`, the merged
`fix/security-audit` branch, the legacy `.worktrees/security-audit` folder, the
`.claude/worktrees/ses-configuration-set` worktree and the migration script's local Git
exclude entry in the inventory. Record cleanup status separately from ROADMAP #1–#3.
**Out of scope:** root-user MFA and other account hygiene (not part of the release; keep it in
`TODO.md`), publishing media (#4), narrowing toolkit IDs (#11).

- [x] **Step 1 (OPERATOR): where the CDK CLI is.**
      `grep '^PORTFOLIO_CDK_CLI=' .env` (prints a path only). If it points into
      `.portfolio-migration`, reinstall per README › One-time workstation setup step 3 into
      `~/portfolio-cdk-cli` (integrity must equal the lockfile entry), set `PORTFOLIO_CDK_CLI` to
      the new absolute `package/bin/cdk`, and verify that exact path reports the pinned version
      documented in the README.

      **Verified:** The configured CDK CLI is outside the migration directory and reports the
      pinned version, `2.1149.0`.

- [x] **Step 2 (OPERATOR): inventory.** Identify prepare logs, release downloads and any
      message backup without opening or sharing contact records. Preserve the verified live and
      rollback assemblies and their provenance outside the migration folder. Confirm the
      operator's retention decision for any message backup.

      **Verified:** The migration inventory showed no message backup or export. The live and
      prior assemblies were archived under `~/portfolio-releases/` and their commit and assembly
      fingerprints rechecked. The prior release's three provenance logs were archived and
      verified against the source files.

- [x] **Step 3 (OPERATOR): disposition.** With the records and release artifacts preserved, decide
      cleanup for each target. Recheck that the current remote `fix/security-audit` tip is merged
      into GitHub `main` before approving branch removal. Confirm the exact legacy folder is
      empty, unused and absent from the linked worktree list before approving folder removal.
      Before approving removal of `.claude/worktrees/ses-configuration-set`, confirm its exact
      path and branch in `git worktree list`, that its current tip is merged into GitHub `main`,
      and that it is clean and unused. Check for untracked files and any local-only release
      files the operator needs to preserve.
      Inspect `.env.prod` locally for references and credential dependencies. Resolve credential
      rotation separately if there are keys that still need it.

      **Approved:** Remove `~/.portfolio-migration`, `scripts/migrate-fresh-deploy.sh` and its
      exact Git exclude entry, the empty `.worktrees/security-audit` folder, and the exact
      `.claude/worktrees/ses-configuration-set` worktree after preserving its local
      `.superpowers/sdd` directory and `.claude/settings.local.json`. Retain `.env.prod`.
      The remote `fix/security-audit` branch is already absent.

- [x] **Step 4 — STOP/GO (OPERATOR): approved removals.** Remove only the exact paths and remote
      branch approved in Step 3. Remove the migration script's exact exclude entry after its
      file has been removed and any dependency checked. Use Git's worktree removal for the
      approved SES worktree by exact path. Leave parent folders, the queued worktrees and the
      main checkout's `TODO.md` rewrite in place.
- [x] **Step 5 (AGENT): verify and record.** Record what was removed, retained or deferred for
      each target, including the message backup. Verify approved local removals by exact path,
      the approved SES worktree removal against the linked worktree list, approved branch
      removal with a read-only remote check, and the commit and digest of each retained release
      artifact. Keep unresolved cleanup in the branch's records.

      **Verified:** The four approved local paths and the exact exclude entry are absent.
      The SES worktree was unregistered and the other registered worktrees were preserved.
      Its local SDD records and settings are archived under
      `~/portfolio-releases/ses-configuration-set-worktree-records`. Both retained assemblies
      match their recorded fingerprints. The archived provenance logs are present, the configured
      CDK CLI still reports `2.1149.0`, and `.env.prod` was retained. No message backup was found
      in the migration inventory. The former remote branch was already absent.
