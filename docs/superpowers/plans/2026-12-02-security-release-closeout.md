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

| #   | Question                                                                                                                                                                                                                                                       | Default if you don't answer                                                                     | Needed by |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------- |
| Q1  | The aggregate (`CONSTANT`, 60/min) limit can only be exercised with traffic from about seven or more source IPs. Accept the live web ACL configuration plus the CDK test as its evidence, or provision a distributed test (validation stack or several hosts)? | Configuration evidence only; the gap is written into the record.                                | Task 4    |
| Q2  | The per-IP burst (Task 4, Step 5) deliberately blocks your own IP from `/api/*` for a few minutes. If the rule priority were wrong, it could also trip the aggregate rule and block **every** visitor's contact form for a few minutes. Run it in production?  | Yes, at a quiet time, after the synthetic submission.                                           | Task 4    |
| Q3  | Change-set ARNs contain the AWS account ID. Record them in git as `arn:aws:cloudformation:us-east-1:<account>:changeSet/…` (as the SES plan and the README's "keep your account ID out of git" do), or verbatim?                                               | Redact to `<account>`.                                                                          | Task 6    |
| Q4  | Several remediation-plan boxes describe paths that were superseded when the stack was deleted and recreated (Releases 1–3 of Task 4, the isolated validation stack). Tick them with an "N/A — superseded" note, or leave them unticked with the note?          | Tick with a bold **N/A (superseded)** note, so the checklist reads closed.                      | Task 6    |
| Q5  | `TODO.md` is committed with an older text, and your main checkout has an uncommitted rewrite. This plan edits the committed file on its branch. Should the branch adopt your uncommitted text first?                                                           | Yes: paste your current text into the branch first, then remove the finished items.             | Task 6    |
| Q6  | If the old site bucket holds anything under `assets/` (it may have your earlier media), copy it locally before deletion?                                                                                                                                       | Yes, to `~/portfolio-old-site-assets/` (outside the repo).                                      | Task 5    |
| Q7  | Teardown of `~/.portfolio-migration`: reinstall the pinned CDK CLI per README (step 3 of the workstation setup, integrity-checked) or move the existing extracted copy?                                                                                        | Reinstall per README into `~/portfolio-cdk-cli`.                                                | Task 7    |
| Q8  | `.env.prod` (gitignored, unread) and the merged remote branch `fix/security-audit` plus the empty `.worktrees/security-audit` folder: clean them up as part of this plan?                                                                                      | Yes for the branch and folder; `.env.prod` only after you inspect its keys (Task 7) and decide. | Task 7    |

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

- Region `us-east-1` on every AWS call. Profiles: `admin` for reads, toolkit deploys and bucket
  deletion; `portfolio-prepare` only for `pnpm release:prepare`; `portfolio-execute` only for
  `describe-change-set` / `execute-change-set` / `wait`. Never the root user (the `default` profile
  signs in as root: never omit `--profile`).
- The agent never runs `aws`, never pushes, never merges and never opens a PR. It may run repo
  commands, `git`, read-only `gh` (`run view`, `run list`, `secret list`, `variable list`) and
  side-effect-free `curl` against `https://iwamototech.ca` (GETs, and POSTs that are rejected
  before the Lambda runs, as listed in Task 4).
- Operator commands run in **one Git Bash session** from the up-to-date main checkout
  (`C:/Users/iwamo/Development/personal/portfolio`, which has the root `.env` that
  `release:prepare`, `release:verify` and `assets:sync` read). If the session is lost, rerun Task 1
  Step 2 (read-only) to restore the variables.
- Only **one** real contact submission in the whole plan (Task 3). Every other request to
  `/api/contact` must be rejected before the Lambda runs.
- Execute only the change-set ARN that was reviewed, frozen and verified (README › Releasing step 3).
  `FreezeAssets` goes back to `false` only after Task 3 passes.
- Committed records never contain the account ID, email addresses or message contents. Before
  committing, the agent runs `git diff --cached | grep -nE '[0-9]{12}'` (any hit must be a run ID, SHA or UUID) and reads
  the staged diff for addresses (`closeout@example.com` is the only one allowed).
- Gates are explicit: a step marked **STOP/GO** waits for the operator to type `go` after the
  agent states what will happen and why the evidence supports it.

## Error-resolution protocol (applies to every operator step)

1. **Stop.** On any non-zero exit, unexpected output or a value the step's "Expected" doesn't
   cover, the operator runs nothing further and pastes the **full** output (command included). Don't
   retry, don't "try the next step".
2. **Classify (agent).** Put the failure in one class:

   | Class                           | Typical signature                                                                                                            | First response                                                                                                                                                       |
   | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Auth / credentials              | `ExpiredToken`, `Unable to locate credentials`, `The security token included in the request is invalid`, `aws login` prompts | `aws login --profile admin`, then `aws sts get-caller-identity --profile admin` (ARN must be `:user/…` or an assumed role, never `:root`). Re-export operator creds. |
   | Permission denied by toolkit    | `cdk-portfolio-cfn-exec-role… is not authorized`, `portfolio-portfolio-prepare-… is not authorized`                          | README › Toolkit changes and troubleshooting table. A code change (policy + `policy.test.mjs` test) and a toolkit redeploy, never an ad-hoc IAM edit.                |
   | Freeze state                    | `AccessDenied` on `PutObject` to `cdk-portfolio-assets-…` while preparing; or `release:verify` "freeze" failure              | `FreezeAssets` is in the wrong state for the phase. Read it (Task 1 Step 3) before changing it.                                                                      |
   | Change-set failure              | change set `FAILED`, "didn't contain changes", prepare exit 1 or 2                                                           | Exit 2 = SES identity removal/replacement: stop, never execute. "No changes" = Branch A. Other: read `StatusReason`.                                                 |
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
   - Bucket deletion has no rollback: that's why Task 5 has two gates and an optional backup.

---

## Review Focus

1. **Deleting the live site bucket instead of the old one.** Both names share
   `portfoliostack-sitesitebucket7ca177d5-`. Task 5 compares the exact name with the
   `SiteBucketName` output and the bucket's `aws:cloudformation:stack-id` tag with the live stack ID
   before either gate.
2. **Declaring #1 done from a stale deployment.** "The form works" isn't the criterion; Task 1 ties
   the live change set to a commit that contains `<pre-purge commit>`, and Task 3 ties one response `id` to
   exactly one `Stored message` log line and one email.
3. **A wrong body hash reaching the Lambda.** The backend has no hash check of its own (only the
   Lambda URL's SigV4 check does it), so Task 4 sends `{}` with a wrong hash: `403` proves rejection at
   the origin; `400` would mean the Lambda ran (a finding), and `{}` guarantees no side effects either
   way.
4. **WAF rate rules that look fine in config but never block.** A rule whose metrics stay empty sits
   silently. Task 4 needs `429`s in the burst **and** `BlockedRequests` > 0 under `ContactRateIP`,
   with none under `ContactRateCONSTANT` (priority evidence) and no Lambda invocations during the
   burst.
5. **Executing a change set whose assets could still change.** Task 2 keeps the README order:
   prepare → freeze → `release:verify` exit 0 → execute → Task 3 → reopen.

---

## Task 0 (agent): baseline

**Files:** none.

- [ ] **Step 1:** In this worktree: `pnpm install --frozen-lockfile --prefer-offline`, then
      `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`.
      Expected: exit 0; `ℹ pass 35` (tools), infra `28 passed`, backend `21 passed`, frontend `64 passed`.
- [ ] **Step 2:** `git fetch origin && git log --oneline -1 origin/main`. If `origin/main` moved past
      `<pre-purge commit>`, list the new commits; any that touch `infra/`, `backend/`, `frontend/`,
      `packages/` or `infra/bootstrap/` change what Branch B would deploy (for example the alarms
      plan, which needs a toolkit redeploy first). Report them before Task 1.

---

## Task 1 (operator, read-only; agent decides): live inventory and branch decision

**Files:** none.

- [ ] **Step 1 (OPERATOR): identity.**

```sh
export AWS_PAGER='' AWS_REGION=us-east-1
cd C:/Users/iwamo/Development/personal/portfolio && git status --short && git log --oneline -1
aws sts get-caller-identity --profile admin --query Arn --output text
```

Expected: only `TODO.md` (and `.claude/worktrees/`) in status; HEAD = `origin/main`; ARN ends in
`:user/<name>` or is an assumed role, never `:root`. Paste back.

- [ ] **Step 2 (OPERATOR): stack, outputs and contact function.** These variables are reused by later tasks.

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

Expected: status `CREATE_COMPLETE` or `UPDATE_COMPLETE`; `ChangeSet` an ARN whose name is
`portfolio-<12 hex>-<run id>-<8 hex>` (the format `scripts/prepare-release.mjs` uses); runtime
`nodejs24.x`; `EnvKeys` contains `SES_CONFIGURATION_SET` and nothing with `AUTO_REPLY`; every echoed
variable non-empty and not `None`.

- [ ] **Step 3 (OPERATOR): toolkit state and drift.**

```sh
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin \
  --query "Stacks[0].{Status:StackStatus,Updated:LastUpdatedTime,Params:Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']}" --output json
node infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit.json"
aws cloudformation get-template --stack-name PortfolioToolkit --profile admin \
  --query TemplateBody --output json > "$TMPDIR/toolkit-live.json"
diff <(node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(process.argv[1])),null,2))" "$TMPDIR/toolkit-live.json") "$TMPDIR/toolkit.json" && echo TOOLKIT-MATCHES
```

Expected: `FreezeAssets` = `false`, and `TOOLKIT-MATCHES`. Paste the parameters (they contain the
account ID; the agent doesn't copy it into the repo).

- [ ] **Step 4 (OPERATOR): every executed change set since the recreation, and local release downloads.**

```sh
aws cloudtrail lookup-events --profile admin \
  --lookup-attributes AttributeKey=EventName,AttributeValue=ExecuteChangeSet \
  --start-time 2026-12-01T00:00:00Z --query 'Events[].CloudTrailEvent' --output json \
  | node -e "for (const e of JSON.parse(require('fs').readFileSync(0))) { const j = JSON.parse(e); console.log(j.eventTime, j.errorCode ?? 'OK', j.requestParameters?.changeSetName, j.userIdentity?.arn) }"
grep -h 'Prepared change set\|Commit ' ~/.portfolio-migration/prepare-*.log 2>/dev/null
ls -d ~/portfolio-releases/* ~/.portfolio-migration/release-* 2>/dev/null
aws cloudformation list-stacks --profile admin \
  --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE UPDATE_ROLLBACK_COMPLETE REVIEW_IN_PROGRESS ROLLBACK_COMPLETE \
  --query 'StackSummaries[].[StackName,StackStatus]' --output text
```

Expected: one `OK` line per release executed since 2026-12-01, each by
`assumed-role/portfolio-portfolio-execute-us-east-1/…`; the first release's ARN in the prepare log;
only `PortfolioStack` and `PortfolioToolkit` among the stacks (a `PortfolioSecurityValidation*`
stack means validation resources still need cleanup: add it to Task 6's records as an open item).

- [ ] **Step 5 (AGENT): decide the branch.** From the live `ChangeSet` name take `<commit12>` and
      `<run>`. Run `gh run view <run> --json headSha,conclusion,createdAt` and check `headSha` starts
      with `<commit12>`. Then:

```sh
git merge-base --is-ancestor <pre-purge commit> <headSha> && echo HAS-LAMBDA-FIX
git merge-base --is-ancestor <pre-purge commit> <headSha> && echo HAS-SES-SET
git diff --name-only <headSha> origin/main -- backend frontend infra packages pnpm-lock.yaml package.json
```

**Branch A (verify only)** when both ancestors print and every listed file is a test, spec,
README or `infra/bootstrap/` file (none of those change the release assembly; `infra/bootstrap/`
changes are covered by Step 3's drift check). **Branch B (release)** otherwise, or when the
stack's `ChangeSet` is missing. Write the decision, the live commit, run ID and redacted ARN into
the session notes; Task 6 records them.

Also curl, no credentials: `curl -sL -o /dev/null -w '%{http_code} %{url_effective}\n' https://iwamototech.ca/`
→ `200 https://iwamototech.ca/about`.

**Known failure modes**

| Symptom                 | Meaning / fix                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ARN ends in `:root`     | Wrong profile. Stop; README › One-time workstation setup step 1.                                                                                                   |
| `FreezeAssets` = `true` | A previous release never reopened publication. Branch A: reopen with SES plan B5's command after Task 3. Branch B: reopen before preparing.                        |
| No `TOOLKIT-MATCHES`    | Toolkit drift. If the diff is exactly a merged, reviewed `infra/bootstrap/` change, redeploy per SES plan B1 (a STOP/GO gate). Anything else: stop and explain it. |
| `ChangeSet` is `null`   | The stack wasn't last changed through a change set. Treat as Branch B and record it as a finding.                                                                  |
| `lookup-events` empty   | CloudTrail event history covers 90 days, so empty means the region or profile is wrong. Rerun with `--region us-east-1` explicitly.                                |

---

## Task 2 (operator; Branch B only): release the Lambda fix

**Files:** none. Skip entirely on Branch A and tick it with "N/A (Branch A)".

- [ ] **Step 1 (OPERATOR): build.** README › Releasing step 1, verbatim
      (`gh workflow run deploy.yml --ref main -f target=production -f origin-stage=signed -f expire-messages=true` …).
      Paste `run_id`, `commit`, `assembly_sha256`, `release_dir`. Agent: `commit` = `origin/main`
      head from Task 0, run conclusion `success`.
- [ ] **Step 2 (OPERATOR): prepare.** README › Releasing step 2, verbatim. Paste the whole output.
      Expected: `Prepared change set: <arn>`, `Commit <commit> · Run <run_id> · Assembly SHA-256 <digest>`,
      exit 0. Save `change_set_arn`.
- [ ] **Step 3 (OPERATOR): inspect** (execute profile):

```sh
aws cloudformation describe-change-set --change-set-name "$change_set_arn" --profile portfolio-execute --output table \
  --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]'
```

Agent expected: every row explained by the Task 1 Step 5 file list (at least `Modify
  AWS::Lambda::Function ContactFunction…`, `Replacement: False`), no `Remove`, no
`Replacement True` or `Conditional`, nothing on `AWS::SES::EmailIdentity`, `AWS::S3::Bucket` or
`AWS::CloudFront::Distribution` replacement.

- [ ] **Step 4 — STOP/GO: freeze.** Agent summarizes the change set and asks for `go`. Then:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" \
  --capabilities CAPABILITY_NAMED_IAM --parameter-overrides FreezeAssets=true --profile admin
AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"; echo "exit=$?"
```

Expected: `Successfully created/updated stack - PortfolioToolkit`, then
`Verified N frozen objects in cdk-portfolio-assets-… and M change-set asset references for <arn>`
and `exit=0`. Anything else: don't execute; reopen and prepare a fresh release.

- [ ] **Step 5 — STOP/GO: execute.** Agent re-checks: verify exit 0, the ARN matches Step 2, the
      Step 3 table is unchanged. On `go`, README › Releasing step 3's execute block for the recorded
      ARN only, then `wait stack-update-complete`. Paste the output. Expected: no output from `wait`
      and exit 0.
- [ ] **Step 6 (OPERATOR): post-update startup errors.**

```sh
aws logs tail "$log_group" --since 30m --profile admin \
  | grep -E 'Missing required environment variable|Runtime\.|ERROR' ; echo "matches=$?"
```

Expected: `matches=1` (grep found nothing). A match is a lost or failed request: record it (see
the SES plan's L-02 disposition) and continue only if it predates the update.

**Known failure modes**

| Symptom                                                     | Meaning / fix                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Workflow fails in `pnpm check`                              | `gh run view "$run_id" --log-failed`; a repo fix through a PR, then rebuild. Never edit the artifact.                                 |
| `Release assembly digest does not match`                    | Download again (README troubleshooting table).                                                                                        |
| Prepare exit 2                                              | The change set removes or replaces an SES identity. Stop; never execute it.                                                           |
| Prepare: `The submitted information didn't contain changes` | Nothing to deploy: switch to Branch A and record why Task 1 thought otherwise.                                                        |
| `is not authorized to perform` at prepare or execute        | Toolkit gap: README troubleshooting rows; code change with a `policy.test.mjs` test, toolkit redeploy, then a fresh release.          |
| `release:verify` nonzero                                    | Don't execute. Paste output; reopen (`FreezeAssets=false`) and prepare again.                                                         |
| `wait stack-update-complete` fails                          | README › Releasing step 3 failed-events query; stack rolled back to the previous release. Reopen publication after diagnosis.         |
| `UPDATE_ROLLBACK_FAILED`                                    | infra/bootstrap/README › Prepare, freeze and execute: fix the denied rollback action, `continue-update-rollback` with the admin path. |

---

## Task 3 (operator + agent): one synthetic submission, exactly one owner email (closes #1)

**Files:** none.

- [ ] **Step 1 (AGENT): side-effect-free probes** (rejected by the `ContactGuard` viewer function,
      `infra/lib/constructs/static-site.ts:87-94`, before any origin request):

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://iwamototech.ca/api/contact                         # 405
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://iwamototech.ca/api/other -d '{}'            # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://iwamototech.ca/api/contact \
  -H 'content-type: application/json' --data-binary '{}'                                            # 400 (no hash)
```

- [ ] **Step 2 (OPERATOR): the one real submission.** Run once. Don't rerun on failure (protocol).

```sh
body=$(jq -acn '{name: "Release closeout", email: "closeout@example.com", subject: "Security release closeout", message: "Synthetic submission for ROADMAP #1.\nUnicode: caf\u00e9 \u2713", website: ""}' | tr -d '\r')
hash=$(printf '%s' "$body" | sha256sum | cut -d' ' -f1)
submitted_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -s -w '\n%{http_code}\n' -X POST https://iwamototech.ca/api/contact \
  -H 'content-type: application/json' -H "x-amz-content-sha256: $hash" --data-binary "$body"
echo "$submitted_at"
```

Expected: `{"ok":true,"id":"<uuid>"}` then `200`. (`-a` keeps the body ASCII, with the Unicode as
JSON escapes, so the Windows console can't alter the bytes between hashing and sending.)

- [ ] **Step 3 (OPERATOR): logs and stored record.** Wait one minute, then:

```sh
aws logs tail "$log_group" --since 15m --profile admin \
  | grep -E 'Stored message|notification failed|Missing required environment variable|Runtime\.|ERROR'
key=$(aws logs tail "$log_group" --since 15m --profile admin | grep -o 'Stored message [^ ]* at [^ ]*' | tail -1 | awk '{print $5}')
aws s3 cp "s3://$messages_bucket/$key" - --profile admin | jq -c 'keys'
```

Expected: exactly one `Stored message <uuid> at messages/2026/12/…` whose `<uuid>` equals the
Step 2 `id`; no other matches; keys `["email","id","message","name","receivedAt","subject"]` (no
IP or user agent: L-01 live evidence).

- [ ] **Step 4 (OPERATOR): inbox.** Within 10 minutes the owner inbox has **exactly one**
      notification for "Security release closeout" (check spam too), with Reply-To
      `closeout@example.com`. Reply "one email" or the count you see.
- [ ] **Step 5 (AGENT): verdict.** #1 is done when Steps 2–4 all match.
- [ ] **Step 6 (OPERATOR, only if `FreezeAssets` is `true`, from Task 2 or as found in Task 1):
      reopen publication** with SES plan B5's command (admin profile, `FreezeAssets=false`).
      Expected: `Successfully created/updated stack - PortfolioToolkit`. Never before Step 5 passes.

**Known failure modes**

| Symptom                                    | Meaning / fix                                                                                                                                             |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `502`                                      | The Lambda crashes at startup: the fix isn't live. Read `aws logs tail "$log_group" --since 30m`; go back to Task 1 Step 5.                               |
| `500` / "Something went wrong"             | App error after start: logs. `Missing required environment variable: SES_CONFIGURATION_SET` = configuration and code out of step (SES plan L-02).         |
| `403` on the valid submission              | Hash mismatch between `printf` and the bytes sent (CRLF). Check `printf '%s' "$body" \| od -c \| tail -2`; nothing was stored. Then one retry is allowed. |
| `429`                                      | Your IP is rate limited (a recent burst). Wait 5 minutes; nothing was stored.                                                                             |
| `200`, log has `Owner notification failed` | Stored but not mailed: SES. `AccessDenied` naming a configuration set → SES plan; `MessageRejected` → identity verification / sandbox.                    |
| Two emails, or two `Stored message` lines  | M-01 regression or a duplicate request. Stop; compare request IDs in the log before anything else.                                                        |

---

## Task 4 (operator + agent): live evidence for each finding

**Files:** none (evidence goes into Task 6).

- [ ] **Step 1 (AGENT): repo evidence.** In this worktree, run and keep the result lines:

| Finding | Command                                                                                                                                                                                   | Expected                                                                                                                                                                                          |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H-01    | `node --test scripts/deploy-workflow.test.mjs scripts/deploy-assembly.test.mjs scripts/release-packaging.test.mjs scripts/verify-release-assets.test.mjs infra/bootstrap/policy.test.mjs` | all pass, including `manual releases are main-only, publish artifacts and have no AWS access`                                                                                                     |
| M-01    | `pnpm --filter @portfolio/backend test contact.service` and `pnpm --filter @portfolio/infra test -t "recipient"`                                                                          | 5 passed (includes `sends only the owner notification with a stale auto-reply setting`); 1 passed, 27 skipped (`requires every recipient to match the owner and requires the recipient key`)      |
| M-02    | `pnpm --filter @portfolio/frontend test prerender ContactForm`                                                                                                                            | 2 files, 20 passed, including `disables native contact submission in the prerendered page`, `hashes the exact UTF-8 JSON body in production`, `sends no request when the production digest fails` |
| M-03    | `pnpm --filter @portfolio/infra test -t "rate limits                                                                                                                                      | canonical POST"`and`pnpm --filter @portfolio/backend test contact.lambda`                                                                                                                         | 2 passed, 26 skipped (`attaches IP and aggregate API rate limits in that order`, `only admits canonical POST /api/contact with a body hash at the viewer`); `accepts a UTF-8 Function URL request without starting a local listener` passes |
| L-01    | `pnpm --filter @portfolio/infra test -t "expires messages"`                                                                                                                               | `expires messages, noncurrent versions, and empty delete markers under messages/ only` passes                                                                                                     |
| L-02    | `pnpm --filter @portfolio/frontend test localMedia` (on this Windows host the junction fixture runs here: the remediation plan's "separate junction check")                               | 7 passed                                                                                                                                                                                          |
| L-03    | `node --test scripts/assets-sync.test.mjs`                                                                                                                                                | 5 tests pass, including `does not follow directory links in the publication tree`                                                                                                                 |
| L-04    | `pnpm --filter @portfolio/backend test bootstrap`                                                                                                                                         | passes (`127.0.0.1`, IPv4)                                                                                                                                                                        |

- [ ] **Step 2 (AGENT): M-02 live markup** (no credentials):

```sh
curl -s https://iwamototech.ca/contact/ | grep -oE 'method="post"|<fieldset disabled=""|<noscript>Enable JavaScript[^<]*'
```

Expected: all three, the same as the local build (`frontend/dist/contact/index.html`).

- [ ] **Step 3 (OPERATOR): M-03 origin and wrong hash.**

```sh
url=$(aws lambda get-function-url-config --function-name "$fn" --profile admin --query FunctionUrl --output text)
curl -s -o /dev/null -w 'direct %{http_code}\n' -X POST "${url%/}/api/contact" -d '{}'
zeros=$(printf '0%.0s' {1..64})
curl -s -o /dev/null -w 'wrong-hash %{http_code}\n' -X POST https://iwamototech.ca/api/contact \
  -H 'content-type: application/json' -H "x-amz-content-sha256: $zeros" --data-binary '{}'
aws lambda get-function-url-config --function-name "$fn" --profile admin --query AuthType --output text
```

Expected: `direct 403`, `wrong-hash 403`, `AWS_IAM`. A `wrong-hash 400` means the Lambda ran on a
bad hash: a live M-03 finding (no side effects, because `{}` fails validation).

- [ ] **Step 4 (OPERATOR): M-03 web ACL configuration and association.**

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

- [ ] **Step 5 — STOP/GO (OPERATOR): per-IP burst and rule priority.** Needs Q2 = yes and Task 3 done
      at least 5 minutes earlier. About 100 rejected requests in about a minute from one IP. With
      priority 0 on the IP rule, the aggregate rule never sees the blocked ones, so it stays under
      60; with the priorities reversed it would see all 100 and block.

```sh
start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
for i in $(seq 1 100); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST https://iwamototech.ca/api/contact \
    -H 'content-type: application/json' -H "x-amz-content-sha256: $zeros" --data-binary '{}'
  sleep 0.4
done | sort | uniq -c
echo "start=$start end=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

Expected: only `403` and `429`, with at least 10 `403` and the majority `429` (WAF enforcement is
approximate and takes some seconds). No `200`, `400` or `5xx`.

- [ ] **Step 6 (OPERATOR): metrics, 5–10 minutes after the burst.**

```sh
aws cloudwatch list-metrics --namespace AWS/WAFV2 --metric-name BlockedRequests --profile admin --output json
for rule in ContactRateIP ContactRateCONSTANT; do
  echo "== $rule"
  aws cloudwatch get-metric-statistics --namespace AWS/WAFV2 --metric-name BlockedRequests \
    --dimensions Name=WebACL,Value=ContactWebAcl Name=Rule,Value=$rule \
    --start-time "$start" --end-time "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --period 60 --statistics Sum \
    --profile admin --query 'Datapoints[].[Timestamp,Sum]' --output text
done
aws cloudwatch get-metric-statistics --namespace AWS/Lambda --metric-name Invocations \
  --dimensions Name=FunctionName,Value="$fn" --start-time "$start" --end-time "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --period 60 --statistics Sum --profile admin --query 'Datapoints[].[Timestamp,Sum]' --output text
curl -s -o /dev/null -w 'after %{http_code}\n' -X POST https://iwamototech.ca/api/contact \
  -H 'content-type: application/json' -H "x-amz-content-sha256: $zeros" --data-binary '{}'
```

Agent: the `get-metric-statistics` dimensions must match `list-metrics` exactly (`WebACL` is the
ACL's metric name `ContactWebAcl`, rule names are the rules' metric names). If `list-metrics`
shows another dimension set (for example an extra `Region`), rewrite `--dimensions` to match and
ask for a rerun. Expected: `ContactRateIP` sums to roughly the `429` count; `ContactRateCONSTANT`
prints nothing; Lambda `Invocations` prints nothing (no request reached the function); `after 403`
once the block expires (rerun the last curl every minute if it's still `429`).

- [ ] **Step 7 (OPERATOR): L-01 lifecycle and versioning.**

```sh
aws s3api get-bucket-lifecycle-configuration --bucket "$messages_bucket" --profile admin --output json
aws s3api get-bucket-versioning --bucket "$messages_bucket" --profile admin --output text
```

Expected: two `Enabled` rules on prefix `messages/` (shown as `Filter.Prefix` or `Prefix`): one
with `Expiration.Days` 180 and `NoncurrentVersionExpiration.NoncurrentDays` 7, one with
`Expiration.ExpiredObjectDeleteMarker` true; versioning `Enabled`.

- [ ] **Step 8 (OPERATOR): M-01 recipient scope and H-01 operator boundary.**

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

Expected: one `ses:SendEmail` statement with resources `identity/*` and
`configuration-set/PortfolioStack-contact-mail` and condition keys `ForAllValues:StringEquals`,
`Null`, `StringEquals`; no OIDC provider (`oidc-done` alone); both stacks `… does not exist`;
principals `role/portfolio-preparer` and `role/portfolio-executor` respectively; prepare
`ExecuteChangeSet implicitDeny`; execute `ExecuteChangeSet allowed`, `CreateChangeSet implicitDeny`,
`UpdateStack implicitDeny`.

- [ ] **Step 9 (AGENT): H-01 GitHub side.**
      `gh secret list`, `gh secret list --env prod`, `gh variable list --json name -q '.[].name'`.
      Expected: no secrets; variables `HOSTED_ZONE_ID`, `PORTFOLIO_AWS_ACCOUNT`, `VITE_SITE_URL`
      (optionally `PORTFOLIO_BOOTSTRAP_QUALIFIER`), nothing starting with `AWS_`.

**Known failure modes**

| Symptom                                                             | Meaning / fix                                                                                                                                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Burst shows no `429`                                                | Check Step 4's association first. Then the metrics: rule counted but didn't block = action; nothing counted = scope-down. Live finding: record, don't patch here. |
| `ContactRateCONSTANT` has blocks                                    | Priority or scope problem, and all visitors were briefly blocked. Live finding; stop the evidence work and plan a fix.                                            |
| Lambda `Invocations` during the burst                               | Requests reached the origin (Step 3 should have shown it). Correlate with log request IDs.                                                                        |
| `simulate-principal-policy` `AccessDenied`                          | `admin` lacks `iam:SimulatePrincipalPolicy`; record the trust-policy evidence instead and note the gap.                                                           |
| `get-bucket-lifecycle-configuration` `NoSuchLifecycleConfiguration` | The release was built with `expire-messages=false`. L-01 stays open; the next release must use `-f expire-messages=true`.                                         |

---

## Task 5 (operator): delete the old site bucket (closes #2)

**Files:** none.

- [ ] **Step 1 (OPERATOR): identify, read-only.**

```sh
old=portfoliostack-sitesitebucket7ca177d5-hlj08wnax3vj
echo "live site bucket: $site_bucket"
aws s3api head-bucket --bucket "$old" --profile admin && echo EXISTS
aws s3api get-bucket-tagging --bucket "$old" --profile admin --output text
aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --query 'Stacks[0].StackId' --output text
aws s3api get-bucket-versioning --bucket "$old" --profile admin --output text
aws s3api list-object-versions --bucket "$old" --profile admin --output json \
  --query '{versions:length(Versions || `[]`),markers:length(DeleteMarkers || `[]`),assets:Versions[?starts_with(Key,`assets/`)].Key}'
aws s3api get-bucket-policy --bucket "$old" --profile admin --query Policy --output text
```

Expected: `$old` ≠ `$site_bucket`; the tag `aws:cloudformation:stack-id` names a stack ID **different**
from the live `StackId` (the deleted stack); versioning `Enabled`; counts printed. If the bucket
doesn't exist (`404`/`Not Found`): #2 is already done; record it and skip to Task 6.

- [ ] **Step 2 (AGENT): gate check.** All of: the exact name differs from `$site_bucket`; the
      tag's stack ID differs from the live one (or there is no tag and the creation predates the
      live stack's `Created`); the bucket policy grants nothing to a live distribution. List the
      `assets/` keys for Q6.
- [ ] **Step 3 (OPERATOR, only if Q6 = yes and assets exist): backup.**

```sh
aws s3 sync "s3://$old/assets" ~/portfolio-old-site-assets --profile admin
```

- [ ] **Step 4 — STOP/GO: empty and delete.** The agent restates the bucket name, version and marker
      counts and the Step 2 results. On `go`:

```sh
if [ -z "$site_bucket" ] || [ "$old" = "$site_bucket" ]; then echo "REFUSING: live or unknown site bucket"; else
batch=$(cygpath -m "$TMPDIR")/delete-batch.json
while :; do
  aws s3api list-object-versions --bucket "$old" --max-items 500 --profile admin --output json \
    | jq -c '{Objects: ([.Versions[]?, .DeleteMarkers[]?] | map({Key, VersionId})), Quiet: true}' | tr -d '\r' > "$batch"
  count=$(jq '.Objects | length' < "$batch" | tr -d '\r')
  echo "deleting $count"
  [ "${count:-0}" -gt 0 ] || break
  aws s3api delete-objects --bucket "$old" --delete "file://$batch" --profile admin --output json \
    | jq -c '{errors: (.Errors // [] | length)}'
done
aws s3api delete-bucket --bucket "$old" --profile admin && echo DELETED
fi
```

(Same loop as the migration script's `delete_bucket`, which already worked on this workstation.
The `if` guard refuses when `$site_bucket` is empty (lost session: rerun Task 1 Step 2) or equal to
the old name. `REFUSING` means stop.)
Expected: decreasing `deleting N` lines with `{"errors":0}`, then `deleting 0`, then `DELETED`.

- [ ] **Step 5 (OPERATOR): confirm.**
      `aws s3api head-bucket --bucket "$old" --profile admin` → `Not Found` (404), and
      `curl -sL -o /dev/null -w '%{http_code}\n' https://iwamototech.ca/` (agent too) → `200`.

**Known failure modes**

| Symptom                             | Meaning / fix                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `{"errors":N>0}`                    | Paste the errors (`--output json` without the `jq`). `AccessDenied`: bucket policy or wrong profile. Don't rerun the loop until explained. |
| `BucketNotEmpty` on `delete-bucket` | Something still writes or versions were missed. Rerun Step 1's counts; repeat the loop only if the new objects are explained.              |
| `MFA Delete` error                  | The bucket has MFA delete: it needs the root user's MFA device. Stop and decide with the operator.                                         |
| `cygpath: command not found`        | Not Git Bash. Use `batch=C:/Users/<you>/AppData/Local/Temp/delete-batch.json`.                                                             |
| Tag names the live stack            | **It's the live bucket.** Stop. ROADMAP #2's name is wrong; report it.                                                                     |

---

## Task 6 (agent): records

**Files:**

- Modify: `docs/superpowers/plans/2026-12-01-security-audit-remediation.md` (checkboxes; new `## Close-out evidence (2026-12-0X)` section before `## Review follow-up`)
- Modify: `ROADMAP.md` (P0 #1–#3; Phase 1.5 heading and M-03 line)
- Modify: `TODO.md` (per Q5)
- Modify: `docs/superpowers/plans/2026-12-01-ses-configuration-set.md` (B0–B5 boxes, only if Task 1 shows its rollout was the live or an executed release)

- [ ] **Step 1: evidence section.** One table row per finding: finding, repo evidence (Task 4
      Step 1 test names), live evidence (the exact observed values from Tasks 3–5), status
      (Closed / Open with reason). Then a **Releases** table, one row per executed change set
      from Task 1 Step 4 (and Task 2 if run): date, commit (full SHA from `gh run view`), run ID,
      assembly SHA-256 (when known), change-set ARN redacted per Q3, outcome. Note the aggregate-limit
      evidence per Q1 and the 180-day retention decision (fact 7).
- [ ] **Step 2: checkboxes.** Tick each box whose evidence is in Step 1. Defaults per Q4:

| Section                             | Disposition                                                                                                                                                                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release preparation (5 items)       | 1, 3: done (migration inventory; `deploy-workflow.test.mjs`). 2: done via Task 4 Step 8 env keys and the stack recreation. 4: N/A (no existing stack was kept). 5: done with the note that the final stack went live directly; cite Tasks 3–4. |
| Task 1 H-01 (8 items)               | Done, citing tests and Task 4 Steps 8–9; the validation rollback rehearsal is N/A unless Task 1 Step 4 found a validation stack.                                                                                                               |
| Task 2 M-01, Task 3 M-02, Tasks 5–8 | Done (tests + Tasks 3, 4).                                                                                                                                                                                                                     |
| Task 4 M-03                         | Assertions item and the validation-metrics item: done with Task 4 Steps 3–6 (aggregate per Q1). Releases 1–3: **N/A (superseded)**: fresh stack at `signed`.                                                                                   |
| Final verification                  | Items 1–3: done. Item 4 (before publication) and item 5 (`prod` environment): stay unticked; they belong to ROADMAP #7/#8.                                                                                                                     |

- [ ] **Step 3: ROADMAP.** P0 #1 and #2 → ✅ with a one-line result; #3 → ✅ linking the evidence
      section; the P0 intro and "Outstanding work" paragraph no longer say the form returns 502.
      Phase 1.5 heading → `✅ (closed 2026-12-0X)`, M-03 line → ✅ without "waits on #1". Any open
      item from Task 4 becomes a new ranked item instead.
- [ ] **Step 4: TODO.md.** Per Q5, remove the finished deployment and records items; keep media,
      account hygiene and anything Task 7 leaves undone.
- [ ] **Step 5: verify and commit.**

```sh
pnpm format:check
grep -c '^- \[ \]' docs/superpowers/plans/2026-12-01-security-audit-remediation.md   # expect 2
HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check
git add ROADMAP.md TODO.md docs/superpowers/plans/
git diff --cached | grep -nE '[0-9]{12}' ; echo "grep-exit=$?"   # every hit must be a run ID, SHA or UUID, never the account ID
git commit -m "docs: close out the 2026-11-30 security review with live evidence"
```

The agent doesn't push. The operator reviews and opens the PR.

---

## Task 7 (operator; agent checks): migration teardown and local cleanup

**Why here:** `~/.portfolio-migration` and `scripts/migrate-fresh-deploy.sh` exist only to perform
the migration this release finishes; the folder holds the pinned CDK CLI that `PORTFOLIO_CDK_CLI`
may point at, the first release's prepare log (Task 1's records source), and possibly a backup of
old contact messages (personal data). Removing them is the last step of the same release, and it
must come after Task 6 has copied the records out. `.env.prod`, the merged `fix/security-audit`
branch and the empty `.worktrees/security-audit` folder are leftovers of the same security work.
**Out of scope:** root-user MFA and other account hygiene (not part of the release; keep it in
`TODO.md`), publishing media (#4), narrowing toolkit IDs (#11).

- [ ] **Step 1 (OPERATOR): where the CDK CLI is.**
      `grep '^PORTFOLIO_CDK_CLI=' .env` (prints a path only). If it points into
      `.portfolio-migration`, reinstall per README › One-time workstation setup step 3 into
      `~/portfolio-cdk-cli` (integrity must equal the lockfile entry), set `PORTFOLIO_CDK_CLI` to
      the new absolute `package/bin/cdk`, and check `node "$PORTFOLIO_CDK_CLI" --version` →
      `2.1149.0 …`.
- [ ] **Step 2 (OPERATOR): what else is in the folder.**
      `ls ~/.portfolio-migration; du -sh ~/.portfolio-migration/messages-backup 2>/dev/null`.
      If `messages-backup` exists, it's personal data from the old stack: decide to delete it
      (default) or move it to encrypted storage.
- [ ] **Step 3 — STOP/GO (OPERATOR): delete.** Agent confirms Task 6 is committed, the live
      release's download isn't inside the folder (fact 8; move it to `~/portfolio-releases/` first if
      it is), and Step 1 passed. Then:

```sh
rm -rf ~/.portfolio-migration
rm scripts/migrate-fresh-deploy.sh
sed -i '\#^/scripts/migrate-fresh-deploy.sh$#d' .git/info/exclude
```

- [ ] **Step 4 (OPERATOR, per Q8): `.env.prod`.** `cut -d= -f1 .env.prod` (keys only) and paste.
      Agent: `git grep -n 'env.prod'` finds no reader in the repo (none on `<pre-purge commit>`), so unless the
      keys show a use outside the repo, it's unused; delete it, and rotate any AWS key it held
      (`AWS_ACCESS_KEY_ID` present → deactivate that key in IAM).
- [ ] **Step 5 (OPERATOR, per Q8): branch and folder.**
      `git branch -r --merged origin/main | grep fix/security-audit` must print it; then
      `git push origin --delete fix/security-audit`, and remove `.worktrees/security-audit` once no
      program has it open (`rmdir .worktrees/security-audit .worktrees`).
- [ ] **Step 6 (AGENT): confirm.** `pnpm release:prepare` isn't run here; instead check the operator's
      pasted `node "$PORTFOLIO_CDK_CLI" --version` and `git status --short` in the main checkout
      (no `scripts/migrate-fresh-deploy.sh`). Update `TODO.md` on this branch if Step 4 or 5 was
      deferred, then `git commit -m "docs: record the migration teardown"` (no push).
