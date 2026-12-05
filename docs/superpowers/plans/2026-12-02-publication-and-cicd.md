# Publication and Per-Component CI/CD Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish the repository without secrets or personal data (#7), protect it (#8), and replace
the single credential-free CI job with path-filtered CI plus per-component CD (#9), kept current by
Dependabot (#15) and guarded by a Lighthouse budget (#21).

**Architecture:** Publication uses a **new repository** that receives a filtered copy of `main`. The
current repository, with its orphaned commits, pull-request refs and run logs, stays private and
archived. After publication, a `main` ruleset requires one always-reported `CI result` check. A
`changes` job computes which components a pull request touches, and component jobs run only for
those. CD adds three workflows. Each builds in a job without AWS access and hands a hashed artifact
to a deploy job. That job runs in a protected environment and assumes one GitHub OIDC role. The
toolkit creates the role, and the role trusts exactly that environment and workflow file. The
frontend syncs S3 and invalidates CloudFront. The backend publishes a Lambda version, smoke-tests it
and moves the `live` alias that CloudFront's origin uses. Infra prepares a change set, runs a guard,
and executes it after a `prod` reviewer approves.

**Tech Stack:** GitHub (rulesets, environments, OIDC subject customization, secret scanning,
Dependabot) via `gh` and `gh api`. GitHub Actions with SHA-pinned actions, including
`aws-actions/configure-aws-credentials`. `git filter-repo` and `gitleaks`. AWS CDK `aws-cdk-lib`
^2.270 (Lambda `Version`/`Alias`/`FunctionUrl`). Hand-written CloudFormation in
`infra/bootstrap/toolkit.mjs`. `node:test` for scripts and the toolkit, Vitest for infra, and
`@lhci/cli` for Lighthouse.

**Spec:** [ROADMAP.md › P2 #7, #8, #9](../../../ROADMAP.md) and P3 #15, #21. The H-01 rationale is
in the [differential review](../../security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md). The
publication checklist and the recorded OIDC subject are in the last section of the
[remediation plan](2026-12-01-security-audit-remediation.md).

## Open questions (operator decides before the named part starts)

| #   | Question                                                                                                                                                            | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                 | Needed by |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Q1  | How to publish: (A) flip this repo public, (B) rewrite history in place and force-push, (C) new repo with filtered history, (D) new repo with one squashed commit   | **C.** A exposes three private addresses in history (see History findings). It also exposes 13 orphaned pre-rewrite commits that GitHub still serves by SHA, whose author is a personal address. B can't remove `refs/pull/1..3/head` or the orphaned commits without GitHub Support. D loses the commit trail that the audit reports cite. C keeps 14 early commit IDs unchanged (see A3) and leaves everything else private. | Part A    |
| Q2  | Which strings to scrub with `--replace-text`                                                                                                                        | The two `@gmail.com` addresses and the `@iwamototech.ca` address found in A1, replaced with `owner@example.com`, `sender@example.com` and `contact@example.com`. Also drop `.pnpm-store/` (an 8 KB index and a worktree symlink committed in `<pre-purge commit>`). Keep author identities as they are (`19CWI <>`), because a mailmap would change every commit ID.                                                                      | Part A    |
| Q3  | Publish `docs/security-audits/` and `docs/superpowers/plans/`?                                                                                                      | **Yes.** They contain no credentials, every finding is remediated, and they demonstrate the practice the repo exists to show. They name the old site bucket, one Lambda request ID and `my-first-configuration-set`; none of these grants access.                                                                                                                                                                              | Part A    |
| Q4  | What happens to the current repo                                                                                                                                    | Rename it to `my-portfolio-private-archive` and archive it (reversible). Don't delete it: its run logs and PR history are the deployment record for 2026-12-01.                                                                                                                                                                                                                                                                | Part A    |
| Q5  | Public artifacts and logs show the AWS account ID (release assembly ARNs), hosted zone ID, bucket names and change-set ARNs                                         | Accept them. None is a credential, and AWS IAM and the toolkit's scoping are the boundary. Cut artifact retention to 1 day in `release-build.yml` and the CD workflows.                                                                                                                                                                                                                                                        | Part C    |
| Q6  | Ruleset bypass for the admin                                                                                                                                        | `bypass_mode: "pull_request"`. The admin can still merge a red PR in an emergency, but nobody pushes directly to `main`. Require 0 approvals (solo maintainer).                                                                                                                                                                                                                                                                | Part B    |
| Q7  | Infra CD trust: the roadmap says "one role per pipeline, `environment:prod`". The toolkit's `SeparateOperators` rule needs separate prepare and execute principals. | Two infra roles. `gh-infra-plan` trusts `environment:prod-plan` (main only, no reviewers) and `gh-infra-execute` trusts `environment:prod` (reviewers). Both are pinned to `cd-infra.yml`. Frontend and backend have one role each on `environment:prod`.                                                                                                                                                                      | Part F    |
| Q8  | Guard semantics                                                                                                                                                     | Every infra execute waits for a `prod` reviewer. A tripped guard (removal, replacement, IAM/policy change, SES identity change) also fails the plan job. Only a `workflow_dispatch` with `allow-guarded-changes: true` from `main` lets it through to that review.                                                                                                                                                             | Part I    |
| Q9  | Asset freeze in the pipeline. `release:verify` requires the `FreezeAssets` deny, which only the toolkit administrator can set.                                      | In the pipeline, verify every frozen-asset SHA-256 immediately before executing, without the freeze check (`requireFreeze: false`). Only the operator and the finished plan job can write the asset bucket. This is a second deliberate relaxation, so it's gated with G4. Operator releases keep the freeze.                                                                                                                  | Part I    |
| Q10 | Lambda versions snapshot environment variables. After an infra change to the function's configuration, `live` keeps serving the old configuration.                  | `cd-infra.yml` calls `cd-backend.yml` (`workflow_call`) when the change set modifies `AWS::Lambda::Function`.                                                                                                                                                                                                                                                                                                                  | Part I    |
| Q11 | Dependabot or Renovate                                                                                                                                              | **Dependabot.** It's built in, so no third-party app gets write access. It supports pnpm 7–12 with a single-document `pnpm-lock.yaml` (ours is one document, `lockfileVersion: '9.0'`) and updates SHA pins plus their same-line `# vN` comments. It has `cooldown`. Renovate is better at monorepos but needs an app installation.                                                                                            | Part E    |
| Q12 | Lighthouse thresholds                                                                                                                                               | Measure first (D1 Step 1). Then `categories:accessibility` error at 1.0, `categories:performance` warn at 0.9, and byte budgets at measured + 20 % as `error`.                                                                                                                                                                                                                                                                 | Part D    |
| Q13 | Turn on `sha_pinning_required` (repo Actions setting)                                                                                                               | Yes, in B1. Every workflow already pins full SHAs (enforced by `scripts/deploy-workflow.test.mjs`).                                                                                                                                                                                                                                                                                                                            | Part B    |
| Q14 | Do #11 (narrow the toolkit's `*` resource IDs) before Part G                                                                                                        | Yes. `distribution()` in `toolkit.mjs` is `distribution/${DistributionId}`, and that parameter is `*` in production. Until #11 lands, the frontend role could invalidate any distribution in the account. The `toolkit-hardening` worktree owns #11.                                                                                                                                                                           | Part G    |

### Decisions (2026-12-04, owner; recorded by the orchestrator)

From the 2026-12-04 re-evaluation after merging `main` (`<pre-purge commit>`). The owner answered "defaults", so each takes the recommendation. Q1–Q14 above are still open unless a decision below settles them.

1. **Q-A, state bucket:** in `PortfolioToolkit`, behind the parameter `TerraformState` (default `false`) and the condition `TerraformStateEnabled`. It's deployed with Part F's roles in the single G4 toolkit update, and its compact size is measured against the 51,200-byte limit.
2. **Q-B, where Terraform plans run:** on `main` only. The reviewer reads the `main` plan before approving `apply`. PRs get the credential-free `fmt`/`validate`/`tflint` only. No `StringLike` trust exception.
3. **Q-C, Terraform version:** pin 1.17.x exactly (`terraform/.terraform-version`). Add the Dependabot `terraform` ecosystem for the provider, and drop it if its first run errors (docs list support up to 1.15.x); then bump by hand.
4. **Q-D, CSP or route changes after Part G:** `cd-frontend` refuses to upload when the live CSP doesn't cover the build (coverage guard). `cd-infra` calls `cd-frontend` after an execute that changed the headers policy or the SPA rewrite function. Accepted: a minutes-long, theme-only degradation under `enforce`. No transitional retained-hash list.
5. **Q-E, infra CD guard:** rows whose details are all `ResourceAttribute` / `Dynamic`, with no `Static` detail (including `Lambda::Permission` and `Conditional` rows), are reported but don't trip. Tested against the recorded 11-row contact-code shape (run `47429787494`, CSP plan › Follow-up release).
6. **Q-F, infra CI scope:** the infra CI job (`synth:check` with no env, then `test:csp`) runs on frontend, backend, `packages/shared`, `scripts/csp-coverage.mjs` and `infra/cdk.json` changes as well as `infra/**`, since synth reads both builds.
7. **Q-G, artifact retention:** 7 days for operator `deploy.yml`/release-build runs (a freeze-verify-execute window can span hours); 1 day for CD artifacts. This amends Q5.
8. **Q-H, Cloudflare identifiers:** the account ID and the Web Analytics site tag are GitHub environment variables, never committed.
9. **Ordering (orchestrator, from the re-evaluation):** Part G (frontend CD) starts only after the CSP plan's Part C (enforce, on or after 2026-12-11), so its coverage guard runs against the enforcing header. Part K's first apply (K6) confirms against the real API that the read-only Cloudflare token can import the Web Analytics site; if it can't, stop and decide the token scope.
10. **Owner standing constraints:** the frontend CI job keeps the "Test the frontend with a site URL" step (`VITE_SITE_URL`), and the infra CI job uses `synth:check` with no env.

## History findings (read-only scan, 2026-12-02)

Values are deliberately not reproduced. The commands in A1 print locations only.

- **Credentials: none found.** `git grep` over all 44 reachable commits finds no `AKIA`/`ASIA` keys,
  private keys, GitHub tokens or quoted secret assignments. The only 12-digit numbers are the
  fixtures `000000000000`, `123456789012` and `999999999999`, and the only hosted zone ID is the
  fixture `Z0123456789ABCDEFGHIJ`. GitHub has 0 repository and 0 `prod` environment secrets.
- **Private email addresses in content.** Two `@gmail.com` addresses are in `.env.example`,
  `README.md` and `infra/test/portfolio-stack.test.ts`, from `<pre-purge commit>` until `<pre-purge commit>` removed them.
  One `@iwamototech.ca` address is in `infra/cdk.json`, from `<pre-purge commit>` until `<pre-purge commit>`. Both are
  reachable from `main`.
- **Orphaned commits on GitHub.** The 3 failed `Deploy` runs reference `<orphaned commit>` and `<orphaned commit>`.
  Walking their parents through the API finds 13 commits that aren't in local history:
  `<orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit> → <orphaned commit>`
  (a root commit). This is the pre-rewrite copy of the history. Its author and committer email is a
  personal `@gmail.com` address, and `<orphaned commit>`/`<orphaned commit>` contain the same private addresses.
  GitHub serves them by SHA, and they would become public with the repo.
- **Pull-request refs.** `refs/pull/1/head` (`<pre-purge commit>`), `refs/pull/2/head` (`<pre-purge commit>`) and
  `refs/pull/3/head` (`<pre-purge commit>`) exist. Users can't delete them.
- **Branches and tags.** The remote has only `main`. The local tracking refs
  `origin/fix/security-audit`, `origin/worktree-ses-configuration-set` and
  `origin/chore/release-env-and-ses-followups` are stale (deleted on GitHub), and every one is
  contained in `origin/main`. There are no tags.
- **Repo settings.** A `prod` environment already exists (created 2026-12-01). It holds stale
  variables `AUTO_REPLY_ENABLED`, `PORTFOLIO_STACK`, `SENDER_EMAIL` (a private address), `SITE_NAME`
  and `VITE_SITE_URL`. Its "protected branches only" policy currently admits **every** branch,
  because no branch is protected. There are 4 unexpired release artifacts (7-day retention). The
  current OIDC `sub_claim_prefix` is `repo:19CWI@70977642/my-portfolio@1478693279` (immutable
  format). Rulesets return HTTP 403 "Upgrade to GitHub Pro or make this repository public".

## Repo facts that differ from the ROADMAP

- `frontend/src/content/projects.ts` says the portfolio is "deployed via GitHub Actions with OIDC".
  That's untrue today, and becomes true again only after Part G.
- #9 says one role per pipeline on `environment:prod`. The toolkit's `SeparateOperators` rule makes
  infra need two principals (Q7).
- #9 doesn't mention that a `live` alias freezes the function configuration as well as the code
  (Q10).
- #9's frontend CD is coupled to more than routes. `release:verify` also reads `BucketDeployment`
  sources, and the execution policy's `InvokeDeploymentProvider`/`DeploymentLayers` statements are
  still needed for the release that removes `BucketDeployment`.
- `scripts/prepare-release.mjs` refuses to run when `GITHUB_ACTIONS === 'true'` and requires the
  private `OWNER_EMAIL`/`SENDER_EMAIL`. Infra CD needs a pipeline mode that reuses the previous
  parameter values (CDK `--previous-parameters`, default true) so GitHub never holds them.
- `PORTFOLIO_REPOSITORY` defaults to `19CWI/my-portfolio` (`scripts/prepare-release.mjs:50`). Q4
  keeps that name for the new repo; any other name needs this default changed.

## Global Constraints

- Owner `19CWI` (user ID `70977642`), repo `my-portfolio`, AWS profile `admin`, region `us-east-1`,
  stack `PortfolioStack`, toolkit `PortfolioToolkit`, qualifier `portfolio`.
- The ruleset's required check is `context: "CI result"`, `integration_id: 15368` (the GitHub
  Actions app, confirmed on the `verify` check run of `<pre-purge commit>`). Until Part C lands it is
  `verify`.
- Every `uses:` is a full 40-hex SHA with a same-line `# vX.Y.Z` comment. This is already enforced
  for `ci.yml`/`deploy.yml` and extends to every workflow file.
- No `pull_request_target`. `id-token: write` appears only at **job** level, only on deploy jobs that
  declare an `environment:`, and never in a job that runs `pnpm install`.
- OIDC subject (after B4): `<sub_claim_prefix>:environment:<env>:job_workflow_ref:19CWI/my-portfolio/.github/workflows/<file>@refs/heads/main`.
  `<sub_claim_prefix>` is read from `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub`,
  never typed by hand. A new repo gets a new repo ID.
- Toolkit role names: `portfolio-${Qualifier}-gh-frontend`, `-gh-backend`, `-gh-infra-plan` and
  `-gh-infra-execute`. Their trust always uses `StringEquals` on `aud` = `sts.amazonaws.com` and on
  the full `sub`.
- Environments: `prod` (reviewer `19CWI`, `prevent_self_review: false` because there's one
  maintainer, deployment branch `main` only) and `prod-plan` (no reviewers, `main` only).
- Cache-Control stays as it is today. `static/*` gets `public, max-age=31536000, immutable`.
  Everything else outside `assets/` gets `public, max-age=0, must-revalidate`. `assets/*` is never
  written or deleted by CD.
- The backend smoke test sends a body-less signed-URL-shaped event (`body: "{}"`) to the new
  **version** and expects HTTP 400 (validation), which stores nothing and sends no email.
- Full gate before every commit: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`. Baselines are 35
  `test:tools` tests and 28 infra tests.

## Review Focus

1. **A required check that is never reported.** If the ruleset requires a context no job emits
   (renamed job, a workflow skipped by `paths:`), every PR shows "Expected — Waiting" forever. CI has
   no `paths:` filter, and `summary` uses `if: always()`. C2 tests both, and C3 switches the ruleset
   only after a PR has reported `CI result`.
2. **A filtered history that still leaks.** A3 reruns gitleaks and the A1 greps on the filtered
   clone and must find zero private addresses before G1.
3. **An OIDC trust broader than intended.** A `StringLike`, a missing `job_workflow_ref` or a
   name-only subject would let another workflow or branch deploy. F1's tests pin exact `StringEquals`
   subjects per role, and F4 proves that a PR branch is denied.
4. **CD overwriting media.** A `--delete` sync at the bucket root would remove `assets/*`. G2's tests
   assert that no root-level command carries `--delete` and that every shell sync excludes
   `assets/*`. F1 adds an explicit deny on `assets/*` to the frontend role.
5. **A route added without an infra deploy.** The new page would serve the SPA shell. G2's route
   guard fails the frontend deploy when `dist` has a route that the live `<stack>-spa-rewrite`
   function lacks.

## Error-resolution protocol (every operator step)

When a command fails or its output differs from **Expected**:

1. **Stop.** Run nothing else, and don't retry with different flags.
2. **Paste the full output** (command, exit code, and stderr). Redact only email addresses and
   credentials, never ARNs or error codes.
3. **The agent classifies the failure** before suggesting anything, using
   superpowers:systematic-debugging (read the error, form one hypothesis, find evidence, then fix):

| Signature                                                                                 | Usual cause                                                                                                | First diagnostic (read-only)                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gh: ... (HTTP 403)` "Upgrade to GitHub Pro or make this repository public"               | Feature needs a public repo                                                                                | `gh api repos/19CWI/my-portfolio --jq .visibility`                                                                                                                                                 |
| `HTTP 404` on `gh api`                                                                    | Wrong owner/repo/env name, or the token lacks `repo`/`admin:repo_hook` scope                               | `gh auth status`, `gh api repos/19CWI/my-portfolio --jq .full_name`                                                                                                                                |
| `HTTP 422` "Validation Failed"                                                            | JSON body shape (rulesets, environments)                                                                   | Re-read the `errors[]` array in the response; compare with the body in this plan                                                                                                                   |
| `Not authorized to perform sts:AssumeRoleWithWebIdentity`                                 | `sub`/`aud` mismatch: wrong environment, workflow file, ref, missing customization, or a name-only subject | `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub`; `aws iam get-role --role-name <role> --profile admin --query Role.AssumeRolePolicyDocument`. If still unclear, F4's claim probe. |
| `... is not authorized to perform: sts:TagSession`                                        | Chained `configure-aws-credentials` step without `role-skip-session-tagging: true`                         | Inspect the failing step's inputs                                                                                                                                                                  |
| `cdk-portfolio-cfn-exec-role ... is not authorized to perform ...`                        | Execution policy missing a handler permission                                                              | `aws cloudformation describe-type --type RESOURCE --type-name <type> --profile admin --query Schema` (handler permissions), then add with a test                                                   |
| `portfolio-portfolio-gh-*` / `-prepare-` / `-execute-` `is not authorized to perform ...` | Toolkit role policy gap                                                                                    | Same, against `toolkit.mjs`; toolkit redeploy (B-style gate) required                                                                                                                              |
| Plan job: `Change-set guard tripped: ...`                                                 | Removal/replacement/IAM/SES change (expected for some releases)                                            | Read the listed logical IDs in the step summary; compare with the task's "expected change set"                                                                                                     |
| PR shows required check "Expected — Waiting for status to be reported"                    | Ruleset context ≠ job `name:`, or workflow didn't run                                                      | `gh api repos/19CWI/my-portfolio/commits/<head-sha>/check-runs --jq '.check_runs[].name'` vs `gh api repos/19CWI/my-portfolio/rulesets/<id> --jq '.rules'`                                         |
| `Resource not accessible by integration` / `permission denied` in a workflow              | Missing job-level `permissions:` (e.g. `id-token: write`, `actions: read` for artifacts)                   | Workflow file `permissions:` blocks; the run's "Set up job › GITHUB_TOKEN Permissions" log section                                                                                                 |
| `ResourceConflictException ... update is in progress` (Lambda)                            | Infra stack update and backend CD overlapping                                                              | `aws lambda get-function-configuration --function-name <fn> --query LastUpdateStatus --profile admin`; rerun after `Successful`                                                                    |

4. **The agent proposes one fix** with its evidence. The operator approves it before anything
   changes.
5. **Never** force-push, rewrite history, delete a branch or repo, flip visibility, or relax a trust
   policy except at the gates below.

## Irreversible-action gates

Each gate needs the operator to type the gate line (for example `APPROVE G1`) in the session. The
agent never runs gated commands itself.

| Gate | Action                                                                                                                                                         | Precondition                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| G1   | Rename and archive the old repo, create the new one, push the rewritten `main`. Rebase in-flight branches onto rewritten history.                              | A3 clean; Q1–Q4 answered; no open PRs; every worktree branch either merged or listed for rebase |
| G2   | Make the new repo public                                                                                                                                       | A4 verification passed (private new repo scans clean, settings recreated)                       |
| G3   | Delete anything: stale local tracking refs (`git fetch --prune` is safe and not gated), local worktree branches, the archived repo                             | Each deletion listed by name                                                                    |
| G4   | Relax H-01 and the asset freeze: redeploy `PortfolioToolkit` with `GitHubSubjectPrefix` set (F3), and enable pipeline verification without the freeze (Part I) | F1/F2 tests pass; operator read the generated trust policies                                    |

## Agent validation (no credentials unless marked)

| Check                                  | Command                                                                                                                                                           | Expected                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Full gate                              | `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`                                                                                                                 | exit 0                                   |
| Tool and workflow tests                | `pnpm test:tools`                                                                                                                                                 | all pass (35 + tests added by the plan)  |
| Infra tests                            | `pnpm --filter @portfolio/infra test`                                                                                                                             | all pass (28 + tests added by the plan)  |
| Workflow lint                          | `actionlint` (A1 Step 1 fetches the binary into the scratchpad)                                                                                                   | no output, exit 0                        |
| Secret scan                            | `gitleaks git --log-opts="--all" --redact --no-banner -f json -r <scratch>/gitleaks.json <repo>`                                                                  | `no leaks found`                         |
| Settings read-back (`gh` auth, no AWS) | the `gh api` GETs listed in each part                                                                                                                             | as stated per step                       |
| Synth diff (no AWS)                    | `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ CDK_DEFAULT_ACCOUNT=000000000000 pnpm synth`, then list `Resources` types from `infra/cdk.out/PortfolioStack.template.json` | matches the task's "expected change set" |

---

## Part A — History review and publication (#7)

### Task A1 (agent, read-only): scan every published candidate and record locations

- [ ] **Step 1: Fetch the tools into the scratchpad** (no install into the repo).
      `gh release download -R gitleaks/gitleaks --pattern '*windows_x64.zip' --pattern '*checksums.txt' -D <scratch>/gitleaks`,
      verify the zip's SHA-256 against the checksums file, then unzip. Do the same for
      `rhysd/actionlint` (`*windows_amd64.zip`, `*checksums.txt`). If Docker Desktop is running, `docker run --rm -v <repo>:/repo zricethezav/gitleaks:<pinned tag> git /repo ...`
      is an equivalent alternative.
- [ ] **Step 2: Run gitleaks over all local refs:** `gitleaks git --log-opts="--all" --redact --no-banner -f json -r <scratch>/gitleaks.json .`
      Expected: `no leaks found`. Any finding: record file, commit and rule ID only.
- [ ] **Step 3: Rerun the personal-data greps** from the 2026-12-02 findings (emails by domain,
      12-digit numbers, `Z…` zone IDs, phone/postal patterns, `C:\Users\`). Pipe through `sed` so
      values are masked, and print `commit:path:line` only. Expected: the three addresses and the
      paths listed in History findings, nothing new.
- [ ] **Step 4: Rescan the orphaned chain** through `gh api repos/19CWI/my-portfolio/commits/<sha> --jq '.files[].patch'`
      for each of the 13 SHAs, with the same masked greps. This is evidence for Q1 only, because
      option C never publishes them.
- [ ] **Step 5: Report** a table of finding, commits, paths and proposed handling to the operator,
      with no values. The operator answers Q1–Q4.

### Task A2 (operator, read-only): confirm nothing needs rotation

- [ ] **Step 1:** `gh secret list -R 19CWI/my-portfolio` and `gh secret list -R 19CWI/my-portfolio --env prod`.
      Expected: both empty.
- [ ] **Step 2:** `aws iam list-open-id-connect-providers --profile admin --output json`. Paste the
      output. If `token.actions.githubusercontent.com` exists, also run
      `aws iam list-roles --profile admin --query "Roles[?contains(to_string(AssumeRolePolicyDocument), 'token.actions.githubusercontent.com')].RoleName"`.
      Expected: no role trusts it (the old `PortfolioGithubOidcStack` was deleted on 2026-12-01). F3
      needs the answer to set `CreateGitHubOidcProvider`.
- [ ] **Step 3:** Confirm out loud that no AWS access key was ever exported to `.env` in a commit.
      The agent's scan shows none, and `.env` was never tracked (`git log --all -- .env` is empty).
      No rotation is needed unless Step 1 or 2 shows otherwise.

### Task A3 (agent, local only): build the filtered history and prove it clean

**Files:** none in the repo. Everything lives in `<scratch>/publish/`.

- [ ] **Step 1:** `python -m pip install --user git-filter-repo`, then `git filter-repo --version`.
- [ ] **Step 2:** `git clone --no-local --single-branch --branch main https://github.com/19CWI/my-portfolio.git <scratch>/publish/repo`.
      The operator writes `<scratch>/publish/replacements.txt` with three lines of the form
      `<real address>==><placeholder from Q2>`. The agent never reads or prints this file's values.
- [ ] **Step 3:** In the clone run
      `git filter-repo --replace-text ../replacements.txt --invert-paths --path .pnpm-store/`.
- [ ] **Step 4: Verify.** Rerun A1 Steps 2–3 on the clone. Expected: zero gitleaks findings, zero
      `@gmail.com` and zero `@iwamototech.ca` hits on `git grep $(git rev-list --all)`, and no
      `.pnpm-store` path in `git log --all --name-only`.
- [ ] **Step 5: Record the commit map.** From `.git/filter-repo/commit-map`, confirm that `acac00a`
      through `329b1c9` (the 14 commits before `<pre-purge commit>`) map to themselves. Write the old→new
      table, abbreviated to 7 hex, for every SHA cited in `docs/` (the 27 references found by
      `grep -rnoE '\`[0-9a-f]{7,40}\`' docs`) to `<scratch>/publish/sha-map.md`.
- [ ] **Step 6:** In the clone, add a commit that points `README.md › Security reviews` to a new
      `docs/security-audits/COMMIT_IDS.md` table built from Step 5. It says "Reports are kept as
      written; commits after `329b1c9` were renumbered when the history was published", followed by
      the old → new table. Run `npx prettier --check README.md`, then commit
      `docs: map pre-publication commit IDs cited by the reports`.
- [ ] **Step 7:** Delete `replacements.txt` (`rm`), and confirm it's gone.

### Task A4 (operator, **GATE G1**): cut over to the new repository

Precondition: no open PRs (`gh pr list -R 19CWI/my-portfolio` is empty). Every in-flight worktree
branch is listed with its old base SHA (`git -C <checkout> for-each-ref --format='%(refname:short) %(objectname:short)' refs/heads`).

- [ ] **Step 1: Record variables to recreate:** `gh variable list -R 19CWI/my-portfolio`. Keep the
      values locally; don't paste them.
- [ ] **Step 2: Archive the old repo:**
      `gh repo rename my-portfolio-private-archive -R 19CWI/my-portfolio --yes`, then
      `gh repo archive 19CWI/my-portfolio-private-archive --yes`.
- [ ] **Step 3: Create the new repo, private for now:**
      `gh repo create 19CWI/my-portfolio --private --description "Portfolio SPA, NestJS Lambda services and AWS CDK infrastructure"`.
- [ ] **Step 4: Push** from the filtered clone:
      `git -C <scratch>/publish/repo remote add origin https://github.com/19CWI/my-portfolio.git`, then
      `git -C <scratch>/publish/repo push origin main`.
- [ ] **Step 5: Recreate the variables** with `gh variable set PORTFOLIO_AWS_ACCOUNT -R 19CWI/my-portfolio`
      (it prompts for the value), then `HOSTED_ZONE_ID` and `VITE_SITE_URL`. Don't recreate the
      stale `prod` variables.
- [ ] **Step 6: Repoint the main checkout** (it must be clean):
      `git remote rename origin private`,
      `git remote set-url private https://github.com/19CWI/my-portfolio-private-archive.git`,
      `git remote add origin https://github.com/19CWI/my-portfolio.git`, `git fetch origin`, then
      `git switch --detach`, `git branch -f main origin/main`, `git switch main`,
      `git branch -u origin/main`.
- [ ] **Step 7: Rebase each in-flight branch** onto the new history:
      `git rebase --onto origin/main <old-main-sha> <branch>`. Use the old `main` SHA the branch was
      cut from (`<pre-purge commit>` for every worktree branch today, including `worktree-operational-alarms`).
      Paste any conflict.

**Agent validation after G1:** `git ls-remote origin` shows only `HEAD` and `refs/heads/main`.
`gh api repos/19CWI/my-portfolio --jq '{private,created_at,id}'` shows `private: true`. Rerun
gitleaks on a fresh clone of the new repo: `no leaks found`. `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub`
returns the new `sub_claim_prefix`. Record it in this plan.

**Known failure modes:** `gh repo create` returns "name already exists" if Step 2 didn't finish
(check `gh repo view 19CWI/my-portfolio-private-archive`). A push rejected by an organization policy
doesn't apply here, because the owner is a user account.

### Task A5 (agent): repoint repo-name references

**Files:** `scripts/prepare-release.mjs:50`, `.env.example:57`, `README.md` (only if Q4 chose a
different name). With the recommended answers, nothing changes. Check with
`grep -rn 'my-portfolio' --exclude-dir=node_modules .` and expect the same two hits.

### Task A6 (operator, **GATE G2**): make it public

- [ ] **Step 1:** `gh repo edit 19CWI/my-portfolio --visibility public --accept-visibility-change-consequences`.
- [ ] **Step 2:** `gh api repos/19CWI/my-portfolio --jq .visibility`. Expected: `public`.

---

## Part B — Protect the public repo (#8)

### Task B1 (operator): secret scanning, push protection, Dependabot alerts, SHA pinning

- [ ] **Step 1:** Run:

```sh
gh api -X PATCH repos/19CWI/my-portfolio --input - <<'JSON'
{ "security_and_analysis": { "secret_scanning": { "status": "enabled" },
  "secret_scanning_push_protection": { "status": "enabled" } } }
JSON
gh api -X PUT repos/19CWI/my-portfolio/vulnerability-alerts
gh api -X PUT repos/19CWI/my-portfolio/actions/permissions --input - <<'JSON'
{ "enabled": true, "allowed_actions": "all", "sha_pinning_required": true }
JSON
gh api -X PUT repos/19CWI/my-portfolio/actions/permissions/workflow --input - <<'JSON'
{ "default_workflow_permissions": "read", "can_approve_pull_request_reviews": false }
JSON
```

- [ ] **Step 2 (agent reads back):** `gh api repos/19CWI/my-portfolio --jq .security_and_analysis`
      should show both statuses `enabled`. `gh api repos/19CWI/my-portfolio/actions/permissions`
      should show `"sha_pinning_required":true`.
- [ ] **Step 3 (operator, UI):** Settings › Actions › General › "Approval for running fork pull
      request workflows from contributors" › **Require approval for all external contributors**.

### Task B2 (operator): `main` ruleset

- [ ] **Step 1:** Run:

```sh
gh api -X POST repos/19CWI/my-portfolio/rulesets --input - <<'JSON'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 0, "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false, "require_last_push_approval": false,
        "required_review_thread_resolution": false, "allowed_merge_methods": ["merge", "squash"] } },
    { "type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": false, "do_not_enforce_on_create": false,
        "required_status_checks": [{ "context": "verify", "integration_id": 15368 }] } }
  ]
}
JSON
```

- [ ] **Step 2 (agent):** `gh api repos/19CWI/my-portfolio/rulesets --jq '.[] | {id,name,enforcement}'`.
      Record the `id` here, because C3 updates it. Then
      `gh api repos/19CWI/my-portfolio/rules/branches/main --jq '.[].type'` should list `deletion`,
      `non_fast_forward`, `pull_request` and `required_status_checks`.
- [ ] **Step 3 (operator):** Prove it: `git push origin HEAD:main` from a scratch commit must be
      rejected with `GH013`. Delete the scratch commit locally afterwards (`git reset --soft HEAD~1`
      on a throwaway branch only).

### Task B3 (agent): GitHub links in content

**Files:**

- Modify: `frontend/src/content/site.ts` (replace the `TODO(content)` line with
  `{ label: 'GitHub', href: 'https://github.com/19CWI' }` before LinkedIn)
- Modify: `frontend/src/content/projects.ts` (portfolio `links: [{ label: 'Source', href: 'https://github.com/19CWI/my-portfolio' }]`;
  the highlight becomes `'Infrastructure defined in AWS CDK; released through a reviewed change-set workflow.'`
  until Part J restores the CI/CD wording)
- Test: create `frontend/src/components/layout/Footer.test.tsx` (no layout test exists).
  `frontend/src/components/seo/PageMeta.test.tsx` already derives `sameAs` from `site.socials` and
  needs no change.

- [ ] **Step 1:** Write the failing test. Render `<Footer />`, then
      `expect(screen.getByRole('link', { name: /github/i })).toHaveAttribute('href', 'https://github.com/19CWI')`.
- [ ] **Step 2:** `pnpm --filter @portfolio/frontend test` should fail on that test only.
- [ ] **Step 3:** Make the content edits.
- [ ] **Step 4:** `pnpm --filter @portfolio/frontend test` should pass, and
      `grep -rn 'TODO(content)' frontend/src` should print nothing.
- [ ] **Step 5:** Run the full gate, then commit
      `feat(content): link the GitHub profile and the portfolio source`. Open a PR and confirm the
      required `verify` check gates it.

### Task B4 (operator): environments and OIDC subject template

- [ ] **Step 1:** Run:

```sh
gh api -X PUT repos/19CWI/my-portfolio/actions/oidc/customization/sub --input - <<'JSON'
{ "use_default": false, "include_claim_keys": ["repo", "context", "job_workflow_ref"] }
JSON
for env in prod prod-plan; do
  reviewers='[]'; [ "$env" = prod ] && reviewers='[{"type":"User","id":70977642}]'
  gh api -X PUT "repos/19CWI/my-portfolio/environments/$env" --input - <<JSON
{ "prevent_self_review": false, "reviewers": $reviewers, "can_admins_bypass": false,
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
  gh api -X POST "repos/19CWI/my-portfolio/environments/$env/deployment-branch-policies" -f name=main -f type=branch
done
```

- [ ] **Step 2 (agent reads back):** `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub`
      should show `use_default: false` and the three keys. `gh api repos/19CWI/my-portfolio/environments/prod --jq '.protection_rules[].type'`
      should list `required_reviewers` and `branch_policy`. `.../environments/prod/deployment-branch-policies --jq '.branch_policies[].name'`
      should print `main`. If `can_admins_bypass` returns a 422, drop it from the body and untick
      "Allow administrators to bypass" in Settings › Environments › prod.

---

## Part C — Path-filtered CI with one required result (#9 CI)

### Task C1: component detection and result summary

**Files:**

- Create: `scripts/ci-changes.mjs`
- Test: `scripts/ci-changes.test.mjs` (`pnpm test:tools` picks it up through `scripts/*.test.mjs`)

**Interfaces:**

- Produces `componentsFor(paths: string[] | null): { frontend: boolean, backend: boolean, infra: boolean }`.
- Produces `summarize(needs: Record<string, { result: string }>): { ok: boolean, failed: string[] }`.
- CLI `node scripts/ci-changes.mjs changes <base-sha> <head-sha>` appends `frontend=…`,
  `backend=…` and `infra=…` to `$GITHUB_OUTPUT`. If `git diff` fails, every component is `true`.
- CLI `node scripts/ci-changes.mjs summary` reads `NEEDS` (JSON of `toJSON(needs)`) and exits 1
  when `ok` is false, printing `failed`.

- [ ] **Step 1: Write the failing tests:**
  - `frontend/src/x.tsx` gives `{frontend:true, backend:false, infra:false}`, and so does
    `frontend/package.json`.
  - `backend/apps/contact/src/a.ts` gives backend only.
  - `packages/shared/src/index.ts` gives frontend and backend, not infra.
  - `infra/lib/portfolio-stack.ts` gives infra only. `infra/bootstrap/toolkit.mjs` gives none (the
    always-on `repo` job covers it).
  - Each of `pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml`, `turbo.json`,
    `tsconfig.base.json`, `.nvmrc`, `.github/workflows/ci.yml` and `scripts/ci-changes.mjs` gives
    all three.
  - `README.md` and `docs/x.md` give none. `null` gives all.
  - `summarize`: all `success`/`skipped` gives `ok`. Any `failure` or `cancelled` gives not ok with
    that job named. `changes` or `repo` `skipped` gives not ok.
- [ ] **Step 2:** `node --test scripts/ci-changes.test.mjs` should fail (module missing).
- [ ] **Step 3:** Implement both functions as prefix tables. The CLI runs
      `git diff --name-only <base>...<head>` through `execFileSync`.
- [ ] **Step 4:** `pnpm test:tools` should pass.
- [ ] **Step 5:** Commit `feat(ci): detect changed components and summarize job results`.

### Task C2: CI workflow

**Files:**

- Modify: `.github/workflows/ci.yml`
- Modify: `scripts/deploy-workflow.test.mjs` (keep its three tests. Replace "CI ... run: pnpm check"
  with the assertions below, and make the SHA-pin assertion iterate over
  `readdirSync('.github/workflows')`.)

**Interfaces:** Job IDs are `changes`, `repo`, `frontend`, `backend` and `infra` (Part D adds
`lighthouse`). The summary job has ID `summary` and `name: CI result`.

- [ ] **Step 1: Write the failing tests** in `deploy-workflow.test.mjs`:
  - `it('CI reports one always-run result that needs every other job')`. `summary` has
    `name: CI result` and `if: always()`. Its `needs` set equals every other job ID (parse
    `^  ([\w-]+):$` under `jobs:`). It runs `node scripts/ci-changes.mjs summary`.
  - `it('component jobs run only when their component changed')`. `frontend`/`backend`/`infra` each
    have `if: needs.changes.outputs.<id> == 'true'`. `repo` has no `if:`, and the workflow has no
    `paths:` or `paths-ignore:`.
  - `it('CI stays read-only')`. Workflow `permissions: contents: read`, no `id-token`, no
    `secrets.`, trigger `pull_request` on `[main]` only, and every `actions/checkout` has
    `persist-credentials: false`. The `changes` checkout has `fetch-depth: 0`.
  - `it('every workflow pins every action to a full commit SHA')` covers every file in
    `.github/workflows`.
- [ ] **Step 2:** `pnpm test:tools` should fail on the new CI tests.
- [ ] **Step 3: Write `ci.yml`.**
  - `changes`: runs `node scripts/ci-changes.mjs changes ${{ github.event.pull_request.base.sha }} ${{ github.event.pull_request.head.sha }}`.
  - `repo`: `pnpm lint && pnpm format:check && pnpm test:tools`.
  - `frontend`: `pnpm turbo run typecheck test build --filter=@portfolio/frontend...`.
  - `backend`: `pnpm turbo run typecheck test build --filter=@portfolio/backend...`.
  - `infra`: `pnpm turbo run typecheck test synth --filter=@portfolio/infra` with the existing
    fixture env (`CDK_DEFAULT_ACCOUNT: '000000000000'`, `HOSTED_ZONE_ID: Z0123456789ABCDEFGHIJ`).
  - `summary`: `NEEDS: ${{ toJSON(needs) }}`.
  - Reuse the existing setup steps and SHAs (checkout `3d3c42e…`, pnpm `73e4699…`, setup-node
    `949feb2…`).
- [ ] **Step 4:** `pnpm test:tools` should pass, and `actionlint` should be silent.
- [ ] **Step 5:** Run the full gate, then commit
      `ci: run checks per changed component behind one required result`.

### Task C3 (operator): switch the required check, then merge

- [ ] **Step 1:** Open the Part C PR and wait until `gh pr checks <n>` lists `CI result  pass`.
      `verify` won't appear, so the PR is blocked; that's expected.
- [ ] **Step 2:** Run `gh api -X PUT repos/19CWI/my-portfolio/rulesets/<id from B2> --input -` with
      the B2 body, changing `"context": "verify"` to `"context": "CI result"`.
- [ ] **Step 3 (agent):** `gh api repos/19CWI/my-portfolio/rulesets/<id> --jq '.rules[] | select(.type=="required_status_checks") .parameters.required_status_checks'`
      should show `[{"context":"CI result","integration_id":15368}]`. The PR becomes mergeable.
      The operator merges it.
- [ ] **Step 4 (agent):** Open a docs-only PR (for example, a ROADMAP status edit). Expected:
      `changes`, `repo` and `CI result` succeed, and `frontend`/`backend`/`infra` are skipped.

**Known failure mode:** Any other PR open during Step 2 shows "Expected — Waiting" for `CI result`
until it's rebased onto the new `ci.yml`.

---

## Part D — Lighthouse budget (#21)

### Task D1: Lighthouse CI job

**Files:**

- Modify: `package.json` (root devDependency `@lhci/cli`, exact version from `pnpm add -Dw @lhci/cli`;
  script `"lighthouse": "lhci autorun --config=lighthouserc.json"`)
- Create: `lighthouserc.json`
- Modify: `.gitignore` and `.prettierignore` (`.lighthouseci/`)
- Modify: `.github/workflows/ci.yml` (job `lighthouse`, `if: needs.changes.outputs.frontend == 'true'`;
  build the frontend, run `pnpm lighthouse`, upload `.lighthouseci/` with `retention-days: 1`)
- Test: `scripts/deploy-workflow.test.mjs` and `scripts/lighthouse-config.test.mjs`

- [ ] **Step 1: Measure** (agent, no credentials).
      `pnpm turbo run build --filter=@portfolio/frontend...`, then
      `npx lhci collect --staticDistDir=frontend/dist --url=http://localhost/about/ --url=http://localhost/experience/ --url=http://localhost/projects/ --url=http://localhost/contact/ -n 3`,
      then `npx lhci assert --preset=lighthouse:no-pwa` (report only). Record per-route category
      scores and `resource-summary` `script`, `stylesheet`, `font`, `document` and `total` bytes in
      the PR description. The operator confirms Q12 from these numbers. If pnpm blocks an install
      script, add it to `allowBuilds` as `false` and record the reason, as in `pnpm-workspace.yaml`.
- [ ] **Step 2: Write the failing tests.**
  - `lighthouse-config.test.mjs` › `it('audits every content route from the static build')`:
    `ci.collect.staticDistDir === 'frontend/dist'` and the URL paths are exactly `/about/`,
    `/experience/`, `/projects/` and `/contact/` (the `path`s in `frontend/src/content/pages.ts`,
    read with a regex). `it('enforces the agreed budgets')`: `categories:accessibility` is
    `['error', {minScore: 1}]` and every `resource-summary:*:size` assertion is `error` with a
    numeric `maxNumericValue`. `ci.upload.target === 'filesystem'`.
  - `deploy-workflow.test.mjs`: `lighthouse` is conditional on `frontend` and is in `summary.needs`.
- [ ] **Step 3:** Write `lighthouserc.json` with Step 1's budgets and `ci.collect.numberOfRuns: 3`.
      Then wire the CI job.
- [ ] **Step 4:** `pnpm test:tools` passes, `pnpm lighthouse` exits 0 locally, and `actionlint` is
      silent.
- [ ] **Step 5:** Run the full gate and commit `ci: enforce a Lighthouse budget on frontend changes`.
      The PR touches `ci.yml`, so every job runs, and `CI result` must pass with `lighthouse`
      included.

---

## Part E — Dependabot (#15)

### Task E1: configuration that fits the required check

**Files:**

- Create: `.github/dependabot.yml`
- Create: `scripts/dependency-pins.test.mjs`

- [ ] **Step 1: Write the failing tests:**
  - `it('the reviewed CDK CLI version matches infra and the README')`: `CDK_CLI_VERSION` from
    `scripts/prepare-release.mjs` equals `infra/package.json` `devDependencies['aws-cdk']`. Every
    `aws-cdk@<v>` and `aws-cdk-<v>.tgz` in `README.md` uses the same version. This turns an
    unreviewed Dependabot bump of `aws-cdk` into a red `CI result`.
  - `it('Dependabot watches npm and actions weekly with a cooldown')`: `dependabot.yml` has
    `package-ecosystem: "npm"` and `"github-actions"`, both `directory: "/"`, `interval: "weekly"`,
    and a `cooldown` with `default-days` at least the pnpm minimum release age (in days, rounded
    up). It groups minor and patch updates as `npm-minor-patch` and all actions as
    `github-actions`. It ignores semver-major updates of the aliased `typescript` and
    `@typescript/native` (`update-types: ["version-update:semver-major"]`), because the TS 6/7 alias
    pair changes only by hand (README › Notes & decisions).
- [ ] **Step 2:** Run `pnpm config get minimumReleaseAge` and `pnpm config get minimum-release-age`.
      If both are `undefined`, use pnpm 11's documented default (check through Context7, `/pnpm/pnpm`).
      Then run `pnpm test:tools` and confirm it fails.
- [ ] **Step 3:** Write `dependabot.yml`. Nothing more is needed for CI: Dependabot PRs touch
      `pnpm-lock.yaml`/`package.json` (all components run) or workflow files (the `repo` job). CI
      needs no secrets, so Dependabot's read-only token is enough.
- [ ] **Step 4:** `pnpm test:tools` should pass.
- [ ] **Step 5:** Run the full gate and commit `chore: keep npm and action pins current with Dependabot`.
      After merging, the agent runs `gh api repos/19CWI/my-portfolio/dependabot/alerts --jq length`
      (should respond, not 404) and checks the first Dependabot PRs for a passing `CI result`.

**Known failure modes:** A Dependabot PR fails `pnpm install --frozen-lockfile` because of the
release-age gate. Raise `cooldown.default-days`; never relax the pnpm setting. A Docker-based action
(`docker://`) isn't updated by Dependabot; don't add one.

---

## Part F — Deployment trust (#9 Trust, **GATE G4**)

### Task F0 (operator, read-only): handler permissions for the new Lambda resources

- [ ] Run the operational-alarms plan's Task 0 Step 1 loop for `AWS::Lambda::Version`,
      `AWS::Lambda::Alias`, `AWS::Lambda::Url` and `AWS::Lambda::Permission` (admin, us-east-1),
      and paste the output. H1 uses it.

### Task F1: GitHub deploy roles in `PortfolioToolkit`

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs`
- Modify: `infra/bootstrap/README.md` (parameter table and a "GitHub deployment roles" section)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- New parameters:
  - `GitHubSubjectPrefix`, pattern `repo:[A-Za-z0-9-]+@[0-9]+/[A-Za-z0-9._-]+@[0-9]+|disabled`,
    default `disabled`.
  - `GitHubRepository`, pattern `[A-Za-z0-9-]+/[A-Za-z0-9._-]+|disabled`, default `disabled`.
  - `CreateGitHubOidcProvider`, `true`/`false`, default `false`.
- Conditions: `GitHubDeploy` (prefix ≠ `disabled`) and `CreateGitHubOidc`.
- The provider ARN is always `arn:${AWS::Partition}:iam::${AWS::AccountId}:oidc-provider/token.actions.githubusercontent.com`.
- New resources (all `Condition: GitHubDeploy`):
  - `GitHubOidcProvider` (`CreateGitHubOidc`; `ClientIdList: ['sts.amazonaws.com']`).
  - `GitHubFrontendRole`, `GitHubBackendRole`, `GitHubInfraPlanRole` and `GitHubInfraExecuteRole`,
    named as in Global Constraints. The trust is `sts:AssumeRoleWithWebIdentity`,
    `StringEquals { aud: sts.amazonaws.com, sub: <prefix>:environment:<env>:job_workflow_ref:<repo>/.github/workflows/<file>@refs/heads/main }`.
  - Their envs and files are `prod`/`cd-frontend.yml`, `prod`/`cd-backend.yml`,
    `prod-plan`/`cd-infra.yml` and `prod`/`cd-infra.yml`.
- Policies:
  - Frontend: `s3:ListBucket` on `site()`. `s3:PutObject` on `site('/*')`. `s3:DeleteObject` on
    `site('/static/*')`. An explicit **Deny** of `s3:PutObject*`/`s3:DeleteObject*` on
    `site('/assets/*')`. `cloudfront:CreateInvalidation`/`GetInvalidation` on `distribution`.
    `cloudfront:GetFunction` and `cloudfront:DescribeFunction` on
    `arn:…:cloudfront::${AWS::AccountId}:function/${AppStackName}-spa-rewrite`.
    `cloudformation:DescribeStacks` on `stackArn`.
  - Backend: `lambda:GetFunction`, `GetFunctionConfiguration`, `UpdateFunctionCode`,
    `PublishVersion`, `GetAlias`, `UpdateAlias`, `InvokeFunction` and `ListVersionsByFunction` on
    `function:${AppStackName}-ContactFunction*` and `function:${AppStackName}-ContactFunction*:*`.
    `cloudformation:DescribeStacks` on `stackArn`.
  - Infra plan: `sts:AssumeRole` on `roleArn(prepareRole)`. Infra execute: `sts:AssumeRole` on
    `roleArn(executeRole)`.
  - `PrepareRole` trust principal `AWS` becomes `[PrepareOperatorArn, Fn::If GitHubDeploy GetAtt GitHubInfraPlanRole.Arn / AWS::NoValue]`,
    and the same for `ExecuteRole` with `GitHubInfraExecuteRole`. `ExecuteRole` also gains
    `assetRead` (read-only, so Part I can verify assets in the execute session).

- [ ] **Step 1: Write failing tests**, one `test()` each:
  - `each GitHub role trusts exactly its environment and workflow`. A table of role, env and file:
    assert `Action === 'sts:AssumeRoleWithWebIdentity'`, the `Federated` provider ARN,
    `Condition` keys exactly `['StringEquals']`, `aud`, and the `sub` `Fn::Sub` string.
  - `no GitHub role trust uses StringLike, ForAnyValue or ForAllValues`.
  - `the frontend role cannot write or delete media` (Deny statement on `/assets/*`, no `s3:*`).
  - `the backend role reaches only the contact function and its versions`.
  - `the infra roles can only assume the matching toolkit role` (plan → prepare, execute → execute;
    no other actions).
  - `toolkit roles keep their operator and add the pipeline principal only when enabled`.
  - `GitHub resources exist only under the GitHubDeploy condition`.
  - Extend the existing separation test: `ExecuteRole` gains `s3:GetObject` but still has no
    `s3:PutObject`, `iam:PassRole` or `cloudformation:CreateChangeSet`.
- [ ] **Step 2:** `pnpm test:tools` should fail on the new tests only.
- [ ] **Step 3:** Implement with the existing helpers (`allow`, `role`, `sub`, `arn`). Add a
      `federatedTrust(env, file)` helper beside `trust`.
- [ ] **Step 4:** `pnpm test:tools` should pass. `node infra/bootstrap/toolkit.mjs <scratch>/toolkit.json`
      renders. `node -e` over the file: every `Condition: 'GitHubDeploy'` resource is one of the
      five names.
- [ ] **Step 5:** Run the full gate and commit `feat(toolkit): add GitHub OIDC deploy roles scoped per pipeline (H-01 relaxation)`.

### Task F2: record the H-01 decision

**Files:** `docs/security-audits/README.md` doesn't exist and audits are kept as written, so
change `README.md › Security reviews` and `infra/bootstrap/README.md › Previous deployment path`.

- [ ] Add one paragraph. H-01 removed GitHub federation while the repo was private and had no
      environment protection. After publication, federation returns with these compensating
      controls: per-pipeline roles, an exact environment and workflow subject, `prod` reviewers, the
      build kept in a separate no-OIDC job, and the change-set guard. Name the four roles. Commit
      `docs: record the deliberate H-01 relaxation for pipeline deploys`.

### Task F3 (operator, **GATE G4**): redeploy the toolkit with pipeline roles

- [ ] **Step 1:** `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub --jq .sub_claim_prefix`.
      Paste the value; the agent writes it into this plan.
- [ ] **Step 2:** Render `node infra/bootstrap/toolkit.mjs /tmp/toolkit.json`, then run
      `aws cloudformation deploy --stack-name PortfolioToolkit --template-file /tmp/toolkit.json --capabilities CAPABILITY_NAMED_IAM --region us-east-1 --profile admin --parameter-overrides GitHubSubjectPrefix=<prefix> GitHubRepository=19CWI/my-portfolio CreateGitHubOidcProvider=<true if A2 Step 2 found no provider, else false>`.
- [ ] **Step 3:** `aws iam get-role --role-name portfolio-portfolio-gh-frontend --profile admin --query Role.AssumeRolePolicyDocument`
      (and the other three). Paste the output. The agent compares each `sub` with Global
      Constraints character by character.

**Known failure modes:** `EntityAlreadyExists` for the OIDC provider means Step 2 should use
`CreateGitHubOidcProvider=false`. `Template format error` on `Fn::If` inside `Principal.AWS` means
moving the conditional into a second trust statement (add a test for it).

### Task F4 (operator + agent): prove the trust boundary before any CD exists

- [ ] **Step 1 (agent):** Add a temporary `workflow_dispatch` workflow `.github/workflows/oidc-probe.yml`.
      Its single job uses `environment: prod`, `permissions: { id-token: write, contents: read }`,
      and a pinned `configure-aws-credentials` with `role-to-assume: arn:aws:iam::${{ vars.PORTFOLIO_AWS_ACCOUNT }}:role/portfolio-portfolio-gh-frontend`
      and `aws-region: us-east-1`, followed by `aws sts get-caller-identity --query Arn`. Open a PR.
      The every-workflow SHA-pin test from C2 covers it, and it follows the Global Constraints
      `id-token` rule.
- [ ] **Step 2 (operator):** `gh workflow run oidc-probe.yml --ref <pr-branch>`. Expected: the job
      is blocked, because `prod` admits only `main`.
- [ ] **Step 3 (operator):** After merging, `gh workflow run oidc-probe.yml --ref main`, approve the
      `prod` review, and confirm `assumed-role/portfolio-portfolio-gh-frontend/…` is denied with
      `Not authorized to perform sts:AssumeRoleWithWebIdentity`. The role trusts `cd-frontend.yml`,
      not `oidc-probe.yml`, so this proves `job_workflow_ref` pinning.
- [ ] **Step 4 (agent):** Delete `oidc-probe.yml` in a follow-up PR. If Step 3 unexpectedly
      succeeds, **stop**: the trust is too broad. Follow the error protocol, and look at the role's
      trust document first.

---

## Part G — Frontend CD (#9 Frontend)

Precondition: Q14 (#11) is done, or the operator accepts the `DistributionId=*` scope for now.

### Task G1: the stack stops uploading site files

**Files:**

- Modify: `infra/lib/constructs/static-site.ts` (remove both `BucketDeployment`s and the
  `aws-s3-deployment` import; keep `siteDistPath` for `findPrerenderedRoutes`. Update the class
  comment: the frontend pipeline uploads site files.)
- Modify: `infra/test/portfolio-stack.test.ts` (new `it('leaves site uploads to the frontend pipeline')`;
  update the comments at lines 73 and 156 that mention `BucketDeployment`)

- [ ] **Step 1: Failing test:** `resourceCountIs('Custom::CDKBucketDeployment', 0)` and
      `resourceCountIs('AWS::Lambda::LayerVersion', 0)`. Exactly one `AWS::Lambda::Function` (the
      contact function).
- [ ] **Step 2:** `pnpm --filter @portfolio/infra test` should fail on it.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Infra tests should pass. Synth, then list the resource types removed against
      `main`'s synth. Expected removals: 2 × `Custom::CDKBucketDeployment`, 2 ×
      `AWS::Lambda::LayerVersion`, the `CustomCDKBucketDeployment…` `AWS::Lambda::Function`, and its
      `AWS::IAM::Role` and `AWS::IAM::Policy`. Paste the list into the PR.
- [ ] **Step 5:** Run the full gate and commit `feat(infra): leave site uploads to the frontend pipeline`.

**Rollout (operator):** Use the existing manual release (README › Releasing). `BucketDeployment`
keeps objects on delete (`retainOnDelete` defaults to true), so the live site is unaffected. Expect
the removals from Step 4, plus `Modify` on nothing else. Any `Replacement: True` means stop. Keep
`InvokeDeploymentProvider`/`DeploymentLayers` in the execution policy until this release is
executed. Task G4 removes them.

### Task G2: deploy script with route guard

**Files:**

- Create: `scripts/frontend-deploy.mjs`
- Test: `scripts/frontend-deploy.test.mjs` (inject `aws` like `scripts/assets-sync.test.mjs`)

**Interfaces:**

- `prerenderedRoutes(distDir: string): string[]` has the same semantics as `findPrerenderedRoutes`
  in `static-site.ts`.
- `deployedRoutes(functionCode: string): string[]` parses `var ROUTES = {...};`.
- `deploySite({ distDir, stack, aws }): { bucket, distributionId, invalidationId }`.
- CLI: `node scripts/frontend-deploy.mjs <dist-dir> [stack=PortfolioStack]`.

- [ ] **Step 1: Write failing tests:**
  - `it('matches the CDK route discovery')`: a fixture dist with `about/index.html`,
    `static/x/index.html` and `a/b/index.html` gives `['/a/b', '/about']`.
  - `it('refuses to deploy a route the live viewer function does not know')`: the stubbed
    `get-function` returns code without `/new`, so the call throws `/infra deploy/` and makes no
    `s3` calls.
  - `it('uploads bundles, then the shell, invalidates, then prunes old bundles')`: the call order is
    `cloudformation describe-stacks`, `cloudfront get-function --stage LIVE`, `s3 sync <dist>/static s3://b/static/`
    with `--cache-control public, max-age=31536000, immutable` and **no** `--delete`, `s3 sync <dist> s3://b/`
    with `--exclude static/*`, `--exclude assets/*`, `--cache-control public, max-age=0, must-revalidate`
    and no `--delete`, `cloudfront create-invalidation --paths /*`, `cloudfront wait invalidation-completed`,
    and finally `s3 sync <dist>/static s3://b/static/ --delete`.
  - `it('never deletes at the bucket root or under assets/')`: no call has `--delete` with a
    destination other than `s3://b/static/`, and every root sync excludes `assets/*`.
- [ ] **Step 2:** `pnpm test:tools` should fail.
- [ ] **Step 3:** Implement with node built-ins only, because the OIDC job doesn't run `pnpm install`.
- [ ] **Step 4:** `pnpm test:tools` should pass.
- [ ] **Step 5:** Commit `feat(release): deploy the site with a route guard`.

### Task G3: `cd-frontend.yml`

**Files:**

- Create: `.github/workflows/cd-frontend.yml`
- Test: `scripts/deploy-workflow.test.mjs` (new `test('CD workflows build without AWS and deploy from main through prod')`,
  table-driven over `cd-frontend`, then `cd-backend` and `cd-infra` as they appear)

- [ ] **Step 1: Failing test** for each CD file:
  - Triggers are exactly `push` (branches `[main]`, `paths:` listed per file) and
    `workflow_dispatch`. No `pull_request*`.
  - Top-level `permissions: contents: read`.
  - The job that has `id-token: write` also has `environment: prod` (or `prod-plan` for
    `cd-infra`'s plan job) and contains no `pnpm install`.
  - The build job has no `id-token` and no `environment:`.
  - `configure-aws-credentials` uses `role-to-assume` ending `role/portfolio-portfolio-gh-<component>`.
  - `concurrency.group` is `cd-<component>` with `cancel-in-progress: false`.
  - Artifacts use `retention-days: 1`, and the deploy job checks `sha256sum -c` before using the
    artifact.
- [ ] **Step 2:** `pnpm test:tools` should fail.
- [ ] **Step 3: Write the workflow.**
  - Paths: `frontend/**`, `packages/shared/**`, `pnpm-lock.yaml`.
  - `build`: install, then `pnpm turbo run build --filter=@portfolio/frontend...` with
    `VITE_SITE_URL: ${{ vars.VITE_SITE_URL }}`. Then `tar` `frontend/dist`, write `SHA256SUMS`, and
    upload both.
  - `deploy`: checkout (`persist-credentials: false`), download, verify the checksum, configure AWS
    (`aws-region: us-east-1`), then `node scripts/frontend-deploy.mjs frontend/dist`.
  - Resolve the `aws-actions/configure-aws-credentials` and `actions/download-artifact` SHAs with
    `gh api repos/<action>/git/ref/tags/<tag>`. Dereference annotated tags through
    `gh api repos/<action>/git/tags/<sha>`. Check the inputs against the action README at that tag
    (Context7 `/aws-actions/configure-aws-credentials`).
- [ ] **Step 4:** `pnpm test:tools` should pass and `actionlint` should be silent.
- [ ] **Step 5:** Run the full gate and commit `feat(cd): deploy the frontend from main through prod`.

**Verification (operator):** After merging, `gh workflow run cd-frontend.yml --ref main`, approve
`prod`, then `gh run watch <id> --exit-status`. `curl -sI https://iwamototech.ca/about/` should show
`cache-control: public, max-age=0, must-revalidate`, and a hashed `/static/` file should show
`immutable`. `AWS_PROFILE=admin pnpm assets:sync --dry-run` should show no changes, proving media
was untouched.

### Task G4: drop the BucketDeployment permissions

After the G1 release has executed:

- [ ] Remove the `InvokeDeploymentProvider` Sid, and the `SiteDeploy*AwsCliLayer*` resources from
      `DeploymentLayers`, in `portfolio-execution-policy.json`. Drop the whole Sid if only
      `${AppStackName}-*` layers remain unused. Replace the test
      `the execution role can publish the BucketDeployment CLI layers it creates` with
      `the execution role has no BucketDeployment permissions`.
- [ ] Update the first-deployment sentence in `infra/bootstrap/README.md`. Run the full gate and
      commit `fix(toolkit): remove BucketDeployment permissions`. Toolkit redeploy follows the
      F3 Step 2 command, keeping the parameters.

---

## Part H — Backend CD (#9 Backend)

### Task H1: `live` alias as the CloudFront origin

**Files:**

- Modify: `infra/lib/constructs/contact-service.ts`. Add `readonly live: Alias` with `aliasName: 'live'`
  and `version: new Version(this, 'InitialVersion', { lambda: this.fn })`. The fixed logical ID
  matters: CloudFormation never republishes that version, so later stack updates never move `live`.
  Backend CD owns it. Say so in a comment.
- Modify: `infra/lib/portfolio-stack.ts` (`FunctionUrlOrigin.withOriginAccessControl(contact.live.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM }))`;
  new output `ContactFunctionName`)
- Modify: `infra/bootstrap/portfolio-execution-policy.json` (the F0 actions for Version, Alias, Url
  and Permission that `ContactAndDeploymentFunctions` lacks, for example `lambda:PublishVersion`,
  `CreateAlias`, `UpdateAlias`, `DeleteAlias`, `GetAlias` and `ListVersionsByFunction`; same
  resource pattern)
- Test: `infra/test/portfolio-stack.test.ts` and `infra/bootstrap/policy.test.mjs`

- [ ] **Step 1: Failing tests:**
  - `it('serves the contact API through the live alias URL')`: one `AWS::Lambda::Alias` named
    `live` whose `FunctionVersion` is `GetAtt` of the one `AWS::Lambda::Version`. One
    `AWS::Lambda::Url` with `Qualifier: 'live'`. The CloudFront `lambda:InvokeFunctionUrl` and
    `lambda:InvokeFunction` permissions target the alias. A `ContactFunctionName` output exists.
  - Keep the existing `lambda:InvokeFunctionUrl` assertions at line 324 onward and adapt them. The
    validation-stack name test still passes.
  - Policy: `it('the execution role can manage the contact alias and versions')` pins the exact F0
    action union.
- [ ] **Step 2:** Infra tests and `pnpm test:tools` should fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Both suites pass. In the synth diff, expect adds `Version`, `Alias`, `Url`
      (qualified) and permissions; remove the unqualified `Url` and its permissions; and modify
      the `Distribution` origin domain.
- [ ] **Step 5:** Run the full gate and commit `feat(infra): route CloudFront to the contact live alias`.

**Rollout (operator):** Toolkit redeploy (policy), then the manual release. Step 4's change set is
expected. A `Replacement: True` on the `Distribution` means stop. After executing, README Releasing
step 4's unsigned check against the **new** URL (`get-function-url-config --qualifier live`) should
return 403, and the live form should deliver one email.

### Task H2: deploy script

**Files:**

- Create: `scripts/backend-deploy.mjs`
- Test: `scripts/backend-deploy.test.mjs`

**Interfaces:**

- `smokeEvent(): object`: the `invoke-local.cjs` event shape with `body: '{}'` and an
  `x-amz-content-sha256` header of the SHA-256 of `{}`.
- `assertSmoke(payload: { statusCode: number }): void` throws unless `statusCode === 400`.
- `deployFunction({ zipPath, stack, aws }): { functionName, previous, version }` runs
  describe-stacks (`ContactFunctionName`), `get-alias live`, `update-function-code --zip-file fileb://… --publish`,
  `wait function-updated`, `invoke --qualifier <version> --cli-binary-format raw-in-base64-out`,
  `assertSmoke`, and `update-alias --function-version <version>`. It prints
  `Rollback: node scripts/backend-deploy.mjs rollback <previous>`.
- `rollback({ version, stack, aws })` runs `update-alias` to that version.
- CLI: `node scripts/backend-deploy.mjs deploy <zip>` and `node scripts/backend-deploy.mjs rollback <version>`.

- [ ] **Step 1: Failing tests:**
  - `it('smoke-tests the new version before moving live')`: the order of calls, with `invoke`
    carrying `--qualifier 7` before `update-alias … 7`.
  - `it('leaves live untouched when the smoke test fails')`: a stubbed invoke returning 502 throws,
    and there's no `update-alias` call.
  - `it('rolls back to the recorded version')`.
  - `it('the smoke request has no side effects')`: the event body is `{}`, which the backend
    validation rejects with 400.
- [ ] **Steps 2–4:** Fail, implement with built-ins only, pass.
- [ ] **Step 5:** Commit `feat(release): publish, smoke-test and promote the contact Lambda`.

### Task H3: `cd-backend.yml`

- [ ] Same structure and tests as G3. Triggers: `push` paths `backend/**`, `packages/shared/**` and
      `pnpm-lock.yaml`, `workflow_dispatch` (input `rollback-to`, optional version number), and
      `workflow_call`, which Part I uses. `build` runs `pnpm turbo run build --filter=@portfolio/backend...`,
      zips `backend/dist/apps/contact` with `zipDirectory` from `scripts/release-assembly.mjs`
      (`node -e`), and writes `SHA256SUMS`. `deploy` uses `environment: prod` and role `gh-backend`,
      and runs `deploy` or `rollback`. Commit `feat(cd): deploy the contact Lambda through the live alias`.

**Verification (operator):** dispatch, approve, watch. `aws lambda get-alias --function-name <fn> --name live --profile admin`
shows the new version. One live form submission yields one email. Then dispatch with
`rollback-to=<previous>` and confirm the alias moved back. Dispatch again without input to restore.

---

## Part I — Infra CD (#9 Infra)

### Task I1: guard and pipeline mode in `prepare-release.mjs`

**Files:** `scripts/prepare-release.mjs` and `scripts/deploy-assembly.test.mjs`

**Interfaces:**

- `guardChangeSet(changeSet): { tripped: boolean, reasons: string[] }`. It trips on: any `Remove`;
  `Replacement` `True` or `Conditional`; `ResourceType` starting `AWS::IAM::`, or equal to
  `AWS::Lambda::Permission`, `AWS::S3::BucketPolicy` or `AWS::SNS::TopicPolicy`; any
  `AWS::SES::EmailIdentity` change. Each reason is `<Action> <ResourceType> <LogicalResourceId>`.
- `prepareContext(env): 'operator' | 'pipeline'`. It returns `operator` when `GITHUB_ACTIONS` is
  unset. It returns `pipeline` only when `GITHUB_ACTIONS === 'true'`,
  `PORTFOLIO_PIPELINE_PREPARE === 'true'` and `GITHUB_WORKFLOW_REF` ends with
  `/.github/workflows/cd-infra.yml@refs/heads/main`. Otherwise it throws the existing
  "Use an AWS operator session" error.
- `cdkPrepareArgs({ stack, name, parameters }): string[]`. In pipeline mode, `parameters` is `{}`,
  so there are no `--parameters` and CDK's default `--previous-parameters` reuses the owner and
  sender values.
- In pipeline mode the script appends `change-set-arn=…`, `guard=tripped|clean`,
  `lambda-changed=true|false` (any `Modify` on `AWS::Lambda::Function`) to `$GITHUB_OUTPUT`, and
  the reasons to `$GITHUB_STEP_SUMMARY`.

- [ ] **Step 1: Failing tests:** one per guard rule. `clean` covers a CloudFront-only `Modify`.
      `prepareContext` rejects the wrong workflow ref, a non-main ref and a missing flag.
      `cdkPrepareArgs` in pipeline mode contains no `--parameters`. The existing `inspectChangeSet`
      tests stay green (exit code 2 behavior unchanged for operators).
- [ ] **Steps 2–4:** Fail, implement, pass.
- [ ] **Step 5:** Commit `feat(release): guard change sets and allow prepare from the infra pipeline`.

### Task I2: unfrozen verification for the pipeline only (part of **G4**)

**Files:** `scripts/verify-release-assets.mjs` and `scripts/verify-release-assets.test.mjs`

- [ ] **Step 1: Failing tests:**
  - `verifyFrozenRelease({ …, requireFreeze: false })` makes no `bucketPolicy` call and still fails
    on a mismatched SHA-256 and on an unknown asset reference.
  - The CLI uses `requireFreeze: false` only when `prepareContext(process.env) === 'pipeline'`.
  - The default stays `true`.
- [ ] **Steps 2–4:** Fail, implement, pass. Commit `feat(release): verify asset hashes before pipeline execution`.

### Task I3: fetch the pinned CDK CLI

**Files:** `scripts/fetch-cdk-cli.mjs` and `scripts/fetch-cdk-cli.test.mjs`

- [ ] `lockfileIntegrity(lockText: string, version: string): string` reads the `aws-cdk@<version>:`
      entry's `integrity`. The CLI `node scripts/fetch-cdk-cli.mjs <dir>` runs
      `npm pack aws-cdk@<CDK_CLI_VERSION> --ignore-scripts --json --pack-destination <dir>`, compares
      the integrity, and extracts with `tar -xzf`. It prints the absolute `package/bin/cdk` path.
      Test against a lockfile fragment and a mismatching pack. This automates README one-time
      setup step 3. Commit `feat(release): fetch the reviewed CDK CLI by lockfile integrity`.

### Task I4: reusable release build and `cd-infra.yml`

**Files:**

- Create: `.github/workflows/release-build.yml` (`on: workflow_call` with inputs `target`,
  `origin-stage` and `expire-messages`; the current `deploy.yml` steps; `retention-days: 1` per Q5;
  outputs `artifact-name` and `assembly-sha256`)
- Modify: `.github/workflows/deploy.yml` (the `build` job becomes `uses: ./.github/workflows/release-build.yml`)
- Create: `.github/workflows/cd-infra.yml`
- Modify: `scripts/deploy-workflow.test.mjs` (the deploy-workflow assertions move to
  `release-build.yml`: no AWS, `release-assembly.mjs create`, the origin-stage validation)

- [ ] **Step 1: Failing tests:**
  - `deploy.yml` is `workflow_dispatch` only and calls `release-build.yml`.
  - `release-build.yml` has no `id-token`, `secrets.` or `environment:`.
  - `cd-infra.yml`: triggers `push` paths `infra/**` (with `!infra/bootstrap/**`) and
    `workflow_dispatch` with input `allow-guarded-changes` (boolean, default false).
  - Jobs are `build` (`uses: ./.github/workflows/release-build.yml` with `target: production`,
    `origin-stage: signed`, `expire-messages: true`), `plan`, `execute` and `backend`.
  - `plan`: `environment: prod-plan`, role `gh-infra-plan`, then a second
    `configure-aws-credentials` step with `role-chaining: true`, `role-skip-session-tagging: true`
    and `role-to-assume …role/portfolio-portfolio-prepare-us-east-1`. It runs
    `node scripts/fetch-cdk-cli.mjs` and `node scripts/prepare-release.mjs` with
    `PORTFOLIO_PIPELINE_PREPARE: 'true'`. It fails when `guard == 'tripped'` unless
    `inputs.allow-guarded-changes`.
  - `execute`: `environment: prod`, role `gh-infra-execute` chained to
    `…portfolio-portfolio-execute-us-east-1`. It runs `node scripts/verify-release-assets.mjs …`,
    then `aws cloudformation execute-change-set` and `wait stack-update-complete`.
  - `backend`: `if: needs.plan.outputs.lambda-changed == 'true'`, `uses: ./.github/workflows/cd-backend.yml`.
  - Concurrency group `cd-infra`.
- [ ] **Steps 2–4:** Fail, implement, pass, then `actionlint`. Commit `feat(cd): prepare, guard and execute infra change sets through prod`.

**Verification (operator):** Merge a no-op infra change, for example a comment in
`infra/lib/config.ts`. The ROADMAP #16 comment tidy is a good candidate. Expected: `plan` prepares
an empty or metadata-only change set (CDK may report "No changes"; the step must treat that as
success with nothing to execute) and `guard=clean`. `execute` waits for review. After approval,
`aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --query 'Stacks[0].StackStatus'`
shows `UPDATE_COMPLETE`, or is unchanged if there was nothing to execute. Then dispatch a branch with
a deliberate removal and confirm the plan stops with the guard message, without executing.

**Known failure modes:**

- `Release preparation requires the reviewed CDK CLI` means I3 extracted the wrong path.
- `Assume the dedicated portfolio prepare role` means chaining failed, so look at the second step's
  output.
- "No updates are to be performed" or a `FAILED` change set with "didn't contain changes" needs an
  explicit success path in I1, with its own test, if seen.
- `UPDATE_ROLLBACK_FAILED`: follow `infra/bootstrap/README.md`. The pipeline never continues a
  rollback.

---

## Part J — Close-out

### Task J1: documentation and roadmap

**Files:** `README.md` (AWS releases: pipelines first, operator release as the fallback and for
toolkit-sensitive changes; "GitHub never holds AWS credentials" becomes the role and environment
model; the workflows still use no secrets), `infra/bootstrap/README.md`, `ROADMAP.md` (#7, #8, #9,
#15 and #21 ✅ with dates; Phase 2 lines), `TODO.md`, and `frontend/src/content/projects.ts` (the
highlight returns to "deployed through per-component GitHub Actions pipelines with OIDC").

- [ ] Run the full gate and commit `docs: describe the published repository and per-component pipelines`.
      Request a whole-branch review (superpowers:requesting-code-review) and the security review
      skill on the Part F and I diffs. The owner merges; the agent never merges.

### Task J2: record evidence

- [ ] In this plan, record: the new repo ID and `sub_claim_prefix`, the ruleset ID, the first
      successful run IDs of `cd-frontend`, `cd-backend` and `cd-infra`, the F4 denial run ID, and
      the change-set ARNs of the G1 and H1 manual releases.
