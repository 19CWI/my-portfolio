# Publication and Per-Component CI/CD Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish the repository without secrets or personal data (#7), protect it (#8), and replace
the single credential-free CI job with path-filtered CI plus per-component CD (#9), kept current by
Dependabot (#15) and guarded by a Lighthouse budget (#21). It also lays the Terraform foundation for
the Cloudflare reverse proxy (#22, Part K) without starting #22 itself.

**Architecture:** Publication rewrites this repository's history in place (`git filter-repo
--sensitive-data-removal`, force-pushed as a mirror). The read-only PR refs and commits GitHub serves
by SHA keep the old content; the owner decides on that residual exposure before the repo goes
public. After publication, a `main` ruleset requires one always-reported `CI result` check. A
`changes` job computes which components a pull request touches, and component jobs run only for
those. CD adds three workflows. Each builds in a job without AWS access and hands a hashed artifact
to a deploy job. That job runs in a protected environment and assumes one GitHub OIDC role. The
toolkit creates the role, and the role trusts exactly that environment and workflow file. The
frontend syncs S3 and invalidates CloudFront. The backend publishes a Lambda version, smoke-tests it
and moves the `live` alias that CloudFront's origin uses. Infra prepares a change set, runs a guard,
and executes it after a `prod` reviewer approves and the owner has frozen the toolkit's asset
bucket (the same freeze as operator releases); it then chains the frontend and backend
pipelines when the change set touched the CSP, the routes or the Lambda function. The frontend
pipeline refuses to upload a build that the live CSP doesn't cover. A Terraform component manages
Cloudflare from state in a toolkit-owned S3 bucket: plans run on `main` and apply after review.

**Tech Stack:** GitHub (rulesets, environments, OIDC subject customization, secret scanning,
Dependabot) via `gh` and `gh api`. GitHub Actions with SHA-pinned actions, including
`aws-actions/configure-aws-credentials`. `git filter-repo` and `gitleaks`. AWS CDK `aws-cdk-lib`
^2.270 (Lambda `Version`/`Alias`/`FunctionUrl`). Hand-written CloudFormation in
`infra/bootstrap/toolkit.mjs`. `node:test` for scripts and the toolkit, Vitest for infra, and
`@lhci/cli` for Lighthouse. Terraform 1.17.x with the Cloudflare provider v5 (`hashicorp/setup-terraform`,
tflint).

**Spec:** [ROADMAP.md › P2 #7, #8, #9](../../../ROADMAP.md) and P3 #15, #21, #22 (foundation only). The H-01 rationale is
in the [differential review](../../security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md). The
publication checklist and the recorded OIDC subject are in the last section of the
[remediation plan](2026-12-01-security-audit-remediation.md).

## Open questions (operator decides before the named part starts)

| #   | Question                                                                                                                                                            | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                 | Needed by |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Q1  | How to publish: (A) flip this repo public, (B) rewrite history in place and force-push, (C) new repo with filtered history, (D) new repo with one squashed commit   | **C.** A exposes three private addresses in history (see History findings). It also exposes 13 orphaned pre-rewrite commits that GitHub still serves by SHA, whose author is a personal address. B can't remove `refs/pull/1..3/head` or the orphaned commits without GitHub Support. D loses the commit trail that the audit reports cite. C keeps 14 early commit IDs unchanged (see A3) and leaves everything else private. | Part A    |
| Q2  | Which strings to scrub with `--replace-text`                                                                                                                        | The two `@gmail.com` addresses and the `@iwamototech.ca` address found in A1, replaced with `owner@example.com`, `sender@example.com` and `contact@example.com`. Also drop `.pnpm-store/` (an 8 KB index and a worktree symlink committed in `1d71e9b`). Keep author identities as they are (`19CWI <>`), because a mailmap would change every commit ID.                                                                      | Part A    |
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

From the 2026-12-04 re-evaluation after merging `main` (`3e48f87`). The owner answered "defaults", so each takes the recommendation. Q1–Q14 above are still open unless a decision below settles them.

1. **Q-A, state bucket:** in `PortfolioToolkit`, behind the parameter `TerraformState` (default `false`) and the condition `TerraformStateEnabled`. It's deployed with Part F's roles in the single G4 toolkit update, and its compact size is measured against the 51,200-byte limit.
2. **Q-B, where Terraform plans run:** on `main` only. The reviewer reads the `main` plan before approving `apply`. PRs get the credential-free `fmt`/`validate`/`tflint` only. No `StringLike` trust exception.
3. **Q-C, Terraform version:** pin 1.17.x exactly (`terraform/.terraform-version`). Add the Dependabot `terraform` ecosystem for the provider, and drop it if its first run errors (docs list support up to 1.15.x); then bump by hand.
4. **Q-D, CSP or route changes after Part G:** `cd-frontend` refuses to upload when the live CSP doesn't cover the build (coverage guard). `cd-infra` calls `cd-frontend` after an execute that changed the headers policy or the SPA rewrite function. Accepted: a minutes-long, theme-only degradation under `enforce`. No transitional retained-hash list.
5. **Q-E, infra CD guard:** rows whose details are all `ResourceAttribute` / `Dynamic`, with no `Static` detail (including `Lambda::Permission` and `Conditional` rows), are reported but don't trip. Tested against the recorded 11-row contact-code shape (run `47429787494`, CSP plan › Follow-up release).
6. **Q-F, infra CI scope:** the infra CI job (`synth:check` with no env, then `test:csp`) runs on frontend, backend, `packages/shared`, `scripts/csp-coverage.mjs` and `infra/cdk.json` changes as well as `infra/**`, since synth reads both builds.
7. **Q-G, artifact retention:** 7 days for operator `deploy.yml`/release-build runs (a freeze-verify-execute window can span hours); 1 day for CD artifacts. This amends Q5.
8. **Q-H, Cloudflare identifiers:** the account ID and the Web Analytics site tag are GitHub environment variables, never committed.
9. **Ordering (orchestrator, from the re-evaluation):** Part G (frontend CD) starts only after the CSP plan's Part C (enforce; G3 passed on 2026-12-08), so its coverage guard runs against the enforcing header. Part K's first apply (K6) confirms against the real API that the read-only Cloudflare token can import the Web Analytics site; if it can't, stop and decide the token scope.
10. **Owner standing constraints:** the frontend CI job keeps the "Test the frontend with a site URL" step (`VITE_SITE_URL`), and the infra CI job uses `synth:check` with no env.
11. **Original questions accepted** (owner, 2026-12-04: "everything else looks fine"): Q2 (scrub the three addresses to `owner@`/`sender@`/`contact@example.com`, drop `.pnpm-store/`, keep author identities), Q3 (publish the audits and plans), Q5 (accept the IDs in public logs; retention per Decision 7), Q6 (PR-only admin bypass, 0 approvals), Q7 (two infra roles: `prod-plan` and `prod`), Q8 (every infra execute waits for a `prod` reviewer; a tripped guard, as refined by Decision 5, fails the plan unless dispatched with `allow-guarded-changes`), Q10 (`cd-infra` calls `cd-backend` when the change set modifies the function), Q11 (Dependabot), Q12 (measure first; accessibility 1.0 error, performance 0.9 warn, byte budgets measured + 20 % error), Q13 (`sha_pinning_required` on). Q14 is settled: #11 is done.
12. **Q1: rewrite this repository's history in place; no new repository, and no GitHub Support request for now** (owner, 2026-12-04). GitHub has no per-commit or per-PR visibility, and only Support can remove PRs or their diffs. The rewrite (`git filter-repo --sensitive-data-removal --replace-text`, Q2's replacements) fixes `main`, the branches and tags. Pushes to the read-only `refs/pull/*` fail by design. The old commits stay reachable through the 17 PR refs and by SHA in GitHub's cached views, including the 13 orphaned commits with a personal author address (A1, 2026-12-07: 18 PR refs and 16 orphaned commits). The owner evaluates that residual exposure after the purge and before G2: request Support (remove PR refs, cached commits, optionally the PRs), accept it, or keep the repo private. **G2 doesn't start until that decision is recorded here.**
13. **Q4: moot.** This repository stays and becomes the public one; nothing is renamed or archived.
14. **Q9: keep the freeze for pipeline infra releases** (owner, 2026-12-04). The pipeline prepares the change set and runs the guard, then waits at the `prod` approval. Before approving, the owner freezes the toolkit (`FreezeAssets=true`, the reviewed toolkit flow). The execute job runs `release:verify` with the freeze required and refuses without it. After execute, the owner reopens. No `requireFreeze: false` mode and no G4 relaxation for the freeze. The pipeline roles get no permission to update `PortfolioToolkit`. Frontend and backend CD don't use the frozen asset bucket and are unaffected.

### Decisions (2026-12-07, owner, after A1; recorded by the orchestrator)

15. **Q2 extended: five addresses, not three.** A1 found two more addresses on the site domain, a `contact@` and a five-letter role-word address, in the history of `docs/superpowers/plans/2026-12-02-ses-domain-identity.md` (`9e21673..d22b650`; current `main` has neither). Both join `replacements.txt`, as `mailbox@example.com` and `alias@example.com`. Every affected commit already comes after the first changed commit (`7cf802c`), so this changes no extra commit IDs. The domain `noreply@` address A1 also found in that file is Q2's third address and is already replaced everywhere.
16. **gitleaks baseline: six expected hits, no beacon token.** gitleaks 8.30.1 doesn't flag the beacon token. It flags six `generic-api-key` values that are kept: the fixture token in `frontend/src/test/buildBootOrder.test.ts:8`, `frontend/src/test/cloudflareAnalytics.test.ts:6` and `docs/superpowers/plans/2026-12-02-csp-and-access-logs.md:274`, and the three public Easy DKIM tokens in `infra/bootstrap/policy.test.mjs:709-711`. Every gitleaks check in this plan (A3 Step 5, the A4 validation, A4b Step 2) expects exactly these six, matched by rule, path and line, because the rewrite changes their commit IDs. Any other hit means stop.
17. **Q5 reversed for the AWS account ID: it is never publicly visible** (owner, 2026-12-07). Q5 still accepts the hosted zone ID, bucket names and change-set ARNs, but each of those that embeds the account ID is masked with it. A1 found the ID in no commit (all 203 published commits, the root stash and the 16 orphaned commits: 0), in no PR, issue or run metadata, and in exactly two places. It's in 176 step-header env echoes across the logs of the 12 `deploy.yml` "Build release artifact" runs. It's also in all 11 unexpired `portfolio-assembly-*` artifacts (`manifest.json`, `PortfolioStack.assets.json`, `PortfolioStack.template.json`, `tree.json`). So:
    - **A4 Step 5 deletes those 12 runs**, with their logs and artifacts, plus any later run whose log or artifact holds the ID (rescanned there). The plan's links to run `47429787494` (Decision 5, the CSP plan) stay as plain IDs; the recorded fixture is in the repo.
    - **Task A2b keeps it out from then on**, and merges before A3 Step 0. The account ID becomes the repository secret `PORTFOLIO_AWS_ACCOUNT`, which GitHub masks in logs, replacing the variable. The release assembly can't drop the ID while synth targets a real account, and any signed-in user can download a public repo's artifacts. So every artifact that holds an assembly is age-encrypted to the owner's public key, and the operator decrypts locally (owner's choice over private S3 upload and environment-agnostic synth).
    - **CD (Parts F–I, K) follows the same rule.** Every workflow reads `secrets.PORTFOLIO_AWS_ACCOUNT`, never a variable. Every `configure-aws-credentials` step sets `mask-aws-account-id: true` (default `false`). Reusable calls pass the secret explicitly, not with `secrets: inherit`. Every artifact carrying an assembly or change-set data is age-encrypted, and the jobs that decrypt it get the identity from the environment secret `PORTFOLIO_PIPELINE_AGE_IDENTITY` in `prod-plan` and `prod`. The first run of each new workflow is scanned for the ID (count only, expected 0) before it counts as done.

18. **Decision 12's residual exposure: keep the repo private for now** (owner, 2026-12-07, after A4b). The purge cleaned `main`, but the 20 read-only PR refs still point at pre-purge commits, so the full old history (both gmail addresses and the three domain addresses) stays fetchable through `refs/pull/*/head`, and one PR diff still shows addresses. Garbage collection can't help while those refs exist; only GitHub Support (removing the PR refs and cached commits) or a new repository would finish the removal. A6 (G2) does not run. Work that needs a public repo waits: B1 secret scanning, B2 ruleset and C3, B4 environments, and therefore Parts F–I and K5/K6. Parts C1/C2, D, E and K1/K2 need no public repo and can land. The owner revisits Support, a new repository, or accepting, before any G2.

### Decisions (2026-12-08, owner; recorded by the orchestrator)

19. **Decision 12's residual exposure: accept it and make the repo public** (owner, 2026-12-08). This supersedes Decision 18. A rescan of a fresh mirror (2026-12-08, every ref including `refs/pull/*`) found:
    - 199 commits reachable only through the 20 pre-purge PR refs. Their content holds the two `@gmail.com` addresses and the three site-domain addresses (Decision 15). PR #1's diff still shows addresses.
    - 16 orphaned commits served by SHA, whose author and committer is the personal `@gmail.com` address.
    - Not exposed: the account ID (0 in every reachable commit), credentials (none; only Decision 16's fixtures and K4's test sentinel), and commit metadata on refs (author emails are empty).

    To remove the easiest path to old commits, the 55 workflow runs whose head commit was pre-purge or orphaned (49 and 6) were deleted. 0 remaining runs point at an old commit. Only GitHub Support could remove the PR refs, PR #1's diff and the orphaned commits. The owner may still request that later; this decision doesn't depend on it. A6 (G2) can run, with Step 0 and Step 3's immediate ruleset.

## Independent plan review (2026-12-05)

An independent agent reviewed the plan before merge. Every finding was addressed in the task text:

| #   | Finding                                                                                                         | Resolution                                                                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A4's mirror push could overwrite a merge made after A3 built the mirror                                         | A3 Step 0 retires PRs and records remote SHAs before the final mirror. A4 Step 1 aborts on any difference, and the push leases `main`. A4 Step 7 backs up staged, unstaged and untracked work |
| 2   | A4b and A5 would publish a lookup list of old SHAs that still hold addresses                                    | SHA-level evidence and the commit map stay private. The plan gets aggregates only. A5 re-points every old ID, including audit reports and orphaned or PR-head SHAs, and G2 checks for none    |
| 3   | I4's chained jobs read `needs.plan` with only `needs: execute`, so they'd always skip                           | `needs: [plan, execute]`, caller `permissions` for the reusable workflows, a generic needs-context test, and a live check of both chains in I4 case 2                                         |
| 4   | A resumed older infra run could redeploy older code, and CloudFormation and backend CD could race on the Lambda | G2b freshness guard on every frontend/backend deploy, a production-writer check in `execute`, a stack-status check in backend deploy, and a live supersession test in I4 case 2               |
| 5   | F4 dispatched a probe not yet on `main`, and a denial alone didn't prove the template                           | Probes land on `main` first. Steps 3–5 check one success through the real trust (claims compared with the trust policy), the wrong workflow, and the wrong branch                             |
| M1  | `git diff --name-only` hides a rename's source path                                                             | `--no-renames`, plus a rename test                                                                                                                                                            |
| M2  | I4's no-op and freeze checks were mixed in one run                                                              | A `has-changes` output skips `execute` on a no-op. The freeze is tested on a separate, reversible change                                                                                      |
| M3  | Terraform guard allowed creates and updates, `allow-destroy` bypassed the type check, and no-op rows counted    | Actionable-only rows, an exact import-only mode for K6, and a destroy override applied inside the guard rather than skipping it                                                               |

### Re-review of `b0364ab` (2026-12-05)

The re-review confirmed findings 3 and 5, M1 and M2 fixed, and raised five more, all addressed:

| #   | Finding                                                                                                      | Resolution                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | `--mirror` ignores `--force-with-lease`, so the push could still overwrite a newer `main`                    | Reproduced in a disposable repo. A4 Step 3 now pushes explicit `refs/heads/*` and `refs/tags/*` refspecs with a lease per ref, `--atomic`, and stale-branch deletions in the same push      |
| R2  | A cleanup commit fixes only the latest files; earlier versions still cite old IDs, and J2 would publish SHAs | A3 Step 2b replaces every pointer in every version during the rewrite, and Step 5 scans every published ref. A5 restores new IDs in current files only. J2 keeps SHA-level evidence private |
| R3  | Skipping a superseded chained backend can leave `live` on old function settings                              | `execute` refuses and asks for a re-plan from `main` when a later commit touched a component it would chain. I4 case 2 now covers backend as well as frontend                               |
| R4  | The writer checks had a check-then-write race                                                                | One `prod-write` concurrency group with `queue: max` on every production-writing job, released before the chained jobs. The freshness check stays                                           |
| RM  | K6's post-import run would trip `--import-only`, and `list-object-versions` shows historical locks           | The import block and flag are removed before the no-op run. The lock check is `head-object` on the current `.tflock` (expect 404)                                                           |

### Third review, of `ab436be` (2026-12-05)

The shared queue (R4) and the Terraform post-import sequence (RM) were confirmed. Four more findings, all addressed:

| #   | Finding                                                                                                | Resolution                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | The A4 command fails: the mirror clone's `remote.origin.mirror=true` forbids refspecs                  | Reproduced. The push uses `-c remote.origin.mirror=false`, and the agent rehearses the exact command against a disposable copy (stale lease rejects an update and a deletion)      |
| T2  | A commit landing after the re-plan check can leave the infra run green with its frontend undeployed    | A superseded **chained** deploy fails and asks for a re-plan. A release is complete only when every changed component is deployed. I4 case 2 tests a commit landing during execute |
| T3  | An older infra run can reverse a newer infra release; the re-plan check looked at component paths only | The re-plan check always uses the `infra` paths, which include infra, frontend and backend inputs, and it repeats on every re-run                                                  |
| T4  | Pointers in commit and annotated tag messages that have no new ID survive the rewrite                  | Discovery and verification include both message types, and `--replace-message` replaces unmapped IDs (orphaned, PR-head)                                                           |

### Fourth review, of `c3293f0` (2026-12-05)

The atomic push and the failing superseded chain were confirmed. Three more findings, all addressed:

| #   | Finding                                                                                           | Resolution                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | A re-plan with an empty change set can skip a backend that failed after a successful stack update | Each deploy records its commit (`_release/frontend.json`, the `live` alias description). I1b derives pending components from the live state. Chains also run on `*-pending`, even with `execute` skipped. A `complete` job is the release gate. I4 tests a rejected backend followed by an empty re-plan |
| F2  | A3's scan rejected the unchanged commit IDs that Step 7 keeps on purpose                          | The scan covers only commit-map rows that changed or were removed, plus the orphaned and PR-head pointers                                                                                                                                                                                                |
| F3  | The freshness paths left out shared root build inputs                                             | `SHARED_PATHS` (C1's shared inputs, minus the CI-only files) are in both components' freshness paths and CD `push` paths, with an equality test and a root-only test                                                                                                                                     |

### Fifth review, of `b18bbfe` (2026-12-05)

The unchanged-SHA scan and the shared build inputs were confirmed. Two findings and two gaps remained, all addressed:

| #   | Finding                                                                                            | Resolution                                                                                                                                                                                                                                  |
| --- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | The plan role would read the function configuration, whose environment holds the private addresses | I1b no longer compares configuration. Backend drift is the function resource's CloudFormation `LastUpdatedTimestamp` against the publish time recorded on the alias. A test forbids any plan or execute role from reading the configuration |
| V2  | Same commit, different build inputs: the commit-only record could pass with the wrong build live   | The record carries `treeDigest` of the deployed build, and the release build outputs the expected digest. Same commit with a different digest is pending. Tested with two fixture builds, plus a determinism check                          |
| V3  | `ChangeSetId` is optional, so the stack's provenance could stay unknown                            | No stack commit at all. The reference is the run's own commit, trusted only after a successful execute or an empty change set. The frontend edge is checked against the live CSP and routes. Both jobs fetch full history                   |
| V4  | `complete` could pass after a required execute failed                                              | `complete` first fails when the plan had changes and `execute` didn't succeed                                                                                                                                                               |

### Sixth review, of `2f343df` (2026-12-05)

The reviewer confirmed the configuration-free state, the dropped `ChangeSetId` and the execute requirement, and asked for one fix plus one rollout case:

| #   | Finding                                                                                                                           | Resolution                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | A build-variable change after a docs-only commit could pass: the digest was compared only when the live commit equalled the run's | The digest is compared whenever the live record is at or behind the run's commit, which replaces the Git path rule. Fixture tests, plus a live I4 case that rejects the changed build and then restores |
| S2  | A backend retry can find its version already published while `live` never moved                                                   | `publish-version` after the code update, with the returned version (new or reused) verified by `CodeSha256` before the smoke test. Tests for reuse and mismatch, and an H3 retry after a rollback       |

### Seventh review, of `b8d24de` (2026-12-07)

The frontend digest fix was confirmed, and the design stands. Three rollout corrections:

| #   | Finding                                                                                       | Resolution                                                                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | The backend retry trusted an undocumented `PublishVersion` response and checked only the code | The response is a hint only. The version is found by reading it back, and promoted only if code and configuration both match `$LATEST`. The rollback-and-retry is a gate before Part I |
| W2  | The live guard test dispatched a branch, which can't reach the guard                          | G1's real removal change set becomes a fixture, replayed through a new `guard` CLI without executing. A workflow test proves the tripped guard fails the job                           |
| W3  | Ordering put K3 after F4, and F1's plan-role test contradicted its read permissions           | K3 ships with F1, and the plan role gets an exact-allowlist test                                                                                                                       |

### Differential security review of the F1 branch (2026-12-08)

[Report](../../security-audits/PORTFOLIO_PUBLICATION_CICD_DIFFERENTIAL_REVIEW_2026-12-08.md) of
`ead8082..94e2d4a`: overall Medium, with conditional approval of the opt-in toolkit change.
Dispositions:

- **M-01 (medium), `release:verify` doesn't check change-set parameters. Deferred to I1/I4, where
  it blocks.** The gap needs a pipeline that can prepare and execute. No `cd-infra.yml` exists. One
  can only reach `main` through the ruleset, and executing needs `gh-infra-execute` behind `prod`
  approval. A correct check also depends on how `DescribeChangeSet` reports previous and `NoEcho`
  values, which needs a live account. The same gap exists on today's operator path (README step 3
  reviews `Changes` only), so I1 also adds a masked parameter check to the operator procedure. I1
  and I4 carry the requirement below.
- **L-01 (low), site grants use `SiteBucketPattern`. Amended in part (`f465cfd`).** Every
  site-bucket Allow in `gh-frontend` and `gh-infra-plan` requires `aws:ResourceAccount` =
  `${AWS::AccountId}`. The `assets/*` Deny stays unconditioned. Narrowing to the exact bucket
  needs a new parameter (the CloudFormation role keeps the wildcard for bucket replacement), so it
  moves to G3.
- **L-02 (low), retained state bucket loses its TLS policy. Amended (`f465cfd`).**
  `TerraformStateBucketPolicy` has `DeletionPolicy` and `UpdateReplacePolicy: Retain`, and both are
  tested.
- **README tense. Amended.** The H-01 paragraph now separates what exists (per-pipeline roles,
  exact subjects, environment reviewers) from what arrives with each pipeline.
- **Reusable-workflow callers. Added to F4, then corrected.** The follow-up review
  ([report](../../security-audits/PORTFOLIO_PUBLICATION_CICD_FOLLOW_UP_2026-12-08.md), approving
  `0010b17`) found that the F4 note wrongly called every CD workflow direct (F-01, low). F4 stays
  a direct-dispatch probe, and I4 now verifies both `cd-infra.yml` chains. The follow-up also
  required G3's toolkit update and live policy read-back before G3's deploying workflow merges.
- **Gate not run by the reviewer (pnpm release not fetchable there). Not a finding.** `pnpm check`
  passes here after the fixes.

### Differential security review of the G preparation branch (2026-12-09)

[Report](../../security-audits/PORTFOLIO_FRONTEND_CD_PREP_DIFFERENTIAL_REVIEW_2026-12-09.md) of
`441fccb..d28ef86` (G1, G2, G2b, L-01): overall Medium, with conditional approval. Dispositions:

- **M-01 (medium), `s3 sync` can skip a changed page. Amended (`4d43c7a`).** Sync compares size and
  modification time, and a tar artifact keeps build-time timestamps, so an older equal-size page
  could be skipped while the record claims it's live. The shell and pages now upload with an
  unconditional `s3 cp --recursive`. `static/` keeps `sync`, because its names are content hashes.
- **M-02 (medium), symlinks and the reserved prefix. Amended (`1a1ffe3`).** Before any AWS call the
  deploy refuses any entry that isn't a regular file or directory and any `_release/` folder.
  Every recursive upload has `--no-follow-symlinks`, the root upload excludes `_release/*`, and
  `treeDigest` uses the same validated file set. Validating the archive before extraction belongs to
  G3's workflow (see G3).
- **M-03 (medium), freshness ancestry and deploy controls. Amended (`d9456ea`).** The candidate must
  be an ancestor of the fetched `origin/main`, or both CLI forms fail closed. `CONTROL_PATHS` (each
  component's workflow and deploy scripts, plus `cd-freshness.mjs`) join `COMPONENT_PATHS`, so a
  control-only commit supersedes an older queued or rerun deploy and, through the push-paths
  equality test, triggers its own run with the new controls.
- **L-01 (low), the gate accepted Report-Only. Amended (`fafa02d`).** The publisher requires a 2xx
  response with exactly one enforcing `Content-Security-Policy`. `csp-coverage.mjs
--require-enforcing` (stdin only) does the same for G3's credential-free preflight. Report-Only
  support stays for synth and audit.
- **L-02 (low), the media deny and the exact bucket can drift. Amended (`f610e65`).** The
  unconditioned Deny covers both `${SiteBucketPattern}/assets/*` and `${SiteBucketName}/assets/*`,
  tested with mismatched parameters. Compact template 45,203 bytes; `gh-frontend` resolves to
  1,369.
- **L-03 (low), retired routes stay public. Defended, with a procedure.** Every page is content the
  owner published, so a leftover page exposes nothing new. Root-level pruning would put `assets/`
  media at risk, which is why the baseline never pruned the shell. G3 documents the retirement
  procedure instead.
- **Rollout note, an empty bucket after stack creation or recovery. Accepted.** Since G1 the stack
  no longer uploads the site, so a newly created or recovered stack serves nothing until
  `cd-frontend` runs. G3's README records that step.

**Follow-up review (2026-12-09,
[report](../../security-audits/PORTFOLIO_FRONTEND_CD_PREP_FOLLOW_UP_2026-12-09.md), approving
`6a81785`):** all five fixes verified, and L-03's manual procedure accepted. Dispositions:

- **F-01 (medium), the 2xx gate blocks first publication into an empty bucket. Moved into G3, where
  it blocks activation.** G3 adds a first-publication path (see G3).
- **F-02 (low), the digest and scans include `assets/`, which the upload excludes. Amended in G3.**
  The build never writes `assets/` (Vite's `assetsDir` is `static`), so the publisher refuses any
  build file under `assets/` before AWS access, as it does `_release/`. The digest, scans and
  upload then cover one inventory.
- **F-03 (low), status and CSP can come from different response blocks. Amended in G3.** The parser
  takes both from the final HTTP response block, in the publisher and the preflight, with a
  multi-block test.
- **F-04 (low), an interrupted deploy leaves the previous record readable. Deferred to I1b, where it
  blocks.** Nothing reads the record before I1b. I1b carries the requirement below.
- **G3 handoff (checklist out of date). Amended:** G3 Step 3 now lists the control paths and the
  strict preflight. I4 adds `cd-infra`'s own workflow and helpers to `COMPONENT_PATHS.infra`.

**Third review of the preparation branch (2026-12-09,
[report](../../security-audits/PORTFOLIO_FRONTEND_CD_PREP_DIFFERENTIAL_REVIEW_2026-12-09_C0A5352.md),
`441fccb..c0a5352`):** it repeats F-01 to F-04 (dispositions above; F-01 to F-03 are implemented on
the G3 branch) and adds two findings, both amended on the G3 branch:

- **R-01 (medium), recovery that replaces the bucket or distribution leaves the toolkit bound to the
  old IDs. Amended (`bef3256`).** The exact-resource scope stays. The README's recovery step first
  re-points the toolkit (`SiteBucketName`, `DistributionId`), reads both role policies back, and
  compares the Route 53 alias target with the new distribution's domain, then dispatches with
  `first-publication`. The bootstrap README's replacement section says the same.
- **R-02 (low), a direct deploy can skip with no successor run. Amended (`90f8e02`).** Freshness uses
  per-commit history, while GitHub triggers a push on its net diff, so a push that changes and
  restores a file can supersede a queued run without starting one. A superseded direct run now
  skips only if a `cd-<component>` run exists for the superseding commit or a later one on `main`
  (`gh api …/actions/workflows/…/runs`, any status); otherwise, or if `gh` fails, it fails with the
  dispatch command. The deploy job gains `actions: read` for that query, and only that job.

## History findings (read-only scan, 2026-12-02; rerun at A1)

Values are deliberately not reproduced. The commands in A1 print locations only.

**A1 rerun (2026-12-07, at `96fc035`).** These counts replace the 2026-12-02 ones where they
differ; the bullets below keep the original findings.

| Item                                                      | 2026-12-07                                                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Commits reachable from every remote ref, PR refs included | 203 (172 non-merge); 0 outside `main`                                                                            |
| PR refs                                                   | 18 (`refs/pull/1..18/head`, no merge refs); 0 open PRs                                                           |
| Remote branches                                           | `main` plus 15 stale ones, all merged with a merged PR; deleted in A4 Step 3                                     |
| Tags                                                      | 0                                                                                                                |
| Orphaned commits served by SHA                            | 16 (see below)                                                                                                   |
| Workflow runs                                             | 47; 0 logs and 0 of 11 unexpired artifacts hold an owner address                                                 |
| AWS account ID                                            | 0 in git; in 12 release-build runs' logs and artifacts (Decision 17)                                             |
| Commit metadata                                           | author emails empty except GitHub-noreply web-merge committers; trailers hold only the Anthropic noreply address |

Addresses in content: the two `@gmail.com` and the domain `noreply@` addresses below (Q2), plus two
more on the site domain in the SES plan's history (Decision 15). No new path, account ID, zone ID,
phone number, postal address or personal Windows path; every other 12-digit, `Z…` and 32-hex hit
is a fixture or a UUID tail.

**Expected gitleaks hits:** the six fixture and DKIM fingerprints in Decision 16. The Cloudflare Web
Analytics site token in `docs/superpowers/plans/2026-12-02-csp-and-access-logs.md` (Task 1 Step 6)
is public by design (every page ships it, and it's the `VITE_CF_ANALYTICS_TOKEN` repository
variable), and gitleaks doesn't flag it.

- **Credentials: none found (2026-12-02).** `git grep` over all 44 commits reachable then found no
  `AKIA`/`ASIA` keys, private keys, GitHub tokens or quoted secret assignments. The only 12-digit
  numbers were the fixtures `000000000000`, `123456789012` and `999999999999`, and the only hosted
  zone ID was the fixture `Z0123456789ABCDEFGHIJ`. GitHub had 0 repository and 0 `prod` environment
  secrets.
- **Private email addresses in content.** Two `@gmail.com` addresses are in `.env.example`,
  `README.md` and `infra/test/portfolio-stack.test.ts`, from `7cf802c` until `4273b17` removed them.
  One `@iwamototech.ca` address is in `infra/cdk.json`, from `d42b710` until `4273b17`. Both are
  reachable from `main`.
- **Orphaned commits on GitHub.** The 3 failed `Deploy` runs reference two commits in the
  pre-rewrite chain. Walking their parents through the API finds a 13-commit linear chain, ending in
  a root commit, that isn't in local history. This is the pre-rewrite copy of the history. Its
  author and committer email is a personal `@gmail.com` address, and two of its commits contain the
  same private addresses. GitHub serves them by SHA, and they would become public with the repo.
  **A1 (2026-12-07) found 16, not 13:** two commits in the chain are merges, and their second
  parents add three more pre-rewrite commits that join the chain further down. The three have the
  same personal author and committer and no address in their patches. All 16 commits of the
  pre-rewrite chain return HTTP 200.
- **Pull-request refs.** `refs/pull/1/head` (`16f3169`), `refs/pull/2/head` (`9afedc7`) and
  `refs/pull/3/head` (`66f6ef0`) existed on 2026-12-02; later PRs added more (18 on 2026-12-07).
  Users can't delete them.
- **Branches and tags.** On 2026-12-02 the remote had only `main` and no tags. A1 rechecks
  (`git ls-remote origin`).
- **Repo settings (2026-12-02).** A `prod` environment already exists (created 2026-12-01). It holds
  stale variables `AUTO_REPLY_ENABLED`, `PORTFOLIO_STACK`, `SENDER_EMAIL` (a private address),
  `SITE_NAME` and `VITE_SITE_URL`. Its "protected branches only" policy currently admits **every**
  branch, because no branch is protected. The current OIDC `sub_claim_prefix` is
  `repo:19CWI@70977642/my-portfolio@1478693279` (immutable format). Rulesets return HTTP 403
  "Upgrade to GitHub Pro or make this repository public". Since then the repository variable
  `VITE_CF_ANALYTICS_TOKEN` was added (2026-12-04).

## Purge record and residual exposure (2026-12-07)

**Done:** A1, A2b (PR #20; verification run masked and encrypted), A3, A4 (G1) and A4b. A2 is
still open (operator).

- **Rewrite:** 193 of 207 commits changed; the 14 before `d42b710` kept their IDs. Replacements:
  the five addresses (Q2, Decision 15), an account-ID guard (no hits), 117 commit pointers (101
  `<pre-purge commit>`, 16 `<orphaned commit>`; no PR-head pointers, because every PR head is on
  `main` and was remapped), and `.pnpm-store/` (4 paths). Only those lines changed (A3 Step 6).
- **G1 push:** atomic, leased; `main` forced to the purged history and all 17 stale branches
  deleted (A1's 15 plus `docs/publication-a1-findings` and `ci/mask-account-encrypt-release`).
  The remote now has only `main` and 20 PR refs; no tags, forks, releases or wiki.
- **A4 Step 5:** the 12 release-build runs that showed the account ID were deleted.
- **A4 Step 7:** all 12 worktrees were backed up (none had unique commits or changes) and removed.
  The root checkout was backed up (`TODO.md`, the stash, local-only files) and **reset in place**
  rather than moved and re-cloned, because Windows won't move a folder an editor holds open. The
  reset removed every other branch, the stash and the reflogs and pruned all unreachable objects;
  the pre-purge commits are gone from it. Backups are in the private operator folder.
- **Fresh clone of new `main`:** 0 addresses in address form, 0 account IDs, exactly Decision 16's
  six gitleaks hits, 0 old pointers.

**Residual exposure (A4b, aggregates only; details in the private report):**

- All 20 PR refs still point at their pre-purge commits; the old history behind them, with the
  addresses, is fetchable by anyone with read access.
- 1 of 20 PR diffs still shows personal email addresses; 0 show the account ID.
- All 6 sampled old commits (3 changed, 3 orphaned) still return HTTP 200 by SHA.
- Every remaining pre-purge workflow run lists an old commit ID (50 before A4 Step 5's deletions).
- Code search wasn't indexed yet; recheck before any G2.
- Data type: personal email addresses.

Decision 18 recorded the owner's first choice, keeping the repo private. Decision 19 (2026-12-08)
supersedes it: accept the residual exposure and make the repo public.

## Repo facts that differ from the ROADMAP

- `frontend/src/content/projects.ts:13` says the portfolio is "deployed via GitHub Actions with
  OIDC". That's untrue today, and becomes true again only after Part G.
- #9 says one role per pipeline on `environment:prod`. The toolkit's `SeparateOperators` rule makes
  infra need two principals (Q7).
- #9 doesn't mention that a `live` alias freezes the function configuration as well as the code
  (Q10).
- #9's frontend CD is coupled to more than routes. `release:verify` also reads `BucketDeployment`
  sources, and the execution policy's `InvokeDeploymentProvider`/`DeploymentLayers` statements are
  still needed for the release that removes `BucketDeployment`.
- The CSP (#14) is computed at synth from `frontend/dist`, like the route list: the inline script
  hashes (`inlineScriptHashes`) and, only when the build loads the beacon, the analytics allowlists
  (`externalScriptOrigins`) in `infra/lib/constructs/static-site.ts`. Removing `BucketDeployment`
  (G1) doesn't change that. Frontend CD therefore needs a live-CSP coverage guard, and `cd-infra`
  chains `cd-frontend` (Decision 4).
- Any contact-function code change produces an 11-row change set (CSP plan › Follow-up release,
  run `47429787494`). Three rows are direct template changes (`ContactFunction` and both
  `CDKBucketDeployment`s). The other eight are `ResourceAttribute`/`Dynamic` re-evaluations: the
  function URL, both `Lambda::Permission`s (`Conditional`), the distribution and the four alias
  records. The infra guard must not trip on that shape (Decision 5).
- `scripts/prepare-release.mjs` refuses to run when `GITHUB_ACTIONS === 'true'` and requires the
  private `OWNER_EMAIL`/`SENDER_EMAIL`. Infra CD needs a pipeline mode that reuses the previous
  parameter values (CDK `--previous-parameters`, default true) so GitHub never holds them.
- `PORTFOLIO_REPOSITORY` defaults to `19CWI/my-portfolio` (`scripts/prepare-release.mjs:50`, and
  the comment at `.env.example:59`). `verifyRelease` checks it. The repo keeps its name (Decision 13), so
  nothing changes.
- Pipeline infra releases keep the asset freeze (Decision 14). `release:verify` reads the staging
  bucket policy, so the execute session needs `s3:GetBucketPolicy` on the asset bucket as well as
  `assetRead`.
- The release workflow no longer has an `origin-stage` input (#13), and
  `scripts/deploy-workflow.test.mjs` forbids one.
- `ci.yml` must not set `HOSTED_ZONE_ID` or `CDK_DEFAULT_ACCOUNT`: `pnpm check` runs the check-only
  `synth:check` into `infra/cdk.check.out`, and a test enforces that CI needs no synth settings.
- #22's Terraform foundation (Part K) is prepared here; #22 itself is out of scope.

## Global Constraints

- Owner `19CWI` (user ID `70977642`), repo `my-portfolio`, region `us-east-1`, stack
  `PortfolioStack`, toolkit `PortfolioToolkit`, qualifier `portfolio`.
- AWS profiles (README › One-time workstation setup): `admin` (toolkit administrator and read-only
  checks), `portfolio-prepare` and `portfolio-execute` (the toolkit's prepare and execute roles,
  chained through `portfolio-preparer`/`portfolio-executor`). Prepare runs as
  `AWS_PROFILE=portfolio-prepare pnpm release:prepare …`.
- An operator release is: build (`deploy.yml`: `pnpm check` → strict `pnpm synth` →
  `node scripts/csp-coverage.mjs frontend/dist infra/cdk.out` → package) → prepare → freeze
  (`FreezeAssets=true`) → verify (`pnpm release:verify`) → execute → reopen
  (`FreezeAssets=false`) (README › Releasing).
- Toolkit changes are deployed only through the reviewed flow in
  `infra/bootstrap/README.md › Update the toolkit`. Render with `node.exe infra/bootstrap/toolkit.mjs`.
  Compact it with `write_inline_toolkit` (CloudFormation accepts 51,200 bytes inline; the compact
  render was 31,403 bytes on 2026-12-04). Create the change set with
  `aws cloudformation deploy … --no-execute-changeset --profile admin`, review it with
  `review_toolkit_change_set "$toolkit_change_set_arn"`, and execute only that ARN. Parameters
  omitted from `--parameter-overrides` keep their current values. This plan calls that "the toolkit
  review flow".
- Toolkit conventions:
  - Sentinel defaults are `unused` (`HostedZoneId` uses `UNUSED`, `DomainName` uses
    `unused.invalid`).
  - Cross-parameter requirements are `Rules` with a `RuleCondition`, like `MailDomainDkimTokens`.
  - ID parameters use `idPattern` and the `NarrowResourceIds` rule (R2).
  - Operator trust keeps `noExternalId`.
  - New grants to the CloudFormation execution role go in a managed policy attached through `Roles`
    when the inline application policy (9,126 of 10,240 resolved characters on 2026-12-04) can't
    keep a 500-character margin.
- The ruleset's required check is `context: "CI result"`, `integration_id: 15368` (the GitHub
  Actions app, confirmed on the `verify` check run of `66f6ef0`). Until Part C lands it is
  `verify`.
- Every `uses:` is a full 40-hex SHA with a same-line `# vX.Y.Z` comment. This is already enforced
  for `ci.yml`/`deploy.yml` and extends to every workflow file.
- No `pull_request_target`. `id-token: write` appears only at **job** level, only on deploy jobs that
  declare an `environment:`, and never in a job that runs `pnpm install`. The one exception is a
  job that calls `cd-frontend.yml` or `cd-backend.yml` with `uses:`. GitHub caps a called
  workflow's permissions at the caller job's, so the caller must grant `id-token: write`. It is
  allowed only when every job in the called file declares its own `permissions`, and that file's
  only `id-token: write` job has `environment: prod` and no `pnpm install` (tested in G3/I4).
- OIDC subject (after B4): `<sub_claim_prefix>:environment:<env>:job_workflow_ref:19CWI/my-portfolio/.github/workflows/<file>@refs/heads/main`.
  `<sub_claim_prefix>` is read from `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub`,
  never typed by hand. The in-place purge keeps the repo ID, so the prefix doesn't change.
- Toolkit role names: `portfolio-${Qualifier}-gh-frontend`, `-gh-backend`, `-gh-infra-plan`,
  `-gh-infra-execute`, `-gh-tf-plan` and `-gh-tf-apply`. Their trust always uses `StringEquals` on
  `aud` = `sts.amazonaws.com` and on the full `sub`. No `StringLike` exception (Decision 2).
- Environments: `prod` (reviewer `19CWI`, `prevent_self_review: false` because there's one
  maintainer, deployment branch `main` only), `prod-plan` (no reviewers, `main` only), `cloudflare`
  (reviewer `19CWI`, `main` only) and `cloudflare-plan` (no reviewers, `main` only).
- Cache-Control stays as it is today. `static/*` gets `public, max-age=31536000, immutable`.
  Everything else outside `assets/` gets `public, max-age=0, must-revalidate`. `assets/*` is never
  written or deleted by CD.
- The backend smoke test sends a body-less signed-URL-shaped event (`body: "{}"`) to the new
  **version** and expects HTTP 400 (validation), which stores nothing and sends no email.
- Artifact retention (Q5 as amended by Decision 7): 7 days for operator `deploy.yml` runs (through
  `release-build.yml`), 1 day for CD artifacts.
- No email address, AWS account ID or Cloudflare account ID or site tag is ever written into the
  repo or this plan. Cloudflare identifiers are GitHub environment variables (Decision 8).
- The AWS account ID never appears in a log, job summary or plaintext artifact (Decision 17): it's
  the secret `PORTFOLIO_AWS_ACCOUNT`, every `configure-aws-credentials` step sets
  `mask-aws-account-id: true`, reusable calls pass the secret explicitly, and every artifact that
  holds an assembly or change-set data is age-encrypted (`vars.PORTFOLIO_RELEASE_AGE_RECIPIENT`;
  decrypting jobs read `secrets.PORTFOLIO_PIPELINE_AGE_IDENTITY` from `prod-plan` or `prod`). Each
  new workflow's first run is scanned for the ID (count only, expected 0).
- Full gate before every commit: `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`. Baselines
  on 2026-12-04: `test:tools` 124, infra 107, frontend 148, backend 22. The tests occasionally time
  out under parallel load; rerun once before calling anything a failure.
- `infra/test/flag-decisions.ts` stays unchanged. **One exception (G1, 2026-12-09):** G1 removes
  the BucketDeployment provider, so its two `CustomCDKBucketDeployment…` paths leave
  `EXPECTED_CHANGES['partition-literals']`; nothing else changes. The
  `@aws-cdk/aws-lambda:useCdkManagedLogGroup` rejection reason still names the BucketDeployment
  function and went stale with G1; re-deciding that flag is separate work.
- Changing a frontend build variable (`VITE_SITE_URL`, `VITE_CF_ANALYTICS_TOKEN`) triggers no
  workflow. After changing one, dispatch `gh workflow run cd-infra.yml --ref main`. The build may
  change the CSP, and I1b's same-commit digest rule keeps the frontend pending until the new
  build is live (fifth review, finding 2).

### Ordering

1. **Part A, then B.** A2b (account ID masked, artifact encrypted) merges before A3 Step 0. The purge (G1), A4b's residual-exposure report, the owner's Decision 12
   choice, and publication (G2) precede everything that needs environments or rulesets
   (free only for public repos) and everything whose logs must be safe to publish.
2. **Part C and K1/K2** need no credentials. They can land before or after publication. C3 needs B2.
3. **Part D and E** follow C (they report into `CI result`).
4. **Part F** needs B4 (subject template) and A6. F1 includes K3, so one G4 toolkit update deploys
   all GitHub and Terraform roles and the state bucket. F4 proves the trust boundary before any CD.
5. **Part G** needs F4 and starts only after the CSP plan's Part C (enforce; G3
   passed on 2026-12-08) (Decision 9). G4 (drop the BucketDeployment permissions) precedes H1 where possible,
   to free inline-policy space.
6. **Part H** needs F4 and G2b (the freshness guard). Its first backend-bearing release records the post-H1 change-set shape as
   an I1 fixture.
7. **Part I** needs G and H (it chains `cd-frontend` and `cd-backend`).
8. **K3 ships with F1** in the one G4 toolkit update, which precedes F4 (seventh review). **K4–K6**
   need F4. K6 (G5) needs G2, B4-style `cloudflare`/`cloudflare-plan` environments and
   the token-scope check from Decision 9. K is independent of G, H and I.
9. **Part J** closes out last.

## Review Focus

1. **A required check that is never reported.** If the ruleset requires a context no job emits
   (renamed job, a workflow skipped by `paths:`), every PR shows "Expected — Waiting" forever. CI has
   no `paths:` filter, and `summary` uses `if: always()`. C2 tests both, and C3 switches the ruleset
   only after a PR has reported `CI result`.
2. **A purged history that still leaks, or changed more than Q2.** A3 reruns gitleaks and the A1
   greps on the purged mirror (zero private addresses), and diffs every changed commit's tree to
   prove only Q2's strings and `.pnpm-store/` changed, before G1. A4b records what GitHub still
   serves, and old clones are retired so none can push the old history back.
3. **A release executed without the freeze.** Infra CD's execute job runs `release:verify` with the
   freeze required (Decision 14), and no pipeline role can update `PortfolioToolkit`. I4's tests
   pin both.
4. **An OIDC trust broader than intended.** A `StringLike`, a missing `job_workflow_ref` or a
   name-only subject would let another workflow or branch deploy. F1's tests pin exact `StringEquals`
   subjects per role, and F4 proves that a PR branch is denied.
5. **CD overwriting media.** A `--delete` sync at the bucket root would remove `assets/*`. G2's tests
   assert that no root-level command carries `--delete` and that every shell sync excludes
   `assets/*`. F1 adds an explicit deny on `assets/*` to the frontend role.
6. **A route or CSP change without an infra deploy.** A new page would serve the SPA shell, and a
   changed inline script or beacon would be blocked by the enforcing CSP. G2's guards refuse the
   upload when `dist` has a route the live `<stack>-spa-rewrite` function lacks, or when the live CSP
   doesn't cover `dist`. `cd-infra` chains `cd-frontend` after such a change.
7. **An infra guard that always trips, or never does.** I1's tests use the recorded 11-row
   contact-code shape (must be clean) and one fixture per tripping rule.
8. **Terraform output leaking in public logs.** K4/K5 never print plan JSON, never upload plan files,
   never set `TF_LOG`, and pass the Cloudflare token only at step level.

## Error-resolution protocol (every operator step)

When a command fails or its output differs from **Expected**:

1. **Stop.** Run nothing else, and don't retry with different flags.
2. **Paste the full output** (command, exit code, and stderr). Redact only email addresses and
   credentials, never ARNs or error codes.
3. **The agent classifies the failure** before suggesting anything, using
   superpowers:systematic-debugging (read the error, form one hypothesis, find evidence, then fix):

| Signature                                                                                 | Usual cause                                                                                                | First diagnostic (read-only)                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gh: ... (HTTP 403)` "Upgrade to GitHub Pro or make this repository public"               | Feature needs a public repo                                                                                | `gh api repos/19CWI/my-portfolio --jq .visibility`                                                                                                                                                                                                   |
| `HTTP 404` on `gh api`                                                                    | Wrong owner/repo/env name, or the token lacks `repo`/`admin:repo_hook` scope                               | `gh auth status`, `gh api repos/19CWI/my-portfolio --jq .full_name`                                                                                                                                                                                  |
| `HTTP 422` "Validation Failed"                                                            | JSON body shape (rulesets, environments)                                                                   | Re-read the `errors[]` array in the response; compare with the body in this plan                                                                                                                                                                     |
| `Not authorized to perform sts:AssumeRoleWithWebIdentity`                                 | `sub`/`aud` mismatch: wrong environment, workflow file, ref, missing customization, or a name-only subject | `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub`; `aws iam get-role --role-name <role> --profile admin --query Role.AssumeRolePolicyDocument`. If still unclear, F4's claim probe.                                                   |
| `... is not authorized to perform: sts:TagSession`                                        | Chained `configure-aws-credentials` step without `role-skip-session-tagging: true`                         | Inspect the failing step's inputs                                                                                                                                                                                                                    |
| `cdk-portfolio-cfn-exec-role ... is not authorized to perform ...`                        | Execution policy missing a handler permission                                                              | `aws cloudformation describe-type --type RESOURCE --type-name <type> --profile admin --query Schema` (handler permissions), then add with a test                                                                                                     |
| `portfolio-portfolio-gh-*` / `-prepare-` / `-execute-` `is not authorized to perform ...` | Toolkit role policy gap                                                                                    | Same, against `toolkit.mjs`; then the toolkit review flow                                                                                                                                                                                            |
| Toolkit render over 51,200 bytes, or `write_inline_toolkit` refuses                       | Toolkit grew past the inline limit                                                                         | `node.exe -e` over the render: byte length per resource; move a policy body to a managed policy or trim before deploying                                                                                                                             |
| Execute job: `The asset freeze is not in effect: ...`                                     | The owner approved `prod` before the toolkit freeze completed, or reopened too early                       | `aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --query "Stacks[0].Parameters[?ParameterKey=='FreezeAssets']"`; freeze with the toolkit review flow, then re-run the execute job (never verify without the freeze) |
| Plan job: `Change-set guard tripped: ...`                                                 | Removal/replacement/IAM/SES change with a `Static` detail (expected for some releases)                     | Read the listed logical IDs in the step summary; compare with the task's "expected change set"                                                                                                                                                       |
| `cd-frontend`: `The live CSP doesn't cover this build` or `infra deploy` route message    | Inline script, beacon or route changed without an infra release                                            | `curl -sI https://iwamototech.ca/about \| node.exe scripts/csp-coverage.mjs frontend/dist -` locally; dispatch `cd-infra`, which chains `cd-frontend`                                                                                                |
| PR shows required check "Expected — Waiting for status to be reported"                    | Ruleset context ≠ job `name:`, or workflow didn't run                                                      | `gh api repos/19CWI/my-portfolio/commits/<head-sha>/check-runs --jq '.check_runs[].name'` vs `gh api repos/19CWI/my-portfolio/rulesets/<id> --jq '.rules'`                                                                                           |
| `Resource not accessible by integration` / `permission denied` in a workflow              | Missing job-level `permissions:` (e.g. `id-token: write`, `actions: read` for artifacts)                   | Workflow file `permissions:` blocks; the run's "Set up job › GITHUB_TOKEN Permissions" log section                                                                                                                                                   |
| `ResourceConflictException ... update is in progress` (Lambda)                            | Infra stack update and backend CD overlapping                                                              | `aws lambda get-function-configuration --function-name <fn> --query LastUpdateStatus --profile admin`; rerun after `Successful`                                                                                                                      |
| Terraform `Error acquiring the state lock` / `AccessDenied` on `.tflock`                  | Another run holds the lock, or a plan ran without `-lock=false`                                            | Read the lock file's `Who` with `aws s3 cp s3://<state bucket>/cloudflare/terraform.tfstate.tflock - --profile admin`; never `force-unlock` without G5                                                                                               |
| Cloudflare `Authentication error (10000)` / `403`                                         | Token scope, expiry or account mismatch                                                                    | The token's permissions and expiry in the Cloudflare dashboard; `gh variable list --env cloudflare` (names only)                                                                                                                                     |

4. **The agent proposes one fix** with its evidence. The operator approves it before anything
   changes.
5. **Never** force-push, rewrite history, delete a branch or repo, flip visibility, or relax a trust
   policy except at the gates below.

## Irreversible-action gates

Each gate needs the operator to type the gate line (for example `APPROVE G1`) in the session. The
agent never runs gated commands itself.

| Gate | Action                                                                                                                                                                                                                                                               | Precondition                                                                                                                                                |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1   | Force-push the purged refs (`git push --atomic` with explicit refspecs and a lease per ref), with protection lifted and restored, delete the runs and artifacts A1 found with addresses, delete stale remote branches, and retire every pre-purge clone and worktree | A3 Steps 5 and 6 clean on a mirror built after A3 Step 0; A4 Step 1 shows the remote unchanged; the owner's go                                              |
| G2   | Make the repo public                                                                                                                                                                                                                                                 | A4b report written and Decision 12's residual-exposure choice recorded; A5 Step 3 finds no old ID; if Support was chosen, every sampled old SHA returns 404 |
| G3   | Delete anything not covered by G1: stale local tracking refs (`git fetch --prune` is safe and not gated), local branches, the `<checkout>.pre-purge` copy                                                                                                            | Each deletion listed by name                                                                                                                                |
| G4   | Relax H-01: redeploy `PortfolioToolkit` with `GitHubSubjectPrefix` set and `TerraformState=true` (F3). The asset freeze is not relaxed (Decision 14)                                                                                                                 | F1/F2/K3 tests pass; operator read the generated trust policies                                                                                             |
| G5   | Terraform state writes: the first `apply` (K6, import only), any `apply` dispatched with `allow-destroy`, and any `terraform force-unlock`                                                                                                                           | K6 Steps 1–4 as expected; the plan's change list read by the operator                                                                                       |

## Agent validation (no credentials unless marked)

| Check                                  | Command                                                                                                                                                     | Expected                                               |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Full gate                              | `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`                                                                                                   | exit 0                                                 |
| Tool and workflow tests                | `pnpm test:tools`                                                                                                                                           | all pass (124 + tests added by the plan)               |
| Infra tests                            | `pnpm --filter @portfolio/infra test`                                                                                                                       | all pass (107 + tests added by the plan)               |
| Workflow lint                          | `actionlint` (A1 Step 1 fetches the binary into the scratchpad)                                                                                             | no output, exit 0                                      |
| Secret scan                            | `gitleaks git --log-opts="--all" --redact --no-banner -f json -r <scratch>/gitleaks.json <repo>`                                                            | `no leaks found`, or only the beacon-token fingerprint |
| Settings read-back (`gh` auth, no AWS) | the `gh api` GETs listed in each part                                                                                                                       | as stated per step                                     |
| Synth diff (no AWS)                    | `pnpm --filter @portfolio/infra synth:check`, then list `Resources` types from `infra/cdk.check.out/PortfolioStack.template.json` and compare with `main`'s | matches the task's "expected change set"               |
| Toolkit size (no AWS)                  | `node.exe --input-type=module -e "import {toolkit} from './infra/bootstrap/toolkit.mjs'; console.log(Buffer.byteLength(JSON.stringify(toolkit)))"`          | ≤ 51,200; record the number in the PR                  |
| Terraform (no credentials)             | `terraform -chdir=terraform fmt -check -recursive`, `init -backend=false -lockfile=readonly`, `validate`, `tflint --chdir=terraform`                        | silent, exit 0                                         |

---

## Part A — History review and in-place purge (#7)

Decisions 12 and 13: this repository is rewritten in place and later made public. Nothing is
renamed, archived or recreated, and there's no GitHub Support request for now. The rewrite fixes
`main`, branches and tags. It can't touch the read-only `refs/pull/*`, PR diffs, or commits GitHub
still serves by SHA (including the 16 orphaned commits). A4b records that residual exposure, and the
owner decides on it before G2.

### Task A1 (agent, read-only): scan every published candidate and record locations

- [ ] **Step 1: Fetch the tools into the scratchpad** (no install into the repo).
      `gh release download -R gitleaks/gitleaks --pattern '*windows_x64.zip' --pattern '*checksums.txt' -D <scratch>/gitleaks`,
      verify the zip's SHA-256 against the checksums file, then unzip. Do the same for
      `rhysd/actionlint` (`*windows_amd64.zip`, `*checksums.txt`). If Docker Desktop is running, `docker run --rm -v <repo>:/repo zricethezav/gitleaks:<pinned tag> git /repo ...`
      is an equivalent alternative.
- [ ] **Step 2: Run gitleaks over all local refs:** `gitleaks git --log-opts="--all" --redact --no-banner -f json -r <scratch>/gitleaks.json .`
      Expected: `no leaks found`, or only the beacon site token (see History findings). Any
      finding: record file, commit, rule ID and fingerprint only.
- [ ] **Step 3: Rerun the personal-data greps** from the 2026-12-02 findings (emails by domain,
      12-digit numbers, `Z…` zone IDs, phone/postal patterns, `C:\Users\`, 32-hex strings). Pipe
      through `sed` so values are masked, and print `commit:path:line` only. Expected: the three
      addresses and the paths listed in History findings, the expected public beacon token, and
      nothing new. Replace the History findings counts (commits, PR refs, branches) with today's.
- [ ] **Step 4: Rescan the orphaned chain** through `gh api repos/19CWI/my-portfolio/commits/<sha> --jq '.files[].patch'`
      for each of the 13 SHAs, with the same masked greps. This is evidence for A4b and Decision 12:
      the purge can't remove them.
- [ ] **Step 5: Scan workflow run logs and artifacts** for the three addresses, read-only.
      `gh run list -R 19CWI/my-portfolio --limit 1000 --json databaseId,workflowName,createdAt`, then
      for each run `gh run view <id> -R 19CWI/my-portfolio --log` piped through the masked email grep
      (print `run-id:count` only). List artifacts with
      `gh api repos/19CWI/my-portfolio/actions/artifacts --paginate --jq '.artifacts[] | {id,name,expired,created_at}'`.
      Download each unexpired artifact into `<scratch>/artifacts/<id>/` and run the same masked grep.
      If the agent's `gh` token can't read logs, these become operator commands with the same
      output shape. Record the run and artifact IDs with hits; A4 Step 5 deletes exactly those.
- [ ] **Step 6: List what the force-push must account for:** - `gh pr list -R 19CWI/my-portfolio --state open --json number,headRefName`; - `git ls-remote origin` (every `refs/heads/*` other than `main`, for example
      `worktree-*` branches pushed from `.claude/worktrees`, and every `refs/tags/*`); - `git ls-remote origin 'refs/pull/*'` (the PR refs count; 17 expected on 2026-12-04); - `git worktree list` in the root checkout.
      Each stale remote branch is either merged into `main` (`git merge-base --is-ancestor`) or
      listed for the owner.
- [ ] **Step 7: Report** a table of finding, commits, paths, runs, artifacts, branches and
      proposed handling to the operator, with no values. The operator confirms the A4 deletion list.

### Task A2 (operator, read-only): confirm nothing needs rotation

- [x] **Step 1:** `gh secret list -R 19CWI/my-portfolio` and `gh secret list -R 19CWI/my-portfolio --env prod`.
      Expected: no credential. Since A2b, the identifiers it added are expected.
- [x] **Step 2:** `aws iam list-open-id-connect-providers --profile admin --output json`. Paste the
      output. If `token.actions.githubusercontent.com` exists, also run
      `aws iam list-roles --profile admin --query "Roles[?contains(to_string(AssumeRolePolicyDocument), 'token.actions.githubusercontent.com')].RoleName"`.
      Expected: no role trusts it (the old `PortfolioGithubOidcStack` was deleted on 2026-12-01). F3
      needs the answer to set `CreateGitHubOidcProvider`.
- [x] **Step 3:** Confirm out loud that no AWS access key was ever exported to `.env` in a commit.
      The agent's scan shows none, and `.env` was never tracked (`git log --all -- .env` is empty).
      No rotation is needed unless Step 1 or 2 shows otherwise. The three addresses are personal
      data that can't be rotated, which is why the history is rewritten.

**Result (2026-12-08, owner): nothing needs rotation.**

- Repository secrets: only `PORTFOLIO_AWS_ACCOUNT`. The `prod` environment: `HOSTED_ZONE_ID` and
  `PORTFOLIO_AWS_ACCOUNT`. Both are identifiers (Decision 17), and no credential is stored.
- `OpenIDConnectProviderList` is empty, so no role can trust GitHub Actions. **F3 sets
  `CreateGitHubOidcProvider=true`.**
- The owner confirmed that `.env` was never committed.

### Task A2b (agent + operator): keep the AWS account ID out of logs and artifacts (Decision 17)

Merges before A3 Step 0, so the purge carries it and no later run prints the ID.

**Files:** `.github/workflows/deploy.yml`, `scripts/deploy-workflow.test.mjs`, `README.md`
(Releasing step 1, and the variables paragraph that says the workflows use no secrets).

- [ ] **Step 0 (operator): key and secrets.**
  - Install age locally (a release binary checked against its published checksum, or `winget install FiloSottile.age`).
  - Run `age-keygen -o ~/portfolio-releases/release-age-identity.txt`, outside the repo. Back the
    identity up offline: without it, no release artifact can be decrypted.
  - `gh variable set PORTFOLIO_RELEASE_AGE_RECIPIENT -R 19CWI/my-portfolio` with the printed
    public key. A recipient is public, so it's a variable.
  - `gh secret set PORTFOLIO_AWS_ACCOUNT -R 19CWI/my-portfolio` (it prompts; the value is never on
    a command line). Do the same for `PORTFOLIO_VALIDATION_AWS_ACCOUNT` only if a validation account
    is in use (A1: it isn't set today).
  - Keep the old `PORTFOLIO_AWS_ACCOUNT` variable until Step 5.
- [ ] **Step 1: Failing tests** in `scripts/deploy-workflow.test.mjs`:
  - `deploy.yml`'s only `secrets.` references are `secrets.PORTFOLIO_AWS_ACCOUNT` and
    `secrets.PORTFOLIO_VALIDATION_AWS_ACCOUNT`. No workflow under `.github/workflows/` mentions
    `vars.PORTFOLIO_AWS_ACCOUNT` or `vars.PORTFOLIO_VALIDATION_AWS_ACCOUNT`. The existing
    assertions (no `id-token`, no `configure-aws-credentials`, no `environment:`) stay.
  - After `release-assembly.mjs create`, an encrypt step fails when
    `vars.PORTFOLIO_RELEASE_AGE_RECIPIENT` is empty, and writes `release.tar.age` with `age -R`.
    The upload step's `path` is that one file; `release/` is never uploaded in plaintext.
  - The age install is pinned: an Ubuntu archive package at a fixed version, or a release binary
    checked against a SHA-256 written in the workflow. The test asserts whichever is chosen.
  - The `Assembly SHA-256:` line is still printed (it fingerprints the plaintext assembly, which
    holds no account ID in its hash).
- [ ] **Step 2: Implement.** Switch both account lines in `deploy.yml` to `secrets.`; add the
      install and encrypt steps (`tar -C release -cf - . | age -R <recipient file> -o release.tar.age`).
      Update the error message to say "secret".
- [ ] **Step 3: README.** Releasing step 1 downloads `release.tar.age`, then
      `age -d -i ~/portfolio-releases/release-age-identity.txt -o "$release_dir.tar" "$release_dir/release.tar.age"`,
      extracts it into `$release_dir`, and deletes the `.age` and `.tar` files. `release:prepare`
      then runs unchanged and checks the assembly SHA-256. The variables paragraph lists
      `PORTFOLIO_AWS_ACCOUNT` as the one repository secret, because logs mask secrets and not
      variables. `PORTFOLIO_RELEASE_AGE_RECIPIENT` joins the variables.
- [ ] **Step 4:** Full gate, commit `ci(release): mask the account ID and encrypt the release artifact`,
      PR, merge (before A3 Step 0).
- [ ] **Step 5 (operator + agent): verification run.** Run
      `gh workflow run deploy.yml --ref main -f target=production -f expire-messages=true`. The
      build job has no AWS access, so this only builds.
  - **Agent:** count the account ID in the run's log, expecting 0, with `***` where the step
    headers showed it. Then download the artifact, expecting exactly one file, `release.tar.age`,
    with 0 plaintext occurrences.
  - **Operator:** decrypt and extract it with the README commands, and confirm the release
    directory appears (`manifest.json` among the files). `release-assembly.mjs` has only `create`;
    the SHA-256 check against the logged value runs in the next real `release:prepare`.
  - Then delete the variable: `gh variable delete PORTFOLIO_AWS_ACCOUNT -R 19CWI/my-portfolio`.
    The run and its artifact can stay, since they're masked and encrypted.
- [ ] **Known failure modes:**
  - A step header still showing the ID means a job read the variable rather than the secret.
  - `age: error: no identity matched` means the identity file doesn't match the variable's recipient.

### Task A3 (agent, local only): build the purged mirror and prove it clean

**Files:** none in the repo. Everything lives in `<scratch>/purge/`.

- [ ] **Step 0 (operator): freeze the remote before the final mirror** (review finding 1). Merge
      or close every PR from A1 Step 6; `gh pr list -R 19CWI/my-portfolio --state open` must be
      empty. Nobody merges, pushes or opens a PR from now until A4 is done. Then record the remote
      state: `git ls-remote origin 'refs/heads/*' 'refs/tags/*' > <scratch>/purge/remote-before.txt`.
      A mirror built before this step is a rehearsal only and is never pushed.
- [ ] **Step 1:** `python -m pip install --user "git-filter-repo>=2.47"`, then
      `git filter-repo --version`. `--sensitive-data-removal` needs 2.47 or later.
- [ ] **Step 2:** `git clone --mirror https://github.com/19CWI/my-portfolio.git <scratch>/purge/repo.git`.
      The mirror includes `refs/pull/*`, so `changed-refs` can count affected PRs. GitHub's guide
      shows a normal clone; the mirror is deliberate here, for the count. (It is **not** pushed
      with `--mirror`; see A4 Step 3.)
      The operator writes `<scratch>/purge/replacements.txt` (outside the repo) with five lines of
      the form `<real address>==><placeholder from Q2 or Decision 15>`, plus one line
      `<account ID>==><account>` as a guard (Decision 17; A1 found 0 occurrences, so it should change
      nothing). The agent never reads or prints this file's
      values.
- [ ] **Step 2b (agent): pointer replacements for every version of every file** (re-review
      finding 2). A cleanup commit after the rewrite would fix only the latest files; earlier
      versions on `main` would still cite commits that hold the addresses. So the rewrite removes
      the pointers too.
  1. Rehearse Step 3 (addresses only) on a throwaway copy of the mirror. Its `filter-repo/commit-map`
     rows whose IDs differ are the **changed commits**.
  2. Collect the pointer IDs: the 16 orphaned-chain SHAs and the PR-head SHAs from A1, plus every
     changed commit's old ID that appears, abbreviated or full, in any blob of
     `refs/heads/*` or `refs/tags/*` (`git grep -I -o -E '\b[0-9a-f]{7,40}\b' $(git rev-list --branches --tags)`,
     matched against the changed commits by prefix).
  3. Write `<scratch>/purge/pointers.txt`, one `regex:` line per ID, matching the shortest cited
     prefix at a word boundary (`regex:\b<prefix>[0-9a-f]{0,<40 − prefix length>}\b==><marker>`),
     with markers `<orphaned commit>`, `<PR head>` or `<pre-purge commit>`. These IDs aren't
     personal data, so the agent writes and checks this file. Keep the old→marker list in the
     private operator folder: A5 needs it.
  4. The operator appends it (`cat pointers.txt >> replacements.txt`). The agent still never opens
     `replacements.txt`.
  5. **Messages** (third review, finding 4). Scan commit messages
     (`git log --branches --tags --format=%B`) and annotated tag messages
     (`git for-each-ref refs/tags --format='%(contents)'`) with the same pattern. `filter-repo`
     remaps old IDs of changed commits in messages to their new IDs on its own. It can't remap an
     ID that has no new commit, such as an orphaned commit or a PR head that isn't on any
     published ref. So write `<scratch>/purge/message-pointers.txt` with the same `regex:` lines,
     but only for IDs that aren't in the rehearsal's commit map (orphaned, PR-head, and any other
     unmapped ID found in a message).
- [ ] **Step 3:** In the mirror run
      `git filter-repo --sensitive-data-removal --replace-text ../replacements.txt --replace-message ../message-pointers.txt --invert-paths --path .pnpm-store/`.
      Save the full output to `<scratch>/purge/filter-repo.log`. `--replace-message` applies to
      commit and annotated tag messages. Mapped IDs in messages are rewritten to their new IDs by
      `filter-repo`'s own remapping.
- [ ] **Step 4: Record the Support inputs** (needed only if the owner later chooses Support): - the `NOTE: First Changed Commit(s)` line from `filter-repo.log`; - `grep -c '^refs/pull/.*/head$' filter-repo/changed-refs` (inside the mirror's git dir), and
      the list without `-c`; - any `NOTE: There were LFS Objects Orphaned` line (none expected).
      If the PR count is higher than A1 Step 6's PR refs, discard the mirror and stop.
- [ ] **Step 5: Prove it clean.** Run gitleaks over all refs of the mirror
      (`gitleaks git --log-opts="--all" --redact --no-banner -f json -r <scratch>/purge/gitleaks.json <scratch>/purge/repo.git`).
      Expected: exactly Decision 16's six hits (rule, path and line). Then the masked greps:
      zero addresses in address form (a local part before `@gmail.com` or `@iwamototech.ca`; prose
      that names only the domain, such as "the two `@gmail.com` addresses", is expected), and zero occurrences of the account ID
      (read from the private scratch file A1 left, never printed), on `git grep -I -e … $(git rev-list --all)`,
      and no `.pnpm-store` path in `git log --all --name-only`. Then the pointer scan over everything
      to be published: blobs of `git rev-list --branches --tags`, commit messages
      (`git log --branches --tags --format=%B`) and annotated tag messages
      (`git for-each-ref refs/tags --format='%(contents)'`). Expected: zero hits for every ID in
      Step 2b's list and for every old ID whose commit-map row changed or was removed (new ID differs,
      or is all zeros), abbreviated or full. Unchanged rows (the 14 commits Step 7 expects to map
      to themselves) are excluded: those IDs stay valid and are cited on purpose (fourth review,
      finding 2).
- [ ] **Step 6: Prove only the intended strings changed.** For every old → new pair in
      `filter-repo/commit-map` where the IDs differ, compare the trees:
      `git diff --name-status <old> <new>` in a scratch clone that has both (fetch the old mirror
      into it as a second remote). Expected: every changed path is either under `.pnpm-store/`
      (deleted) or a file whose diff (`git diff -U0 <old> <new> -- <path>`) changes only lines that
      held one of the five addresses (now its placeholder) or a Step 2b pointer (now its
      marker). Print `path:changed-line-count` only, never line content. Any other difference means
      stop.
- [ ] **Step 7: Record the commit map.** Confirm that `acac00a` through `329b1c9` (the 14 commits
      before `d42b710`) map to themselves. Write the old→new table, abbreviated to 7 hex, for every
      SHA cited in `docs/` (find them with the backtick-delimited 7–40-hex pattern) to
      `<scratch>/purge/sha-map.md`, and copy it to the private operator folder
      `~/portfolio-releases/publication-cicd/` (never committed). A5 uses it.
- [ ] **Step 8:** Delete `replacements.txt` (`rm`), and confirm it's gone. Keep the mirror and
      `filter-repo/` until A4b is done.

### Task A4 (operator, **GATE G1**): force-push the purged history

Precondition: A3 clean (Steps 5 and 6), the mirror built after A3 Step 0, and the owner's go,
typed as `APPROVE G1`.

- [ ] **Step 1: The remote hasn't moved since the mirror was built.**
      `gh pr list -R 19CWI/my-portfolio --state open` must be empty, and
      `git ls-remote origin 'refs/heads/*' 'refs/tags/*' | diff <scratch>/purge/remote-before.txt -`
      must print nothing. Any difference (a merge, a push, a new tag) means **stop**: discard the
      mirror and repeat A3 from Step 0. The push in Step 3 also carries a lease on every ref it
      touches, so a change in the seconds between this check and the push is rejected rather than
      overwritten.
- [ ] **Step 2: Lift protection, if any.** `gh api repos/19CWI/my-portfolio/rulesets` and
      `gh api repos/19CWI/my-portfolio/branches/main/protection`. Before publication there are none
      (rulesets return 403 on a private free repo). If any exist, record their JSON in the scratchpad
      and disable them.
- [ ] **Step 3: Push with explicit refspecs, a lease per ref, atomically** (re-review finding 1).
      `--mirror` ignores `--force-with-lease`: in a disposable repo on 2026-12-05,
      `push --mirror --force-with-lease=refs/heads/main:<snapshot>` exited 0 and overwrote a commit
      that landed after the snapshot. The same push with an explicit refspec and `--atomic` was
      rejected with `stale info`, and succeeded with the correct lease.
  - The agent generates `<scratch>/purge/push-args.txt` from `remote-before.txt`, and the operator
    reads it before pushing. For every `<old-sha> <ref>` line (`refs/heads/*` and `refs/tags/*`
    only; `refs/pull/*` is never in it):
    - a kept ref gets `--force-with-lease=<ref>:<old-sha>` and the refspec `<ref>:<ref>`;
    - a stale branch confirmed in A1 Step 7 gets `--force-with-lease=<ref>:<old-sha>` and the
      refspec `:<ref>` (deleted in the same atomic push; this replaces the old separate
      deletion step).

    A branch or tag in the mirror that isn't in `remote-before.txt` means stop.

  - `git -C <scratch>/purge/repo.git -c remote.origin.mirror=false push --atomic --porcelain origin $(cat <scratch>/purge/push-args.txt)`.
    The override matters. `git clone --mirror` sets `remote.origin.mirror=true`, and
    `filter-repo` keeps it. Without the override, git fails with
    `fatal: --mirror can't be combined with refspecs` (third review, finding 1; reproduced
    2026-12-05). The agent also rehearses the exact command, override included, against a
    disposable bare copy of `remote-before.txt`'s state, and checks two things: a stale lease
    rejects both an update and a deletion, and the correct leases succeed.
  - Expected: every line is `+` (forced), `-` (deleted) or `=` (unchanged), and the command ends in
    `Done`. Any `stale info` means the remote moved; the atomic push changed nothing. Stop and go
    back to A3 Step 0. `protected branch hook declined` means a protection is still active: lift
    it (Step 2) and push again.
- [ ] **Step 4: Restore** any protection recorded in Step 2.
- [ ] **Step 5: Delete exposed runs and artifacts.** A1 found no run or artifact with an owner
      address. It found the AWS account ID in the logs and artifacts of 12 `deploy.yml` runs
      (Decision 17): `46749310270`, `46754608378`, `46760107512`, `46801343344`, `47161780758`,
      `47178334617`, `47180320352`, `47205574546`, `47239934053`, `47267575938`, `47417222734` and
      `47429787494`.
  1. The agent rescans every run created since A1 the same way (log, and artifacts with nested
     zips, against the private scratch value; print `run-id:count` only). Any hit is added to the
     list. A2b's verification run must show 0.
  2. `gh run delete <id> -R 19CWI/my-portfolio` for each listed run. Deleting a run deletes its
     logs and artifacts.
  3. Confirm: `gh api repos/19CWI/my-portfolio/actions/runs/<id>` returns HTTP 404 for each, and
     `gh api repos/19CWI/my-portfolio/actions/artifacts --paginate --jq '.artifacts[] | select(.name | startswith("portfolio-assembly-")) | .id'`
     lists only encrypted artifacts from after A2b.
- [ ] **Step 6:** Removed. Stale branches are deleted inside Step 3's atomic push.
- [ ] **Step 7: Retire every old clone.** Every existing clone and worktree holds the old history
      and must never push again: a single merge or push can reintroduce it. - In the root checkout, list `git worktree list`. For **each** worktree, and for the root
      checkout itself, back up everything that isn't on the remote, into
      `~/portfolio-releases/publication-cicd/backup/<name>/` (outside the repo, durable):
      branch commits (`git -C <wt> format-patch origin/main..HEAD -o …/commits/`), staged and
      unstaged changes (`git -C <wt> diff --binary HEAD > …/worktree.patch`), and untracked files
      (`git -C <wt> ls-files --others --exclude-standard -z | xargs -0 cp --parents -t …/untracked/`,
      which also covers files like `TODO.md` edits and `output.txt`). Confirm each backup by
      listing it: `git -C <wt> status --porcelain` entries must all appear in it. Only then
      `git worktree remove --force <path>` and `git worktree prune`. - Move the root checkout aside (`<checkout>.pre-purge`, kept read-only until A4b is done). Then
      `git clone https://github.com/19CWI/my-portfolio.git <checkout>`, copy the local-only files
      (`.env`, `assets/publish.json`, `.claude/settings.local.json`), and recreate the needed
      worktrees from the new `main`. - Reapply saved commits with `git am` (onto the new history, never merged), then
      `git apply` the `worktree.patch` and copy back the untracked files. - Delete `<checkout>.pre-purge` after A4b (it's a local deletion; list it under G3).

**Agent validation after G1:** `git ls-remote origin` shows `HEAD`, `refs/heads/main`, any kept
branches, and the unchanged `refs/pull/*`. `refs/heads/main` equals the mirror's `main`. A fresh
clone scanned with gitleaks: exactly Decision 16's six hits.

**Known failure modes:** `remote rejected … (protected branch hook declined)` means Step 2 missed a
protection. `stale info` means the remote moved after the snapshot. A later `git push` from any pre-purge
clone reintroduces the history: Step 7 exists to make that impossible.

### Task A4b (agent, read-only): verify the live state and record residual exposure

- [ ] **Step 1: Old SHAs.** For a sample of old IDs (three changed pre-purge commits from the commit
      map, and three of the 16 orphaned commits), run
      `gh api repos/19CWI/my-portfolio/commits/<old-sha> --jq '.sha'`. Expected: still reachable
      (HTTP 200). This is why Decision 12 exists. Record each result.
- [ ] **Step 2: New `main` is clean.** A fresh clone plus gitleaks and the masked greps: no address
      and no gitleaks hit beyond Decision 16's six. Once code search indexes the push,
      also `gh search code --repo 19CWI/my-portfolio '@gmail.com'`, and check that every match is
      domain-only prose, not an address (count only).
- [ ] **Step 3: PR diffs.** For each PR,
      `gh api repos/19CWI/my-portfolio/pulls/<n>/files --jq '.[].patch'` through the masked grep.
      Record how many PRs still show an address (expected: those whose commits predate
      `4273b17`).
- [ ] **Step 4: Count the pointers.** Every pre-purge workflow run shows its old `head_sha` in the
      public Actions history. Count them (`gh run list --limit 1000 --json headSha` against the
      commit map's old IDs), count only.
- [ ] **Step 5: Write the report in two parts** (review finding 2: SHA-level evidence would be a
      lookup list for the commits that still hold the addresses):
  - **Private** (`~/portfolio-releases/publication-cicd/residual-exposure.md`, never committed):
    the sampled SHAs and their HTTP results, the PR numbers with address hits, the run IDs with old
    `head_sha`, and A3 Step 4's Support inputs.
  - **In this plan**, under "Residual exposure": aggregates only. The number of old commits still
    served, the PR-diff count, the PR refs count, the run count from Step 4, the clean-`main`
    evidence, and the data type (personal email addresses). No SHA, PR number or run ID.
  - Options for the owner: request Support, accept, accept and delete the pre-purge runs (removes
    the Step 4 pointers; the run IDs cited in plans then 404), or keep the repo private
    (Decision 12). The owner records the decision before G2.

### Task A5 (agent): re-point SHA references in docs

**Files:** `docs/**/*.md` and `README.md`, wherever a cited SHA is at or after the first changed
commit. The repo name and `PORTFOLIO_REPOSITORY` don't change (Decision 13).

A3 Step 2b already replaced every pointer, in every version, with a marker. This task restores
useful IDs in the **current** files only, pointing at the new commits.

- [ ] **Step 1:** List the current files that hold a `<pre-purge commit>`, `<orphaned commit>` or
      `<PR head>` marker.
- [ ] **Step 2: No old ID is published, whatever Decision 12 says** (review finding 2). For each
      `<pre-purge commit>` marker, look up the old ID at the same place in the pre-purge version of
      the file (old mirror), then write its **new** ID from the final commit map. Neither the old ID
      nor any old→new map is committed: the map stays in the private operator folder. This applies
      to audit reports too. Each touched report gets one line under its title: "Commit IDs updated
      after the 2026-12 history purge; the findings are unchanged." Add a sentence to
      `README.md › Security reviews` saying the same.
- [ ] **Step 2b: Orphaned and PR-head markers become prose.** For example, "the 16-commit
      pre-rewrite chain" and "PR #1's head". The values stay in the private report.
- [ ] **Step 3:** `grep` the working tree for every ID in A3 Step 2b's list, both abbreviated and
      full. Expected: none. A3 Step 5 already proved the same for every published ref.
- [ ] **Step 4:** Run `pnpm exec prettier --check` on the changed files, run the full gate, and
      commit `docs: re-point commit IDs after the history purge`.

### Task A6 (operator, **GATE G2**): make it public

Precondition: A4b's report is written, and Decision 12's residual-exposure decision is recorded in
this plan.

- [ ] **Branch, if the owner chose Support:** open a ticket on the GitHub Support portal with the
      owner and repository (`19CWI/my-portfolio`), the PR count and the `First Changed Commit(s)`
      from A3 Step 4, and the data type (personal email addresses in commits; no values or commit
      contents). After Support confirms, rerun A4b Step 1. Every sampled old SHA, including the
      orphaned ones, must return HTTP 404 before Step 1 below.
- [ ] **Branch, if the owner chose to keep the repo private:** stop here. Parts B onward that need
      a public repo wait.
- [x] **Step 0: Have the `main` ruleset ready.** The repo is still private (Decision 18), so it has
      no ruleset: on the free plan, rulesets and branch protection return HTTP 403 until the repo
      is public. Part C has already landed, so `CI result` exists. Write B2's ruleset body in
      advance with `"context": "CI result"` (C3 is folded into B2), and freeze merges and pushes
      from here until Step 3.
- [x] **Step 1:** `gh repo edit 19CWI/my-portfolio --visibility public --accept-visibility-change-consequences`.
- [x] **Step 2:** `gh api repos/19CWI/my-portfolio --jq .visibility`. Expected: `public`.
- [x] **Step 3: Immediately create the ruleset and turn on the protections** (B2, then B1) before
      anything else merges, so `main` is never public without it. If the owner upgrades to GitHub
      Pro first, B2 can instead be created while the repo is still private, before Step 1.

**Result (2026-12-08):** public under Decision 19, with no open PRs. Before the switch, the 10
merged or superseded branches were deleted and `delete_branch_on_merge` was turned on. B2 and B1
followed immediately (records below).

---

## Part B — Protect the public repo (#8)

### Task B1 (operator): secret scanning, push protection, Dependabot alerts, SHA pinning

- [x] **Step 1:** Run:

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

- [x] **Step 2 (agent reads back):** `gh api repos/19CWI/my-portfolio --jq .security_and_analysis`
      should show both statuses `enabled`. `gh api repos/19CWI/my-portfolio/actions/permissions`
      should show `"sha_pinning_required":true`.
- [x] **Step 3 (operator, UI):** Settings › Actions › General › "Approval for running fork pull
      request workflows from contributors" › **Require approval for all external contributors**.

**Result (2026-12-08):** secret scanning and push protection are `enabled`, Dependabot alerts are
on, `sha_pinning_required` is `true`, and the default workflow token is read-only. Step 3 is set:
`actions/permissions/fork-pr-contributor-approval` returns `all_external_contributors`. Dependabot alert #1 (moderate, `glob` ≤ 14.0.5) is dev-only, through
`@lhci/cli` → `chrome-launcher@0.13.4` → `rimraf@3` → `glob@7.2.3`. The affected pattern (braces in
`root`/`cwd` with an absolute `ignore`) isn't used, so it waits for an `@lhci/cli` update.

### Task B2 (operator): `main` ruleset

- [x] **Step 1:** Run:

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

- [x] **Step 2 (agent):** `gh api repos/19CWI/my-portfolio/rulesets --jq '.[] | {id,name,enforcement}'`.
      Record the `id` here, because C3 updates it. Then
      `gh api repos/19CWI/my-portfolio/rules/branches/main --jq '.[].type'` should list `deletion`,
      `non_fast_forward`, `pull_request` and `required_status_checks`.
- [x] **Step 3 (operator):** Prove it: `git push origin HEAD:main` from a scratch commit must be
      rejected with `GH013`. Delete the scratch commit locally afterwards (`git reset --soft HEAD~1`
      on a throwaway branch only).

**Result (2026-12-08): ruleset `28538172`.**

- **An existing ruleset was updated, not created.** The owner had created a `main` ruleset on
  2026-12-01, unenforced while the repo was private, so Step 1's POST returned 422 ("Name must be
  unique"). It is stricter than the body above:
  - rules: `deletion`, `non_fast_forward`, `creation`, `update`, `required_signatures`,
    `pull_request` (dismiss stale reviews, resolve threads, last-push approval) and
    `code_quality` (errors);
  - `strict_required_status_checks_policy: true`.

  A PUT kept all of that and changed two things: the admin bypass went from `always` to
  `pull_request`, and the required checks went from none to `CI result` (`integration_id` 15368).
  The pre-update body is in the private operator folder.

- **Proof:**
  - The first scratch push ran before the PUT, while the bypass was `always`, so it was
    _bypassed_. It left the empty, unsigned commit `dbf1614` ("test: ruleset must reject this
    push") on `main`. It stays: removing it would need a force-push.
  - After the PUT, the same push was rejected with `GH013`, listing the protected ref,
    pull-request, `CI result` and signature rules. `current_user_can_bypass` is
    `pull_requests_only`.
- **Signed commits.** `required_signatures` blocks PRs with unsigned commits, squash included,
  because GitHub checks the commits its test merge introduces. Commits in this repo are therefore
  signed with an SSH signing key added to the owner's account as a signing key, through the web UI
  with no new token scope. Repo-local config: `gpg.format ssh`, `commit.gpgsign true`, and
  `user.email` set to the account's GitHub noreply address (verification needs a verified email,
  and noreply keeps the personal address private). Dependabot's commits are signed by GitHub.
- **Second update, after this record's own PR (#33) was blocked.** Its merge box said "Cannot
  update this protected ref" (the `update` rule makes every merge, the admin's included, a bypass)
  and "New changes require approval from someone other than the last pusher". GitHub never lets an
  author approve their own PR, and the agent pushes with the owner's account, so on a solo repo
  last-push approval blocks every PR. The owner chose to require that approval from contributors
  only:
  - `main` (`28538172`) lost `update`, and its `pull_request` rule now has
    `require_last_push_approval` and `require_extra_approval_for_unattributed_changes` set to
    `false`. The admin bypass stays `pull_request`.
  - A new ruleset, `main-contributor-review` (`29048273`), on `~DEFAULT_BRANCH`, holds the same
    `pull_request` rule with both approvals `true`. The admin role is `exempt`: its rules aren't
    run for admins, and no bypass entry is written. `main` itself is not exempt, so a direct push
    stays blocked, and a bypass, when used, is audited.
  - Result: #33 became `CLEAN` without a bypass. Real approval of the agent's PRs needs a separate
    identity (ROADMAP #23).

### Task B3 (agent): GitHub links in content

**Files:**

- Modify: `frontend/src/content/site.ts` (replace the `TODO(content)` line at line 15 with
  `{ label: 'GitHub', href: 'https://github.com/19CWI' }` before LinkedIn)
- Modify: `frontend/src/content/projects.ts` (replace the `TODO(content)` line at line 16 with the
  portfolio `links: [{ label: 'Source', href: 'https://github.com/19CWI/my-portfolio' }]`; the
  highlight at line 13 becomes
  `'Infrastructure defined in AWS CDK; released through a reviewed change-set workflow.'` until
  Part J restores the CI/CD wording)
- Test: create `frontend/src/components/layout/Footer.test.tsx` (no layout test exists).
  `frontend/src/components/seo/PageMeta.test.tsx` already derives `sameAs` from `site.socials` and
  needs no change.

- [x] **Step 1:** Write the failing test. Render `<Footer />`, then
      `expect(screen.getByRole('link', { name: /github/i })).toHaveAttribute('href', 'https://github.com/19CWI')`.
- [x] **Step 2:** `pnpm --filter @portfolio/frontend test` should fail on that test only.
- [x] **Step 3:** Make the content edits.
- [x] **Step 4:** `pnpm --filter @portfolio/frontend test` should pass, and
      `grep -rn 'TODO(content)' frontend/src` should print nothing.
- [ ] **Step 5:** Run the full gate, then commit
      `feat(content): link the GitHub profile and the portfolio source`. Open a PR and confirm the
      required `verify` check gates it.

**Result (2026-12-08):**

- The footer and socials link `https://github.com/19CWI`, so `PersonJsonLd`'s `sameAs` includes it.
- The portfolio project links its source, and the highlight uses the interim wording.
- The new Footer test failed first (148/149), then all 149 passed, and no `TODO(content)` is left.
- The required check is `CI result`, not `verify` (C3, folded into B2).

### Task B4 (operator): environments and OIDC subject template

- [x] **Step 1:** Run:

```sh
gh api -X PUT repos/19CWI/my-portfolio/actions/oidc/customization/sub --input - <<'JSON'
{ "use_default": false, "include_claim_keys": ["repo", "context", "job_workflow_ref"] }
JSON
for env in prod prod-plan cloudflare cloudflare-plan; do
  reviewers='[]'; case "$env" in prod|cloudflare) reviewers='[{"type":"User","id":70977642}]';; esac
  gh api -X PUT "repos/19CWI/my-portfolio/environments/$env" --input - <<JSON
{ "prevent_self_review": false, "reviewers": $reviewers, "can_admins_bypass": false,
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
  gh api -X POST "repos/19CWI/my-portfolio/environments/$env/deployment-branch-policies" -f name=main -f type=branch
done
```

- [x] **Step 2 (agent reads back):** `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub`
      should show `use_default: false` and the three keys. For `prod` and `cloudflare`,
      `gh api repos/19CWI/my-portfolio/environments/<env> --jq '.protection_rules[].type'` should
      list `required_reviewers` and `branch_policy`. For every environment,
      `.../environments/<env>/deployment-branch-policies --jq '.branch_policies[].name'` should print
      `main`. If `can_admins_bypass` returns a 422, drop it from the body and untick "Allow
      administrators to bypass" in Settings › Environments for `prod` and `cloudflare`.

**Result (2026-12-08):**

- **Subject template:** `use_default: false` with `repo`, `context` and `job_workflow_ref`.
  `use_immutable_subject` stays `true`, so `sub_claim_prefix` is
  `repo:19CWI@70977642/my-portfolio@1478693279`. That's F3's `GitHubSubjectPrefix`, and it matches
  F1's parameter pattern.
- **Environments:**
  - `prod` and `cloudflare`: `required_reviewers` (`19CWI`) and `branch_policy`.
  - `prod-plan` and `cloudflare-plan`: `branch_policy` only.
  - All four allow only `main` and have `can_admins_bypass: false`. The 422 fallback wasn't needed.
- `prod` already existed (protected-branches policy, no reviewers, admin bypass on), and the PUT
  replaced those settings.

---

## Part C — Path-filtered CI with one required result (#9 CI)

### Task C1: component detection and result summary

**Files:**

- Create: `scripts/ci-changes.mjs`
- Test: `scripts/ci-changes.test.mjs` (`pnpm test:tools` picks it up through `scripts/*.test.mjs`)

**Interfaces:**

- Produces `componentsFor(paths: string[] | null): { frontend: boolean, backend: boolean, infra: boolean, terraform: boolean }`.
- Produces `summarize(needs: Record<string, { result: string }>): { ok: boolean, failed: string[] }`.
- CLI `node scripts/ci-changes.mjs changes <base-sha> <head-sha>` appends `frontend=…`,
  `backend=…`, `infra=…` and `terraform=…` to `$GITHUB_OUTPUT`. If `git diff` fails, every
  component is `true`.
- CLI `node scripts/ci-changes.mjs summary` reads `NEEDS` (JSON of `toJSON(needs)`) and exits 1
  when `ok` is false, printing `failed`.
- Mapping (Decision 6): `infra` is true whenever `frontend` or `backend` is true, because
  `@portfolio/infra#synth:check` depends on both builds (`turbo.json`) and reads routes, CSP hashes,
  beacon allowlists and Lambda code from them.

- [ ] **Step 1: Write the failing tests:**
  - `frontend/src/x.tsx` gives `{frontend:true, backend:false, infra:true, terraform:false}`, and so
    does `frontend/package.json`.
  - `backend/apps/contact/src/a.ts` gives backend and infra.
  - `packages/shared/src/index.ts` gives frontend, backend and infra.
  - `infra/lib/portfolio-stack.ts` and `infra/cdk.json` give infra only. `scripts/csp-coverage.mjs`
    gives infra only. `infra/bootstrap/toolkit.mjs` gives none (the always-on `repo` job runs
    `test:tools`, which includes `infra/bootstrap/policy.test.mjs`).
  - `terraform/web-analytics.tf` and `terraform/.terraform.lock.hcl` give terraform only.
  - Each of `pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml`, `turbo.json`,
    `tsconfig.base.json` and `.nvmrc` gives frontend, backend and infra, not terraform.
    `.github/workflows/ci.yml` and `scripts/ci-changes.mjs` give all four.
  - `README.md` and `docs/x.md` give none. `null` gives all.
  - A CLI test in a temporary git repo: `git mv frontend/src/a.ts docs/a.ts` committed, then
    `changes <base> <head>` reports `frontend=true` and `infra=true`.
  - `summarize`: all `success`/`skipped` gives `ok`. Any `failure` or `cancelled` gives not ok with
    that job named. `changes` or `repo` `skipped` gives not ok.
- [ ] **Step 2:** `node --test scripts/ci-changes.test.mjs` should fail (module missing).
- [ ] **Step 3:** Implement both functions as prefix tables plus the infra rule. The CLI runs
      `git diff --name-only --no-renames <base>...<head>` through `execFileSync`. With rename
      detection on, `--name-only` lists only the destination, so a move from `frontend/` to
      `docs/` would skip frontend and infra (review, medium 1). `--no-renames` lists a rename as a
      deletion plus an addition, so both paths count.
- [ ] **Step 4:** `pnpm test:tools` should pass.
- [ ] **Step 5:** Commit `feat(ci): detect changed components and summarize job results`.

### Task C2: CI workflow

**Files:**

- Modify: `.github/workflows/ci.yml`
- Modify: `scripts/deploy-workflow.test.mjs`. Keep all nine existing tests. In
  `CI runs only on pull requests targeting main and both workflows use full action commit SHAs`,
  replace only the `assert.match(ci, /run: pnpm check/)` assertion with the assertions below, and
  move the SHA-pin loop into the new every-workflow test. The tests
  `CI also runs the frontend tests with a site URL, as the production release build does` and
  `pnpm check synthesizes only the check-only target, and CI needs no synth settings` stay as they
  are and must pass against the new `ci.yml`.

**Interfaces:** Job IDs are `changes`, `repo`, `frontend`, `backend`, `infra` and `terraform`
(Part D adds `lighthouse`). The summary job has ID `summary` and `name: CI result`.

- [ ] **Step 1: Write the failing tests** in `deploy-workflow.test.mjs`:
  - `test('CI reports one always-run result that needs every other job')`. `summary` has
    `name: CI result` and `if: always()`. Its `needs` set equals every other job ID (parse
    `^  ([\w-]+):$` under `jobs:`). It runs `node scripts/ci-changes.mjs summary`.
  - `test('component jobs run only when their component changed')`. `frontend`/`backend`/`infra`/
    `terraform` each have `if: needs.changes.outputs.<id> == 'true'`. `repo` has no `if:`, and the
    workflow has no `paths:` or `paths-ignore:`.
  - `test('CI stays read-only')`. Workflow `permissions: contents: read`, no `id-token`, no
    `secrets.`, trigger `pull_request` on `[main]` only, and every `actions/checkout` has
    `persist-credentials: false`. The `changes` checkout has `fetch-depth: 0`.
  - `test('the infra job runs the check-only synth and the CSP coverage check')`. The `infra` job
    runs `synth:check` and then `pnpm test:csp`, and sets no `env:` (owner constraint, Decision 10).
  - `test('every workflow pins every action to a full commit SHA')` covers every file in
    `.github/workflows` (`readdirSync`).
- [ ] **Step 2:** `pnpm test:tools` should fail on the new CI tests.
- [ ] **Step 3: Write `ci.yml`.**
  - `changes`: runs `node scripts/ci-changes.mjs changes ${{ github.event.pull_request.base.sha }} ${{ github.event.pull_request.head.sha }}`.
  - `repo`: `pnpm lint && pnpm format:check && pnpm test:tools`.
  - `frontend`: `pnpm turbo run typecheck test build --filter=@portfolio/frontend...`, then the
    existing step, unchanged (Decision 10):

    ```yaml
    - name: Test the frontend with a site URL
      run: pnpm --filter @portfolio/frontend test
      env:
        VITE_SITE_URL: https://example.com
    ```

  - `backend`: `pnpm turbo run typecheck test build --filter=@portfolio/backend...`.
  - `infra`: `pnpm turbo run typecheck test synth:check --filter=@portfolio/infra`, then
    `pnpm test:csp`. No env: `synth:check` pins the fixture account and zone itself, and
    `ci.yml` must not mention `HOSTED_ZONE_ID` or `CDK_DEFAULT_ACCOUNT`.
  - `terraform`: Task K2.
  - `summary`: `NEEDS: ${{ toJSON(needs) }}`.
  - Reuse the existing setup steps and SHAs (checkout `3d3c42e…`, pnpm `73e4699…`, setup-node
    `949feb2…`).
- [ ] **Step 4:** `pnpm test:tools` should pass, and `actionlint` should be silent.
- [ ] **Step 5:** Run the full gate, then commit
      `ci: run checks per changed component behind one required result`.

### Task C3 (operator): switch the required check, then merge

**Done (2026-12-08):** B2's update made `CI result` the required check, and the PR that records it
is Step 4's docs-only PR.

**Status (2026-12-07):** C1 and C2 landed while the repo is private (Decision 18). No ruleset
exists yet (HTTP 403 on a private free repo), so there is no `verify` check to switch from. C3 is
folded into B2: the ruleset is created with `CI result` as its required check, right after A6
makes the repo public (A6 Step 3).

- [ ] **Step 1:** Open the Part C PR and wait until `gh pr checks <n>` lists `CI result  pass`.
      `verify` won't appear, so the PR is blocked; that's expected.
- [ ] **Step 2:** Run `gh api -X PUT repos/19CWI/my-portfolio/rulesets/<id from B2> --input -` with
      the B2 body, changing `"context": "verify"` to `"context": "CI result"`.
- [ ] **Step 3 (agent):** `gh api repos/19CWI/my-portfolio/rulesets/<id> --jq '.rules[] | select(.type=="required_status_checks") .parameters.required_status_checks'`
      should show `[{"context":"CI result","integration_id":15368}]`. The PR becomes mergeable.
      The operator merges it.
- [ ] **Step 4 (agent):** Open a docs-only PR (for example, a ROADMAP status edit). Expected:
      `changes`, `repo` and `CI result` succeed, and `frontend`/`backend`/`infra`/`terraform` are
      skipped.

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

**Enforcing-preview note:** the CSP plan's "Interactions" asks for Lighthouse to run against the
enforcing preview, so it reports CSP problems:
`PREVIEW_CSP="$(node scripts/csp-coverage.mjs frontend/dist infra/cdk.check.out --print)" pnpm --filter @portfolio/frontend preview`.
That needs `synth:check` in the `lighthouse` job and `ci.collect.startServerCommand` instead of
`staticDistDir`. Step 1 measures both ways. Use the preview if it fits the job's time budget; it
also routes `/contact` like CloudFront. Otherwise keep `staticDistDir` for the byte budgets and
record that CSP coverage is left to `test:csp`.

- [ ] **Step 1: Measure** (agent, no credentials).
      `pnpm turbo run build --filter=@portfolio/frontend...`, then
      `npx lhci collect --staticDistDir=frontend/dist --url=http://localhost/about/ --url=http://localhost/experience/ --url=http://localhost/projects/ --url=http://localhost/contact/ -n 3`,
      then `npx lhci assert --preset=lighthouse:no-pwa` (report only). Repeat against the enforcing
      preview. Record per-route category scores and `resource-summary` `script`, `stylesheet`,
      `font`, `document` and `total` bytes in the PR description. The operator confirms Q12 and the
      server choice from these numbers. If pnpm blocks an install script, add it to `allowBuilds` as
      `false` and record the reason, as in `pnpm-workspace.yaml`.
- [ ] **Step 2: Write the failing tests.**
  - `lighthouse-config.test.mjs` › `it('audits every content route')`: either
    `ci.collect.staticDistDir === 'frontend/dist'` or `ci.collect.startServerCommand` runs the
    frontend preview with `PREVIEW_CSP`. The URL paths are exactly `/about/`, `/experience/`,
    `/projects/` and `/contact/` (the `path`s in `frontend/src/content/pages.ts`, read with a regex).
    `it('enforces the agreed budgets')`: `categories:accessibility` is `['error', {minScore: 1}]`
    and every `resource-summary:*:size` assertion is `error` with a numeric `maxNumericValue`.
    `ci.upload.target === 'filesystem'`.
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
    `scripts/prepare-release.mjs` (2.1149.0 today) equals `infra/package.json`
    `devDependencies['aws-cdk']`. Every `aws-cdk@<v>` and `aws-cdk-<v>.tgz` in `README.md` uses the
    same version. This turns an unreviewed Dependabot bump of `aws-cdk` into a red `CI result`.
  - `it('Dependabot watches npm and actions weekly with a cooldown')`: `dependabot.yml` has
    `package-ecosystem: "npm"` and `"github-actions"`, both `directory: "/"`, `interval: "weekly"`,
    and a `cooldown` with `default-days` at least the pnpm minimum release age (in days, rounded
    up). It groups minor and patch updates as `npm-minor-patch` and all actions as
    `github-actions`. It ignores semver-major updates of the aliased `typescript` and
    `@typescript/native` (`update-types: ["version-update:semver-major"]`), because the TS 6/7 alias
    pair changes only by hand (README › Notes & decisions). K1 adds the `terraform` entry.
- [ ] **Step 2:** Run `pnpm config get minimumReleaseAge`. The repo sets neither key, so pnpm 11's
      documented default applies: 1440 minutes (1 day), non-strict when not set explicitly
      (Context7 `/pnpm/pnpm`, settings › `minimumReleaseAge`/`minimumReleaseAgeStrict`). Then run
      `pnpm test:tools` and confirm it fails.
- [ ] **Step 3:** Write `dependabot.yml`. Nothing more is needed for CI: Dependabot PRs touch
      `pnpm-lock.yaml`/`package.json` (frontend, backend and infra run) or workflow files (the
      `repo` job). CI needs no secrets, so Dependabot's read-only token is enough.
- [ ] **Step 4:** `pnpm test:tools` should pass.
- [ ] **Step 5:** Run the full gate and commit `chore: keep npm and action pins current with Dependabot`.
      After merging, the agent runs `gh api repos/19CWI/my-portfolio/dependabot/alerts --jq length`
      (should respond, not 404) and checks the first Dependabot PRs for a passing `CI result`.

**Known failure modes:** With the default non-strict release age, a version younger than a day
doesn't fail `pnpm install`; pnpm silently resolves an older version instead, so the lockfile a
Dependabot PR proposes may not match its title. Keep `cooldown.default-days` ≥ 1 so Dependabot never
proposes such a version, and never relax the pnpm setting. If `minimumReleaseAge` is ever set
explicitly, strict mode turns this into an install failure; raise the cooldown then. A Docker-based
action (`docker://`) isn't updated by Dependabot; don't add one.

---

## Part F — Deployment trust (#9 Trust, **GATE G4**)

### Task F0 (operator, read-only): handler permissions for the new Lambda resources

- [x] Run the operational-alarms plan's Task 0 Step 1 loop for `AWS::Lambda::Version`,
      `AWS::Lambda::Alias`, `AWS::Lambda::Url` and `AWS::Lambda::Permission` (admin, us-east-1),
      and paste the output. H1 uses it.

**Result (2026-12-08, operator, `describe-type` in us-east-1):**

| Type                      | create                                                                                                                                                                                                                               | read                                                                                                                    | update                                                                                                                                                                                                                                                                                           | delete                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `AWS::Lambda::Version`    | `GetFunctionConfiguration`, `GetProvisionedConcurrencyConfig`, `GetRuntimeManagementConfig`, `ListVersionsByFunction`, `PublishVersion`, `PutFunctionScalingConfig`, `PutProvisionedConcurrencyConfig`, `PutRuntimeManagementConfig` | `GetFunctionConfiguration`, `GetFunctionScalingConfig`, `GetProvisionedConcurrencyConfig`, `GetRuntimeManagementConfig` | `GetFunctionConfiguration`, `PutFunctionScalingConfig`                                                                                                                                                                                                                                           | `DeleteFunction`, `GetFunctionConfiguration` |
| `AWS::Lambda::Alias`      | `CreateAlias`, `GetProvisionedConcurrencyConfig`, `PutProvisionedConcurrencyConfig`                                                                                                                                                  | `GetAlias`, `GetProvisionedConcurrencyConfig`                                                                           | `GetAlias`, `UpdateAlias`, `GetProvisionedConcurrencyConfig`, `PutProvisionedConcurrencyConfig`, `DeleteProvisionedConcurrencyConfig`, `codedeploy:CreateDeployment`, `codedeploy:GetDeployment`, `codedeploy:GetDeploymentConfig`, `codedeploy:GetDeploymentGroup`, `codedeploy:StopDeployment` | `DeleteAlias`, `GetAlias`                    |
| `AWS::Lambda::Url`        | `CreateFunctionUrlConfig`                                                                                                                                                                                                            | `GetFunctionUrlConfig`                                                                                                  | `UpdateFunctionUrlConfig`                                                                                                                                                                                                                                                                        | `DeleteFunctionUrlConfig`                    |
| `AWS::Lambda::Permission` | `AddPermission`                                                                                                                                                                                                                      | `GetPolicy`                                                                                                             | absent (replace-only)                                                                                                                                                                                                                                                                            | `RemovePermission`                           |

All actions are `lambda:` unless prefixed. Notes for H1:

- The provisioned-concurrency, scaling and runtime-management actions appear in the handler lists, but they are exercised only when the template sets those properties. The stack sets none.
- The `codedeploy:` actions are needed only for an alias `RoutingConfig` or CodeDeploy traffic shifting. Neither is used.
- `AWS::Lambda::Version` delete calls `lambda:DeleteFunction` on the version's qualified ARN. Scope it to `function:${AppStackName}-ContactFunction*:*`, never the unqualified function.
- `AWS::Lambda::Url` and `AWS::Lambda::Permission` already exist in the stack (the IAM-only contact origin). Check whether the execution policy already covers them before adding anything.

### Task F1: GitHub deploy roles in `PortfolioToolkit`

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs`
- Modify: `infra/bootstrap/README.md` (parameter table and a "GitHub deployment roles" section)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- New parameters (toolkit sentinel convention):
  - `GitHubSubjectPrefix`, pattern `repo:[A-Za-z0-9-]+@[0-9]+/[A-Za-z0-9._-]+@[0-9]+|unused`,
    default `unused`.
  - `GitHubRepository`, pattern `[A-Za-z0-9-]+/[A-Za-z0-9._-]+|unused`, default `unused`.
  - `CreateGitHubOidcProvider`, `true`/`false`, default `false`.
  - `TerraformState` (K3).
- New rule `GitHubDeployInputs`, in the `MailDomainDkimTokens` style: `RuleCondition` is
  `GitHubSubjectPrefix ≠ unused`, and the assertion is `GitHubRepository ≠ unused`, with
  `AssertDescription` "Set GitHubRepository to owner/repo when GitHubSubjectPrefix is set."
- Conditions: `GitHubDeploy` (prefix ≠ `unused`), `CreateGitHubOidc`, and K3's
  `TerraformStateEnabled`.
- The provider ARN is always `arn:${AWS::Partition}:iam::${AWS::AccountId}:oidc-provider/token.actions.githubusercontent.com`.
- New resources (all `Condition: GitHubDeploy`):
  - `GitHubOidcProvider` (`CreateGitHubOidc`; `ClientIdList: ['sts.amazonaws.com']`).
  - `GitHubFrontendRole`, `GitHubBackendRole`, `GitHubInfraPlanRole` and `GitHubInfraExecuteRole`,
    named as in Global Constraints. The trust is `sts:AssumeRoleWithWebIdentity`,
    `StringEquals { aud: sts.amazonaws.com, sub: <prefix>:environment:<env>:job_workflow_ref:<repo>/.github/workflows/<file>@refs/heads/main }`.
  - Their envs and files are `prod`/`cd-frontend.yml`, `prod`/`cd-backend.yml`,
    `prod-plan`/`cd-infra.yml` and `prod`/`cd-infra.yml`.
  - K3's Terraform resources.
- Policies (inline per role; each role has its own 10,240-character inline budget, separate from the
  execution role's):
  - Frontend: `s3:ListBucket` on `site()`. `s3:PutObject` on `site('/*')`. `s3:DeleteObject` on
    `site('/static/*')`. An explicit **Deny** of `s3:PutObject*`/`s3:DeleteObject*` on
    `site('/assets/*')`. `cloudfront:CreateInvalidation`/`GetInvalidation` on `distribution`
    (narrowed to the physical ID since #11). `cloudfront:GetFunction` and
    `cloudfront:DescribeFunction` on `arn:…:cloudfront::${AWS::AccountId}:function/${AppStackName}-spa-rewrite`.
    `cloudformation:DescribeStacks` on `stackArn`.
  - Backend: `lambda:GetFunction`, `GetFunctionConfiguration`, `UpdateFunctionCode`,
    `PublishVersion`, `GetAlias`, `UpdateAlias`, `InvokeFunction` and `ListVersionsByFunction` on
    `function:${AppStackName}-ContactFunction*` and `function:${AppStackName}-ContactFunction*:*`.
    `cloudformation:DescribeStacks` on `stackArn`.
  - Infra plan: `sts:AssumeRole` on `roleArn(prepareRole)`, plus read-only access for I1b's
    deployment state: `cloudformation:DescribeStacks` and `cloudformation:DescribeStackResource`
    on `stackArn`, `lambda:GetAlias` on the contact function patterns (its response holds the
    version, description and revision only), `cloudfront:GetFunction` on the spa-rewrite function,
    and `s3:GetObject` on `site('/_release/*')`.
  - **No GitHub role except `gh-backend` may read the function configuration** (fifth review,
    finding 1). `GetFunctionConfiguration`, `GetFunction` and `ListVersionsByFunction` return
    the `Environment` block, which holds the owner and sender addresses, and `--query` filters only
    after the runner has the response. Test: `no plan or execute role can read the contact
function configuration`. (`gh-backend` already has these actions for its deploy. Its job is
    behind the `prod` reviewer, and its scripts never print a configuration response.) Infra execute: `sts:AssumeRole` on
    `roleArn(executeRole)`.
  - `PrepareRole` trust principal `AWS` becomes `[PrepareOperatorArn, Fn::If GitHubDeploy GetAtt GitHubInfraPlanRole.Arn / AWS::NoValue]`,
    and the same for `ExecuteRole` with `GitHubInfraExecuteRole`. The statement keeps
    `noExternalId` (`configure-aws-credentials` chaining sends no external ID unless
    `role-external-id` is set). `ExecuteRole` also gains `assetRead` and `s3:GetBucketPolicy` on the asset bucket
    (read-only, so the execute job can run `release:verify` with the freeze required).
  - No pipeline role, and neither toolkit role it chains into, gets any permission on the
    `PortfolioToolkit` stack or `FreezeAssets` (Decision 14).

- [ ] **Step 1: Write failing tests**, one `test()` each:
  - `each GitHub role trusts exactly its environment and workflow`. A table of role, env and file
    (including K3's two Terraform roles): assert `Action === 'sts:AssumeRoleWithWebIdentity'`, the
    `Federated` provider ARN, `Condition` keys exactly `['StringEquals']`, `aud`, and the `sub`
    `Fn::Sub` string.
  - `no GitHub role trust uses StringLike, ForAnyValue or ForAllValues`.
  - `the frontend role cannot write or delete media` (Deny statement on `/assets/*`, no `s3:*`).
  - `the backend role reaches only the contact function and its versions`.
  - `the infra execute role can only assume the toolkit execute role` (no other actions).
  - `the infra plan role has exactly its allowlist` (seventh review): `sts:AssumeRole` on the
    prepare role; `cloudformation:DescribeStacks` and `cloudformation:DescribeStackResource` on
    `stackArn`; `lambda:GetAlias` on the contact function patterns; `cloudfront:GetFunction`
    on the spa-rewrite function; and `s3:GetObject` on `site('/_release/*')`. Nothing else, and
    in particular no `lambda:GetFunction*` or `lambda:ListVersionsByFunction`. The test compares
    the full set of action and resource pairs, so any addition fails it.
  - `toolkit roles keep their operator and add the pipeline principal only when enabled`, and the
    statement keeps `noExternalId`.
  - `GitHub resources exist only under the GitHubDeploy condition`.
  - `GitHubRepository is required when GitHubSubjectPrefix is set` (evaluate the rule with the
    existing rule-expression helper near `policy.test.mjs:586`).
  - Extend the existing separation test: `ExecuteRole` gains `s3:GetObject` and
    `s3:GetBucketPolicy` but still has no `s3:PutObject`, `s3:PutBucketPolicy`, `iam:PassRole` or
    `cloudformation:CreateChangeSet`.
  - `no pipeline role can update the toolkit or lift the freeze`: for the six GitHub roles,
    `PrepareRole` and `ExecuteRole`, no statement grants any `cloudformation:` action on a resource
    other than `stackArn` (`stack/${AppStackName}/*`), none grants `s3:PutBucketPolicy` or
    `s3:DeleteBucketPolicy`, and none mentions `PortfolioToolkit`.
  - Extend `the site-edge change leaves the workload boundary and the template size in bounds`
    (`policy.test.mjs:1203`): the compact render with every GitHub and Terraform resource is still
    ≤ 51,200 bytes. Record the measured number in the PR (31,403 before F1; about 41–43 KB
    expected).
- [ ] **Step 2:** `pnpm test:tools` should fail on the new tests only.
- [ ] **Step 3:** Implement with the existing helpers (`allow`, `role`, `sub`, `arn`). Add a
      `federatedTrust(env, file)` helper beside `assumeRole`.
- [ ] **Step 4:** `pnpm test:tools` should pass. `node.exe infra/bootstrap/toolkit.mjs <scratch>/toolkit-review.json`
      renders. `node -e` over the file: every `Condition: 'GitHubDeploy'` resource is one of the
      five names, and every `TerraformStateEnabled` resource is one of K3's four.
- [ ] **Step 5:** Run the full gate and commit `feat(toolkit): add GitHub OIDC deploy roles scoped per pipeline (H-01 relaxation)`.

**Result (2026-12-08, `ead8082`, with K3):**

- **Tests:** 21 new or extended tests, written first, and test:tools passes at 195/195. Mutation checks fail the tests as expected.
- **Template:** compact size goes from 31,403 to **44,444 bytes**, against a limit of 51,200. The largest inline policy is `gh-frontend` at 1,081 characters, against 10,240.
- **Deviations:**
  - `GitHubOidcProvider` has condition `CreateGitHubOidc` = `And(GitHubDeploy, CreateGitHubOidcProvider = true)`, because a resource takes only one condition.
  - Each role's `Federated` principal is `Fn::If [CreateGitHubOidc, Ref GitHubOidcProvider, <fixed provider ARN>]`. Both branches resolve to the same ARN, and the `Ref` orders the roles after the provider when this stack creates it.
  - The inline policy is named `Deploy`, and the state bucket's lifecycle rule is `ExpireOldStateVersions`.
- **Subject:** GitHub's docs say an immutable subject puts the owner and repo IDs only in the `repo` segment, even with `include_claim_keys`, so `job_workflow_ref` keeps its name form. The tests resolve every role's `sub` with B4's prefix, for example `repo:19CWI@70977642/my-portfolio@1478693279:environment:prod:job_workflow_ref:19CWI/my-portfolio/.github/workflows/cd-frontend.yml@refs/heads/main`. F4 proves this against a real token.
- **Terraform listing:** `s3:ListBucket` with `StringEquals s3:prefix` matches HashiCorp's documented policy for a single state without workspaces. K6's real `init` confirms it.

### Task F2: record the H-01 decision

**Files:** `docs/security-audits/README.md` doesn't exist and audits are kept as written, so
change `README.md › Security reviews` and `infra/bootstrap/README.md › Previous deployment path`.

- [x] Add one paragraph. H-01 removed GitHub federation while the repo was private and had no
      environment protection. After publication, federation returns with these compensating
      controls: per-pipeline roles, an exact environment and workflow subject, `prod` and
      `cloudflare` reviewers, the build kept in a separate no-OIDC job, the change-set guard, the asset
      freeze kept for pipeline infra releases, and the Terraform plan digest. Name the six roles. Commit
      `docs: record the deliberate H-01 relaxation for pipeline deploys`.

### Task F3 (operator, **GATE G4**): redeploy the toolkit with pipeline roles

- [x] **Step 1:** `gh api repos/19CWI/my-portfolio/actions/oidc/customization/sub --jq .sub_claim_prefix`.
      Paste the value; the agent writes it into this plan.
- [x] **Step 2:** Follow the toolkit review flow (Global Constraints). Save the live template for
      rollback, render with `node.exe infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit-review.json"`,
      compact with `write_inline_toolkit "$TMPDIR/toolkit.json" < "$TMPDIR/toolkit-review.json"`,
      then run
      `aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1 --parameter-overrides GitHubSubjectPrefix=<prefix> GitHubRepository=19CWI/my-portfolio CreateGitHubOidcProvider=true TerraformState=true` (`true` because A2 found no OIDC provider on 2026-12-08).
      All other parameters keep their current values (`AllowWildcardIds=false`, narrowed IDs,
      `FreezeAssets=false`). Proceed only if it printed a new change-set ARN.
- [x] **Step 3:** `review_toolkit_change_set "$toolkit_change_set_arn"`. Expected: `Params` differ
      only in the four overrides. `Changes` are `Add` for the provider (if created), the six GitHub
      roles, `TerraformStateBucket` and `TerraformStateBucketPolicy`, plus `Modify` of `PrepareRole`
      and `ExecuteRole` (`Replacement: False`). Anything else means stop. Execute only that ARN, then
      `aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit --profile admin --region us-east-1`.
- [x] **Step 4:** `aws iam get-role --role-name portfolio-portfolio-gh-frontend --profile admin --query Role.AssumeRolePolicyDocument`
      (and the other five). Paste the output. The agent compares each `sub` with Global
      Constraints character by character.

**Known failure modes:** `EntityAlreadyExists` for the OIDC provider means Step 2 should use
`CreateGitHubOidcProvider=false`. `Template format error` on `Fn::If` inside `Principal.AWS` means
moving the conditional into a second trust statement (add a test for it). `write_inline_toolkit`
refusing the size means the F1 size test was wrong; stop.

**Result (2026-12-08, gate G4 passed):**

- **Drift check:** the live toolkit matched the pre-F1 render. The new template differs only by the
  9 conditional resources and in-place changes to `PrepareRole` and `ExecuteRole`.
- **Change set parameters:** only the four overrides changed. `FreezeAssets=false`,
  `AllowWildcardIds=false`, and every ID is physical.
- **Change set rows:** 9 × `Add` (the provider, the six GitHub roles, `TerraformStateBucket` and
  `TerraformStateBucketPolicy`) and 3 × `Modify` with `Replacement: False`. The third `Modify`,
  `FilePublishingRole`, isn't a real change. Its only detail is `ResourceAttribute` / `Dynamic` /
  cause `PrepareRole.Arn` / `AssumeRolePolicyDocument` / `RequiresRecreation: Never`: its trust
  references `PrepareRole`'s ARN, which an in-place update doesn't change, and its template is
  identical. Future toolkit changes to `PrepareRole` will show the same row.
- **Executed:** `UPDATE_COMPLETE`.
- **Step 4:** all six live trust documents are `sts:AssumeRoleWithWebIdentity` from
  `oidc-provider/token.actions.githubusercontent.com`, with `StringEquals` on exactly `aud`
  (`sts.amazonaws.com`) and `sub`. Each `sub` equals
  `repo:19CWI@70977642/my-portfolio@1478693279:environment:<env>:job_workflow_ref:19CWI/my-portfolio/.github/workflows/<file>@refs/heads/main`
  for its role, checked programmatically.

### Task F4 (operator + agent): prove the trust boundary before any CD exists

**Review 2026-12-08 (corrected by the follow-up, F-01):** `job_workflow_ref` names the _called_
workflow, and an environment's branch rule checks the run's `GITHUB_REF` separately. F4 probes
only **direct dispatch**: Step 3's printed claims must show `job_workflow_ref` equal to the
dispatched workflow. `cd-frontend.yml` and `cd-backend.yml` are also reusable (`workflow_call`, G3
and H3), and `cd-infra.yml` calls both (I4). Because the trust pins the called file, any workflow
on `main` running in `prod` that calls them would assume their roles. I4 verifies those two
chains (see its review note).

Review finding 5: a `workflow_dispatch` workflow must exist on the default branch before it can be
dispatched, and a denial alone doesn't prove the subject template is right. So the probes land on
`main` first, and the check includes one success through the real trust.

- [x] **Step 1 (agent):** One PR adds two `workflow_dispatch`-only probe workflows with the same
      single job: `environment: prod`, job-level `permissions: { id-token: write, contents: read }`,
      then 1. a pinned `actions/github-script` step that calls `core.getIDToken('sts.amazonaws.com')`,
      decodes the payload and prints only `sub`, `job_workflow_ref`, `ref` and `environment`
      (never the token); 2. a pinned `configure-aws-credentials` with `role-to-assume: arn:aws:iam::${{ secrets.PORTFOLIO_AWS_ACCOUNT }}:role/portfolio-portfolio-gh-frontend`
      and `aws-region: us-east-1`; 3. `aws sts get-caller-identity --query Arn`.

      The files are `.github/workflows/cd-frontend.yml` (the allowed name, a placeholder that G3
      replaces) and `.github/workflows/oidc-probe.yml` (a name the role doesn't trust). Neither
      can write anything: the only AWS call is `sts`. The every-workflow SHA-pin test from C2
      covers both, and both follow the Global Constraints `id-token` rule.

- [x] **Step 2 (operator):** Merge it.
- [x] **Step 3 (operator), success through the real trust:** `gh workflow run cd-frontend.yml --ref main`,
      approve `prod`. Expected: `assumed-role/portfolio-portfolio-gh-frontend/…`, and the printed
      `sub` equals, character for character, the `sub` in
      `aws iam get-role --role-name portfolio-portfolio-gh-frontend --profile admin --query Role.AssumeRolePolicyDocument`.
- [x] **Step 4 (operator), wrong workflow:** `gh workflow run oidc-probe.yml --ref main`, approve.
      Expected: `Not authorized to perform sts:AssumeRoleWithWebIdentity`, and the printed `sub`
      differs from Step 3's only in the workflow file name. Together with Step 3, this proves
      `job_workflow_ref` pinning rather than a template that fails for every workflow.
- [x] **Step 5 (operator), wrong branch:** `git push origin main:refs/heads/probe/branch-check`, then
      `gh workflow run cd-frontend.yml --ref probe/branch-check`. Expected: the job is rejected by
      the `prod` branch policy before any step runs (no claims printed). Then
      `git push origin --delete probe/branch-check` (created in this step).
- [x] **Step 6 (agent):** Delete `oidc-probe.yml` in a follow-up PR. The placeholder `cd-frontend.yml`
      stays until G3 replaces it. If Step 4 or Step 5 unexpectedly succeeds, or Step 3 fails,
      **stop**: follow the error protocol, and look at the role's trust document first. G-, H-, I-
      and K-parts don't start until Steps 3–5 are as expected.

**Result (2026-12-08, Part F complete):** the probes merged in PR #36.

- **Step 3, success (run 48177521406):** the printed `sub` equals the live `gh-frontend` trust
  `sub` character for character:
  `repo:19CWI@70977642/my-portfolio@1478693279:environment:prod:job_workflow_ref:19CWI/my-portfolio/.github/workflows/cd-frontend.yml@refs/heads/main`.
  `workflow_ref` equals `job_workflow_ref` (direct dispatch), `ref` is `refs/heads/main`,
  `event_name` is `workflow_dispatch`, and the caller is
  `assumed-role/portfolio-portfolio-gh-frontend/GitHubActions` (account masked). This settles the
  F1 question: `job_workflow_ref` keeps its name form under the immutable subject.
- **Step 4, wrong workflow (run 48177886304):** the `sub` differs from Step 3's only in
  `oidc-probe.yml`. All 12 attempts got `Not authorized to perform sts:AssumeRoleWithWebIdentity`
  and the caller-identity step never ran, which proves `job_workflow_ref` pinning.
- **Step 5, wrong branch (run 48178595436):** the job ran zero steps and printed no claims. The
  annotation says the branch "is not allowed to deploy to prod due to environment protection
  rules". The branch was deleted afterwards.
- **Step 6:** `oidc-probe.yml` is deleted, and its test now asserts the file is absent.
  `cd-frontend.yml` stays as the placeholder until G3.

---

## Part G — Frontend CD (#9 Frontend)

Precondition: F4 is done, and the CSP plan's Part C has enforced the CSP (G3 passed on 2026-12-08)
(Decision 9). The frontend coverage guard must run against the enforcing header.

### Task G1: the stack stops uploading site files

**Files:**

- Modify: `infra/lib/constructs/static-site.ts` (remove both `BucketDeployment`s and the
  `aws-s3-deployment` import; keep `siteDistPath`, because `findPrerenderedRoutes`,
  `inlineScriptHashes` and `externalScriptOrigins` still read it at synth. Update the class
  comment: the frontend pipeline uploads site files, and the routes and CSP still come from the
  build.)
- Modify: `infra/test/portfolio-stack.test.ts` (new `it('leaves site uploads to the frontend pipeline')`;
  update the comments at lines 48 and 136 that mention `BucketDeployment`)

- [x] **Step 1: Failing test:** `resourceCountIs('Custom::CDKBucketDeployment', 0)` and
      `resourceCountIs('AWS::Lambda::LayerVersion', 0)`. Exactly one `AWS::Lambda::Function` (the
      contact function). The `SiteHeadersPolicy` CSP and the `SiteSpaRewrite` route list are
      unchanged.
- [x] **Step 2:** `pnpm --filter @portfolio/infra test` should fail on it.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Infra tests should pass. Run `synth:check`, then list the resource types removed
      against `main`'s `infra/cdk.check.out`. Expected removals (verified in the 2026-12-04 synth):
      2 × `Custom::CDKBucketDeployment`, 2 × `AWS::Lambda::LayerVersion`, the
      `CustomCDKBucketDeployment…` `AWS::Lambda::Function`, and its `AWS::IAM::Role` and
      `AWS::IAM::Policy`. Paste the list into the PR.
- [x] **Step 5:** Run the full gate and commit `feat(infra): leave site uploads to the frontend pipeline`.

**Rollout (operator):** Use the operator release (Global Constraints). Save the change set's
`describe-change-set` JSON for I4's guard replay (ARNs and values elided by the agent before it is
committed as a fixture). `BucketDeployment` keeps
objects on delete (`retainOnDelete` defaults to true), so the live site is unaffected. Expect the
removals from Step 4, plus `Modify SiteSiteBucket7CA177D5` (its `Tags` lose the two
`aws-cdk:cr-owned:*` tags that BucketDeployment added; the execution policy already grants
`s3:PutBucketTagging` on `${SiteBucketPattern}`) and `CDKMetadata`, and nothing else (corrected
2026-12-09; the original text said no `Modify`). Any `Replacement: True` means stop. Keep
`InvokeDeploymentProvider`/`DeploymentLayers` in the execution policy until this release is
executed. Task G4 removes them.

**G1 release result (2026-12-09):** run `48394469326`, commit `d51d173` (PR #40).

- **Change set:** 15 rows. The seven `Remove`s and `Modify SiteSiteBucket7CA177D5` (`Tags`,
  `DirectModification`, `Static`, `Never`) and `CDKMetadata` (`Analytics`). **Six more are
  re-reads, expected on any release that modifies the site bucket:** `SiteSiteBucketPolicy…`
  (`PolicyDocument`, cause `SiteSiteBucket7CA177D5.Arn`), `SiteDistribution…` (`DistributionConfig`,
  cause `….RegionalDomainName`) and the four `Alias…` records (`AliasTarget`, cause
  `SiteDistribution390DED28.DomainName`), all `ResourceAttribute`, `Dynamic`, `Never`. Those six
  resources were byte-identical between the live and new templates; the bucket differed only by
  the two tags. The JSON is saved privately for I4's fixture.
- **Freeze and verify:** only `FreezeAssets=true`, `Modify StagingBucketPolicy`. `release:verify`:
  "Verified 2 frozen objects … and 1 change-set asset references" (the site archives and CLI layers
  are no longer stack assets), exit 0.
- **Executed:** `app_wait=0`. Every page and the PDF return `200` with the enforcing CSP; the bucket
  still holds 38 objects; its tags are only `project` plus CloudFormation's own. Publication
  reopened.
- **Contact form:** the owner confirmed on 2026-12-10 that a live submission after the release
  delivered its email.

### Task G2: deploy script with route and CSP guards

**Files:**

- Create: `scripts/frontend-deploy.mjs`
- Test: `scripts/frontend-deploy.test.mjs` (inject `aws` and the live headers like
  `scripts/assets-sync.test.mjs`)

**Interfaces:**

- `prerenderedRoutes(distDir: string): string[]` has the same semantics as `findPrerenderedRoutes`
  in `static-site.ts`.
- `deployedRoutes(functionCode: string): string[]` parses `var ROUTES = {...};`.
- `liveCspProblems(distDir: string, headers: string): string[]` reuses `cspFromHeaders` and
  `coverageProblems` from `scripts/csp-coverage.mjs` (both built-ins only).
- `deploySite({ distDir, stack, aws, headers }): { bucket, distributionId, invalidationId }`.
  `headers` is the text of `curl -sI https://<site>/about`.
- CLI: `node scripts/frontend-deploy.mjs <dist-dir> <headers-file> [stack=PortfolioStack]`.

- [x] **Step 1: Write failing tests:**
  - `it('matches the CDK route discovery')`: a fixture dist with `about/index.html`,
    `static/x/index.html` and `a/b/index.html` gives `['/a/b', '/about']`.
  - `it('refuses to upload when the live CSP does not cover the build')`: headers whose CSP lacks
    the dist's inline-script hash (or lacks the beacon origin) make the call throw
    `/live CSP doesn't cover this build.*cd-infra/`, with **no** `s3` call and no
    `create-invalidation` call. The guard runs first, before `describe-stacks`.
  - `it('refuses to deploy a route the live viewer function does not know')`: the stubbed
    `get-function` returns code without `/new`, so the call throws `/infra deploy/` and makes no
    `s3` calls.
  - `it('uploads bundles, then the shell, invalidates, then prunes old bundles')`: the call order is
    the CSP guard, `cloudformation describe-stacks`, `cloudfront get-function --stage LIVE`,
    `s3 sync <dist>/static s3://b/static/` with `--cache-control public, max-age=31536000, immutable`
    and **no** `--delete`, `s3 sync <dist> s3://b/` with `--exclude static/*`, `--exclude assets/*`,
    `--cache-control public, max-age=0, must-revalidate` and no `--delete`,
    `cloudfront create-invalidation --paths /*`, `cloudfront wait invalidation-completed`, and
    finally `s3 sync <dist>/static s3://b/static/ --delete`, then
    `s3 cp - s3://b/_release/frontend.json --cache-control no-store` with
    `{"commit", "digest", "inlineScriptHashes", "scriptOrigins", "routes"}`. `digest` is
    `treeDigest(distDir)` (I1b); the others come from the same functions as the CSP and route
    guards. The release record is written last, so it describes a build only once that build is
    fully live (fourth review, finding 1). None of it is private: commit, hashes, origins and
    routes are all public in the site or the repo.
  - `it('writes no release record when any earlier step fails')`.
  - `it('never deletes at the bucket root or under assets/')`: no call has `--delete` with a
    destination other than `s3://b/static/`, and every root sync excludes `assets/*`.
- [x] **Step 2:** `pnpm test:tools` should fail.
- [x] **Step 3:** Implement with node built-ins only, because the OIDC job doesn't run `pnpm install`.
- [x] **Step 4:** `pnpm test:tools` should pass.
- [x] **Step 5:** Commit `feat(release): deploy the site behind route and CSP guards`.

### Task G2b: freshness guard (used by G3, H3 and I4; review finding 4)

**Files:** `scripts/cd-freshness.mjs` (built-ins only) and `scripts/cd-freshness.test.mjs`

**Interfaces:**

- `SHARED_PATHS` (fourth review, finding 3): `packages/shared/`, `pnpm-lock.yaml`, `package.json`,
  `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json` and `.nvmrc`. These are C1's shared
  build inputs, minus the CI-only files.
- `COMPONENT_PATHS`: `frontend` = `frontend/` plus `SHARED_PATHS`; `backend` = `backend/` plus
  `SHARED_PATHS`;
  `infra` = `infra/` except `infra/bootstrap/`, plus the frontend and backend paths. The infra
  template embeds the routes, CSP hashes and Lambda code from those builds (Decision 6), so a
  later frontend or backend commit also makes an infra change set stale (third review, finding 3).
- `supersededBy({ sha, component, git }): string | null` runs `git fetch --no-tags origin main`
  and `git log --format=%H <sha>..origin/main -- <paths>`, and returns the newest SHA or `null`.
- CLI `node scripts/cd-freshness.mjs <sha> <frontend|backend>` appends `superseded=<sha>|` to
  `$GITHUB_OUTPUT` and, when superseded, writes "Superseded by `<sha>`: its own cd-<component> run
  deploys it; re-run that run if it was cancelled or failed" to `$GITHUB_STEP_SUMMARY`. If git
  fails, it exits 1 (it never deploys on an unknown answer).
- CLI `node scripts/cd-freshness.mjs --refuse <sha> <component>` exits 1 when superseded, with
  "Superseded by `<sha>`: re-plan from main (`gh workflow run cd-infra.yml --ref main`)". It is
  used by I4's re-plan check (`infra`) and by a deploy job that `cd-infra` called (G3's
  `chained` input).

- [x] **Step 1: Failing tests:** a later commit under the component's paths supersedes, and a later
      commit elsewhere (`docs/`, `infra/`) doesn't. The same commit doesn't. A shared-package change
      supersedes both components, and so does a commit touching only `turbo.json` or only
      `tsconfig.base.json`. A later `frontend/` or `backend/` commit supersedes `infra`, and an
      `infra/bootstrap/` commit doesn't. A git failure exits 1. `--refuse` exits 1 when superseded
      and 0 otherwise.
  - `the CD push paths match the freshness paths`: `cd-frontend.yml` and `cd-backend.yml` `push.paths`,
    with `/**` stripped, equal `COMPONENT_PATHS.frontend` and `.backend` exactly. A superseded
    **direct** deploy skips on the assumption that the newer commit triggered its own run, so the
    two lists must never drift. `cd-infra` doesn't need the match: a superseded infra run refuses
    rather than skips.
- [x] **Steps 2–4:** Fail, implement, pass. Commit `feat(cd): skip deploys that a later commit supersedes`.

**G1, G2 and G2b result (2026-12-09, branch `feat/frontend-cd-prep`):** `a2f5730`, `307072d` and
`3c82bcc`, each behind the full gate. G1 removes exactly the seven resources Step 4 lists and adds
none. Deviations:

- **G2 needed I1b's `treeDigest` early.** `scripts/build-digest.mjs` holds only `treeDigest`,
  exactly as I1b defines it, with its own tests. I1b extends that file.
- **`csp-coverage.mjs` exports `buildScripts(distDir)`,** so the release record's
  `inlineScriptHashes` and `scriptOrigins` come from the same code as the CSP guard.
  `coverageProblems`' behavior is unchanged.
- **`deploySite` takes `commit`,** filled from `GITHUB_SHA` (40 lowercase hex characters, checked
  before any call); the interface had no commit source. `get-function` writes the code to the CLI's
  outfile.
- **G2b's push-paths test** compares every CD workflow with a `push:` trigger and fails one without
  `paths`. It skips while none has one (today); G3 makes it live.

### Task G3: `cd-frontend.yml`

**Review 2026-12-08 (L-01, deferred):** before G3 merges, add a toolkit parameter for the site
bucket's exact physical name. Scope `gh-frontend`'s and `gh-infra-plan`'s site grants to it,
keeping `aws:ResourceAccount` and the unconditioned `assets/*` Deny. Test that a second bucket
matching `SiteBucketPattern` isn't covered.

**Done in code (2026-12-09, `7862409`):** parameter `SiteBucketName` (default `unused`;
`AllowedPattern` accepts only a generated `…-sitesitebucket…` name or `unused`, so no wildcard and
no other bucket). The `GitHubDeployInputs` rule refuses `unused` whenever `GitHubSubjectPrefix` is
set, so the update fails instead of silently dropping grants. `gh-frontend`'s list, put and
`static/*` delete and `gh-infra-plan`'s `_release/*` read use it, still with `aws:ResourceAccount`;
the `assets/*` Deny stays on `SiteBucketPattern`, unconditioned. Compact template 44,813 → 45,133
bytes; resolved inline policies `gh-frontend` 1,232 → 1,292, `gh-infra-plan` 936 → 956. **Every
toolkit update from now on passes `SiteBucketName`.**

**Live (2026-12-09):** toolkit update with only `SiteBucketName` added
(`portfoliostack-sitesitebucket7ca177d5-mrikeo4huxej`, from `describe-stack-resources`). Change set:
`Modify GitHubFrontendRole` and `GitHubInfraPlanRole` (`Policies`; `ParameterReference` on
`SiteBucketName` and the template edit; `Never`), plus two re-reads: `PrepareRole`
(`AssumeRolePolicyDocument`, cause `GitHubInfraPlanRole.Arn`, because the infra-plan role may
assume it) and `FilePublishingRole` (cause `PrepareRole.Arn`), both `ResourceAttribute`, `Dynamic`,
`Never`, with templates identical to the F3 render. **Any change to `gh-infra-plan` shows those two
re-reads.** `toolkit_wait=0`. Read-back with `aws iam get-role-policy`: every site Allow in both
roles names only that bucket and keeps `aws:ResourceAccount`; `gh-frontend`'s unconditioned
`assets/*` Deny covers the pattern and the exact bucket. G3's toolkit prerequisite is met.

**Review 2026-12-09 (G preparation branch), additions to G3:**

- The push paths are `COMPONENT_PATHS.frontend` exactly, including `CONTROL_PATHS.frontend` (files
  listed as-is). G2b's equality test becomes live with this file.
- The deploy job lists the artifact before extracting it (`tar -tvf`) and refuses any entry that
  isn't a regular file or directory, an absolute path or a `..` component, then extracts into an
  empty directory.
- The preflight runs the coverage CLI with `--require-enforcing`, reading
  `$RUNNER_TEMP/live-headers.txt` on stdin.
- The README gains two operator steps. **Retiring a route:** after the release without it is live,
  delete that route's `index.html` from the site bucket with the admin profile, invalidate both
  `/<route>` and `/<route>/index.html`, and check that both no longer return the page; never prune
  the bucket root. **After creating or recovering the stack:** dispatch `cd-frontend` on `main`
  with `first-publication` (below).

**Follow-up review 2026-12-09, further G3 requirements:**

- **First publication (F-01, blocks activation).** A `first-publication` boolean input (default
  false) on `workflow_dispatch` and `workflow_call`. When true, the preflight and the publisher
  accept a `403` or `404` for `/about` if that response carries the enforcing CSP (the headers
  policy also applies to error responses; the live `403` for a missing file showed it on
  2026-12-09). The publisher then refuses unless the bucket holds no `_release/frontend.json` and
  no `index.html` (`s3api list-objects-v2`, covered by the existing `s3:ListBucket`), so the input
  can't bypass the 2xx gate on a populated site. The route guard is unchanged. Tests: the empty
  bucket with the flag publishes; a populated bucket with the flag refuses before any upload; an
  error response without the flag refuses. Exercise it once against a genuinely empty bucket
  before enabling G3: the validation stack if one is live, otherwise the operator decides at G3.
- **One inventory (F-02).** The publisher refuses build files under `assets/` before AWS access.
- **Final response block (F-03).** Status and CSP come from the last HTTP block of the capture.

Merging the template changes nothing live, and G3's workflow runs on push to `main`. So the
reviewed `PortfolioToolkit` update with that parameter is executed, and both live role policies
are read back with `aws iam get-role-policy`, **before** the PR that adds G3's deploying workflow
merges.

**Files:**

- Replace: `.github/workflows/cd-frontend.yml` (F4's identity-only placeholder)
- Test: `scripts/deploy-workflow.test.mjs` (new `test('CD workflows build without AWS and deploy from main through prod')`,
  table-driven over `cd-frontend`, then `cd-backend`, `cd-infra` and `terraform` as they appear;
  extend `the analytics token reaches production builds only`)

- [x] **Step 1: Failing test** for each CD file:
  - Triggers are exactly `push` (branches `[main]`, `paths:` listed per file), `workflow_dispatch`
    and, for `cd-frontend`/`cd-backend`, `workflow_call`. No `pull_request*`.
  - Top-level `permissions: contents: read`.
  - The job that has `id-token: write` also has `environment: prod` (or `prod-plan` for
    `cd-infra`'s plan job) and contains no `pnpm install`.
  - The build job has no `id-token` and no `environment:`.
  - `configure-aws-credentials` uses `role-to-assume` ending `role/portfolio-portfolio-gh-<component>`.
  - The deploy **job** (so it also applies when `cd-infra` calls the workflow) has
    `concurrency: { group: prod-write, cancel-in-progress: false, queue: max }`. That is the one
    group shared by every job that writes to production: this deploy job, the other component's
    deploy job, and `cd-infra`'s `execute` (re-review finding 4). With `queue: max` (GitHub,
    May 2026), pending jobs queue, up to 100, instead of replacing each other. The build jobs
    stay outside the group.
  - The deploy job checks out with `fetch-depth: 0` and runs `node scripts/cd-freshness.mjs "$GITHUB_SHA" <component>`
    as its first step after checkout. Every later step has `if: steps.fresh.outputs.superseded == ''`.
  - `workflow_call` has a boolean input `chained` (default false), which `cd-infra` sets to true.
    When `chained`, the freshness step runs with `--refuse` instead (third review, finding 2). A
    superseded chained deploy **fails** and asks for a re-plan. It doesn't skip, because the newer
    commit's own direct run may be unable to deploy without an infra release (for example, a new
    prerendered route that the live rewrite function lacks). A skipped chain would leave the infra
    run green with its frontend never deployed. A superseded **direct** deploy still skips: the
    newer commit's run owns that deploy.
  - When called (`workflow_call`), the workflow's jobs declare their own job-level `permissions`,
    and only the deploy job has `id-token: write`.
  - Artifacts use `retention-days: 1` (Decision 7), and the deploy job checks `sha256sum -c` before
    using the artifact.
  - `cd-frontend`'s deploy job runs the live-header capture
    (`curl -sI https://iwamototech.ca/about > "$RUNNER_TEMP/live-headers.txt"`) and the coverage
    check before `configure-aws-credentials`.
  - Analytics token: `VITE_CF_ANALYTICS_TOKEN` appears in `cd-frontend.yml` only on the build job's
    env line `VITE_CF_ANALYTICS_TOKEN: ${{ vars.VITE_CF_ANALYTICS_TOKEN }}`, next to
    `VITE_SITE_URL: ${{ vars.VITE_SITE_URL }}`. It appears in no other CD file except through
    `release-build.yml` (Part I). The existing `deploy.yml` assertion moves with Part I.
- [x] **Step 2:** `pnpm test:tools` should fail.
- [x] **Step 3: Write the workflow.**
  - Paths: `COMPONENT_PATHS.frontend` exactly (directories with `/**`, files as-is), so they include
    `CONTROL_PATHS.frontend`.
  - `build`: install, then `pnpm turbo run build --filter=@portfolio/frontend...` with
    `VITE_SITE_URL: ${{ vars.VITE_SITE_URL }}` and
    `VITE_CF_ANALYTICS_TOKEN: ${{ vars.VITE_CF_ANALYTICS_TOKEN }}` (always a production build).
    Then `tar` `frontend/dist`, write `SHA256SUMS`, and upload both.
  - `deploy`: checkout (`persist-credentials: false`), download, verify the checksum, capture the
    live headers, and run `node scripts/csp-coverage.mjs --require-enforcing frontend/dist - < "$RUNNER_TEMP/live-headers.txt"`.
    On failure, stop with "dispatch cd-infra (it chains cd-frontend)". Only then configure AWS
    (`aws-region: us-east-1`) and run
    `node scripts/frontend-deploy.mjs frontend/dist "$RUNNER_TEMP/live-headers.txt"`.
  - Resolve the `aws-actions/configure-aws-credentials` (v6.3.2 at writing) and
    `actions/download-artifact` SHAs with `gh api repos/<action>/git/ref/tags/<tag>`. Dereference
    annotated tags through `gh api repos/<action>/git/tags/<sha>`. Check the inputs against the
    action README at that tag (Context7 `/aws-actions/configure-aws-credentials`).
- [x] **Step 4:** `pnpm test:tools` should pass and `actionlint` should be silent.
- [x] **Step 5:** Run the full gate and commit `feat(cd): deploy the frontend from main through prod`.

**Implemented (2026-12-09, branch `feat/frontend-cd`):** F-03 (`f30265a`), F-01 (`3854a9b`), F-02
(`13d60ff`), the archive check `scripts/artifact-archive.mjs` (`9ed85df`, also a control path), the
workflow (`0098643`) and the README (`9847b52`), then R-02 (`90f8e02`), R-01 (`bef3256`) and the
G3 review's CD-01 to CD-03 (`f464090`, `a90f1ed`, `9aecb47`). Action pins:
`configure-aws-credentials` v6.3.2, `upload-artifact` v7.0.2, `download-artifact` v8.0.2.
actionlint 1.7.12 is silent except `unexpected key "queue"`, which predates GitHub's `queue: max`.
Deviations: `workflow_call` requires the `PORTFOLIO_AWS_ACCOUNT` secret (cd-infra passes it);
`first-publication` keeps the populated-site check even when `/about` returns 200.

**Differential review of the G3 branch (2026-12-09,
[report](../../security-audits/PORTFOLIO_FRONTEND_CD_DIFFERENTIAL_REVIEW_2026-12-09_D3D1475.md),
`d51d173..d3d1475`):** two medium findings and one low, all amended:

- **CD-01 (medium), an interrupted first publication blocked both retries. Amended (`f464090`).** The
  guard keyed on the root `index.html` while the preflight probes `/about`. First publication is now
  allowed iff `about/index.html` (`PROBE_KEY`, derived from `PROBE_PATH`) and
  `_release/frontend.json` are both absent: while the probed page is missing `/about` errors and only
  first publication proceeds; once it exists `/about` returns 200 and the normal mode proceeds. The
  reviewer's pending marker would need new `_release/` permissions and another toolkit update; F-04's
  pending state stays with I1b.
- **CD-02 (medium), a merge could credit the wrong run as successor. Amended (`a90f1ed`).**
  Detection and successor candidates follow `main`'s first-parent line (merge commits, where push
  runs live), the current `GITHUB_RUN_ID` never counts, and a skip reports the matched run's ID and
  SHA. Tested with a real divergent merge.
- **CD-03 (low), the checksum wasn't bound to the extracted file. Amended (`9aecb47`).**
  `artifact-archive.mjs --sha256sums` requires one manifest line naming the archive and hashes the
  exact file it lists and extracts; the separate `sha256sum -c` is gone.

**Follow-up review (2026-12-09,
[report](../../security-audits/PORTFOLIO_FRONTEND_CD_FOLLOW_UP_2026-12-09_5C72ECC.md),
`d3d1475..5c72ecc`):** all three verified, no new merge blocker, 259 tool tests passed. Its rollout
observations:

- **Cached error after an interrupted first publication. Runbook amended.** Once
  `about/index.html` exists, CloudFront can still serve the earlier probe's cached error, so both
  modes refuse until it expires. Both fail closed, so no code change. The README now says to wait
  for `/about` to return 2xx with the enforcing header before the normal run.
- **Release-record evidence. Added to the verification below.**
- **F-04 stays open for I1b.** No change.

**Deviation (owner's direction, 2026-12-09): every job that reads a value is tied to an
environment.** The owner created `prod-build` (only `main`, no reviewer, branch policy only) and
copied in the build inputs: the variables `VITE_SITE_URL`, `VITE_CF_ANALYTICS_TOKEN`,
`HOSTED_ZONE_ID`, `PORTFOLIO_RELEASE_AGE_RECIPIENT` and the secret `PORTFOLIO_AWS_ACCOUNT`. The
`cd-frontend.yml` build job and the `deploy.yml` build job now declare
`environment: { name: prod-build, deployment: false }`. They still have no `id-token` and no AWS
access. Putting them in `prod` would have meant a second approval per run and would have exposed
deploy values to `pnpm install` and the build. `deployment: false` (Actions, March 2026) keeps the
values and protection rules without a deployment record, and it needs no custom protection rule.
`prod` keeps `PORTFOLIO_AWS_ACCOUNT` for the deploy job. `ci.yml` reads nothing and stays without an
environment, because a `main` policy would block pull-request CI. The tests assert the
`prod-build` block on every CD build job and on the release build. After both builds pass on
`prod-build`, the owner deletes the repository-level copies. Part H's `cd-backend` build inherits
the same assertion. H and I add their values to the environment of the job that reads them, never
to the repository.

**Verification (operator):** After merging, `gh workflow run cd-frontend.yml --ref main`, approve
`prod`, then `gh run watch <id> --exit-status`. `curl -sI https://iwamototech.ca/about/` should show
`cache-control: public, max-age=0, must-revalidate`, and a hashed `/static/` file should show
`immutable`. `curl -sI https://iwamototech.ca/about | node.exe scripts/csp-coverage.mjs frontend/dist -`
on the deployed commit's build exits 0. `AWS_PROFILE=admin pnpm assets:sync --dry-run` should show
no changes, proving media was untouched. The deploy step log reports completion after the
`_release/frontend.json` upload; read the record back
(`aws s3 cp s3://<site bucket>/_release/frontend.json - --profile admin`) and confirm its commit and
digest match the run.

**G3 result (2026-12-10): passed.** Merging PR #41 (`b78bcdc`) started push run 48456636829.

- **Build:** ran in `prod-build` and passed. It created no deployment record, so
  `deployment: false` took effect.
- **Deploy:** ran in `prod` after the owner's approval.
  - Freshness proceeded, as this was the newest commit.
  - The preflight passed in normal mode: `/about` returned 200 with the enforcing CSP, and the CSP
    covered the build.
  - It assumed `gh-frontend`, and the log ends with `Deployed to the site bucket; invalidation …
completed.`
- **Checks:**
  - `/about/` returned `200` with `public, max-age=0, must-revalidate`.
  - `/static/index-BnmFPuPO.js` returned `200` with `public, max-age=31536000, immutable`. The
    root `/` gives no bundle to grep, because it redirects to the home page with a 301 by design,
    so the file was named directly.
  - `csp-coverage.mjs` against a local build of `b78bcdc` (the `prod-build` values) exited 0.
  - `_release/frontend.json` records commit `b78bcdc…`, 4 routes, the
    `https://static.cloudflareinsights.com` origin and 1 inline-script hash. Its digest equals
    the local build's `treeDigest` exactly, so the build is reproducible.
  - `assets:sync --dry-run` listed no `(dryrun)` operations, so media was untouched.
- **Repository level emptied (2026-12-10):** the owner deleted the repository-level copies, and
  `gh variable list` and `gh secret list` are now empty. `deploy.yml`'s build hasn't run in
  `prod-build` yet. At the next release, a missing value there shows up as an empty
  `HOSTED_ZONE_ID` or account at synth, and the fix is to set it in `prod-build`. G4 is next.

### Task G4: drop the BucketDeployment permissions

After the G1 release has executed, and before H1 where possible (it frees inline-policy space):

- [x] Remove the `InvokeDeploymentProvider` Sid, and the `SiteDeploy*AwsCliLayer*` resources from
      `DeploymentLayers`, in `portfolio-execution-policy.json`. Drop the whole Sid if only
      `${AppStackName}-*` layers remain unused. Replace the test
      `the execution role can publish the BucketDeployment CLI layers it creates`
      (`policy.test.mjs:328`) with `the execution role has no BucketDeployment permissions`. Record
      the resolved inline size from `policy.test.mjs:1057` before and after in the PR.
- [x] Update the first-deployment sentence in `infra/bootstrap/README.md`. Run the full gate and
      commit `fix(toolkit): remove BucketDeployment permissions`. Then the toolkit review flow, with
      no parameter overrides. Expected change set: only `Modify CloudFormationExecutionRole`
      (`Replacement: False`).

**Implemented (2026-12-10, branch `fix/toolkit-drop-bucketdeployment`, `e1f8d0c`):**

- **Policy:** both Sids are gone. `DeploymentLayers` went whole, because the synthesized
  `PortfolioStack` creates no `AWS::Lambda::LayerVersion` and no `Custom::CDKBucketDeployment`. The
  `PortfolioSecurityValidationStack` template in `cdk.check.out` still has them, but it is a stale
  file from an older synth: both stacks come from the same code.
- **Inline size:** the resolved application policy went from 8,899 to 8,213 characters (limit
  10,240).
- **Test:** `the execution role has no BucketDeployment permissions` checks four things: neither
  Sid, no `CustomCDKBucketDeploy`, `AwsCliLayer` or `:layer:` resource, and no Lambda invoke or
  layer action. It fails against the old policy. test:tools passes at 259, infra at 108.
- **Toolkit update:** `aws cloudformation deploy` keeps the previous value of every parameter it
  isn't given, so `SiteBucketName` and the other live values stay. Besides the one `Modify` row,
  the three managed-policy attachments `Ref` the role. If they appear, they must be
  `Dynamic` re-reads with no property change.
- **Validation toolkit:** none is configured. A validation account's toolkit must not get this
  policy while its stack still holds BucketDeployments, because deleting them invokes the
  provider. Release the G1 code there first.

**Live (2026-12-10):** PR #43 (`3f0a059`) merged.

- **Change set:** created without parameter overrides. It held exactly one row,
  `Modify CloudFormationExecutionRole` (`Replacement: False`, scope `Properties`). The
  policy attachments showed no re-reads. Every parameter matched its live value, including
  `SiteBucketName`, `AllowWildcardIds=false` and `FreezeAssets=false`.
- **Executed:** `toolkit_wait=0`.
- **Read-back:** `ApplicationResources` holds 23 Sids, without `InvokeDeploymentProvider` or
  `DeploymentLayers`.

Part G is complete.

**Follow-up (optional):** the Sid `ContactAndDeploymentFunctions` still names the deleted
deployment functions. Its scope, `function:${AppStackName}-*`, is still needed for the contact
function. Rename it to `ContactFunctions` with the next toolkit change; on its own, a rename
isn't worth a toolkit update.

---

## Part H — Backend CD (#9 Backend)

### Task H1: `live` alias as the CloudFront origin

Do G4 first where possible.

**Files:**

- Modify: `infra/lib/constructs/contact-service.ts`. Add `readonly live: Alias` with `aliasName: 'live'`
  and `version: new Version(this, 'InitialVersion', { lambda: this.fn })`. The fixed logical ID
  matters: CloudFormation never republishes that version, so later stack updates never move `live`.
  Backend CD owns it. Say so in a comment.
- Modify: `infra/lib/portfolio-stack.ts` (`FunctionUrlOrigin.withOriginAccessControl(contact.live.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM }))`;
  new output `ContactFunctionName`)
- Modify: the execution role's grants for the F0 actions for Version, Alias, Url and Permission
  that `ContactAndDeploymentFunctions` lacks (for example `lambda:PublishVersion`, `CreateAlias`,
  `UpdateAlias`, `DeleteAlias`, `GetAlias` and `ListVersionsByFunction`; same resource pattern):
  - in `infra/bootstrap/portfolio-execution-policy.json`, only if the resolved inline application
    policy stays at or below 9,740 characters (a ≥ 500-character margin under 10,240;
    `policy.test.mjs:1057`);
  - otherwise in a new `infra/bootstrap/portfolio-contact-release-policy.json`, as managed policy
    `ContactReleaseProvisioningPolicy` (`portfolio-${Qualifier}-contact-release-${AWS::Region}`)
    attached through `Roles: [CloudFormationExecutionRole]`, like `AlarmProvisioningPolicy`.
- Test: `infra/test/portfolio-stack.test.ts` and `infra/bootstrap/policy.test.mjs`

- [x] **Step 1: Failing tests:**
  - `it('serves the contact API through the live alias URL')`: one `AWS::Lambda::Alias` named
    `live` whose `FunctionVersion` is `GetAtt` of the one `AWS::Lambda::Version`. One
    `AWS::Lambda::Url` with `Qualifier: 'live'`. The CloudFront `lambda:InvokeFunctionUrl` and
    `lambda:InvokeFunction` permissions target the alias. A `ContactFunctionName` output exists.
  - Keep the existing `lambda:InvokeFunctionUrl` assertions at line 363 onward and adapt them. The
    validation-stack name test still passes.
  - Policy: `it('the execution role can manage the contact alias and versions')` pins the exact F0
    action union. `it('the inline application policy keeps a 500-character margin')` asserts the
    resolved length ≤ 9,740, and if the managed policy is used, a size test like the alarm policy's.
- [x] **Step 2:** Infra tests and `pnpm test:tools` should fail.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Both suites pass. In the `synth:check` diff, expect adds `Version`, `Alias`, `Url`
      (qualified) and permissions; remove the unqualified `Url` and its permissions; and modify
      the `Distribution` origin domain. Also record the template-level dependency chain from
      `ContactFunction` to the alias, URL, permissions and distribution in the PR: I1's post-H1
      fixture is checked against it.
- [x] **Step 5:** Run the full gate and commit `feat(infra): route CloudFront to the contact live alias`.

**Rollout (operator):** the toolkit review flow (policy change only: `Modify CloudFormationExecutionRole`,
or `Add ContactReleaseProvisioningPolicy`), then the operator release. Step 4's change set is
expected. A `Replacement: True` on the `Distribution` means stop. After executing, README Releasing
step 4's unsigned check against the **new** URL (`get-function-url-config --qualifier live`) should
return 403, and the live form should deliver one email.

**Implemented (2026-12-10, branch `feat/contact-live-alias`):** `a5b3200` (alias, policy), then
`2caf1f5` (staged cutover, after the review below).

- **Policy:** the new actions went inline, because the margin allowed it.
  - The statement is renamed `ContactAndDeploymentFunctions` → `ContactFunctions` (G4's
    follow-up, done with this toolkit change).
  - It gains `PublishVersion`, `ListVersionsByFunction`, `CreateAlias`, `GetAlias`,
    `UpdateAlias` and `DeleteAlias` on the same `function:${AppStackName}-*`. That pattern already
    covers a version's qualified ARN for its `DeleteFunction`, and the `Url` and `Permission`
    actions were already granted.
  - The resolved inline policy grows from 8,213 to 8,337 characters.
  - Tests: `the execution role can manage the contact alias and versions` pins the 25-action list
    and checks that no other statement grants `lambda:`. The old size test is replaced by
    `the inline application policy keeps a 500-character margin` (≤ 9,740).
- **Staged origin:** `portfolio.contactOrigin` (`ContactOrigin` in `config.ts`) is required and
  has no default. `cdk.json` sets it to `function`. The stages are:

  | Stage                 | CloudFront calls     | URLs and grants                         |
  | --------------------- | -------------------- | --------------------------------------- |
  | `function`            | the function URL     | both, the alias pair unused             |
  | `alias-with-fallback` | the `live` alias URL | both, the function pair is the rollback |
  | `alias`               | the `live` alias URL | the alias URL and its pair only         |

- **Grants:** the stack removes the two grants that `FunctionUrlOrigin` adds and owns
  CloudFront's grants itself, one pair per URL for as long as the URL exists:
  - `ContactLiveCloudFrontInvokeUrl` and `…Invoke` on the alias `Ref`.
  - `ContactFunctionCloudFrontInvokeUrl` and `…Invoke` on `GetAtt Function.Arn`.

  They never use the URL's `FunctionArn` attribute, whose qualifier the docs don't specify.
  The stack throws unless it finds exactly the origin's two grants to remove.

- **Tests:**
  - `creates the live alias on one fixed version that stack updates never move`.
  - The `contact origin stages (H1-01)` suite: the origin URL per stage, the grants on every URL
    that exists, and `never changes a URL or grant while the origin moves`. The last asserts that
    `alias-with-fallback` has `function`'s URLs and grants byte for byte, and that `alias` keeps
    a subset of them.
  - `requires a named contact origin stage`.
  - The `cdk.json` test, which expects `function`.
- **Stage 1 (`function`) `synth:check` diff against `main`:**
  - Add `ContactInitialVersion3FD99A5E`, `ContactLiveCA6364C0`, `ContactLiveFunctionUrl8E249A5B`
    and the four grants above.
  - Remove the origin's two auto-generated grants. CloudFormation deletes them in its cleanup
    phase, after the identical function grants exist.
  - Modify `CDKMetadata` and add the `ContactFunctionName` output.
  - **The distribution is unchanged.** A change set that modifies it means stop.
- **Dependency chain, for I1's post-H1 fixture:**
  - The function leads to the version (`FunctionName: Ref`), then the alias (`FunctionName: Ref`,
    `FunctionVersion: GetAtt Version.Version`), then the alias URL (`TargetFunctionArn: GetAtt
Function.Arn`, `DependsOn` the alias).
  - The grants take `FunctionName` from the alias `Ref` or the function ARN, and `SourceArn` from
    the distribution `Ref`.
  - In `alias-with-fallback`, the distribution reads its origin domain from
    `GetAtt ContactLiveFunctionUrl….FunctionUrl`.
- **README:**
  - _Contact origin_ documents the stages, the alias-grant read-back (`get-policy --qualifier
live`), the probe and the rollback.
  - Releasing step 4 reads the origin from the distribution and, from `alias-with-fallback` on,
    compares `live` with `$LATEST`: `CodeSha256` and H2's configuration fields, by name only.
  - The Releasing intro is stage-aware.
- **Rollout order:**
  1. The toolkit update (`Modify CloudFormationExecutionRole` only).
  2. The stage-1 release, which is also the first `deploy.yml` build in `prod-build`.
  3. After it, step 4's unsigned check reads the function URL from the distribution and should
     return 403, and the form should deliver one email.

**Differential review of H1
([report](../../security-audits/PORTFOLIO_CONTACT_LIVE_ALIAS_DIFFERENTIAL_REVIEW_2026-12-09.md),
`49345d7..2f5f655`):** one high and one medium finding, both amended in `2caf1f5`.

- **H1-01 (high): CloudFront could reach the alias URL before Lambda granted it. Amended.** The
  grants' `SourceArn` references the distribution, so a change set that swaps the origin and the
  grants replaces the grants only after the distribution update. Making the distribution depend
  on the grants would be a cycle. Now no stage moves the origin and creates its grants in the
  same update, as described above, and `alias-with-fallback` keeps an origin-only rollback.
- **H1-02 (medium): a contact fix could release while `live` kept the old version. Amended.** The
  cutover is gated on backend CD (Task H4's precondition). Until then, the origin stays on the
  function URL, and releases keep serving `$LATEST` as before.
  - From `alias-with-fallback` on, release step 4 compares `live`'s build with `$LATEST`'s, and
    the README says a fix isn't live until they match.
  - Pre-cutover, H3's `update-function-code` changes the served `$LATEST` before its smoke test.
    That's how a release behaves today, and H4's precondition requires one H3 run that promoted
    `live`.
  - **Follow-up review**
    ([report](../../security-audits/PORTFOLIO_CONTACT_LIVE_ALIAS_FOLLOW_UP_2026-12-09_76D545D.md),
    `2f5f655..76d545d`): it confirmed both findings resolved for H1. It asked that H4's
    preflight compare configuration as well as code, because matching `CodeSha256` can leave
    `live` on stale settings after a configuration-only release. Amended: step 4 and H4's
    precondition compare `CodeSha256` plus H2's configuration fields, and print field names only.
  - The review's alarm observation stays open: an origin 403 isn't a function metric, so the
    Lambda alarms miss it. H4's probe covers the cutover window.

**Live (2026-12-10, stage `function`):** PR #45 (`5bae167`) merged.

- **Toolkit:** change set `…-1796876499` held only `Modify CloudFormationExecutionRole`
  (`Replacement: False`). Its parameters were identical to G4's. Executed with `toolkit_wait=0`.
  The read-back shows `ContactFunctions` with exactly the 25 pinned actions.
- **Release:** `deploy.yml` run `48471721012` was the first build in `prod-build`, and it passed.
  The change set `portfolio-5bae1671a5fa-48471721012-…` held 10 rows:
  - `Add` `ContactFunctionCloudFrontInvokeUrl`, `ContactFunctionCloudFrontInvoke`,
    `ContactInitialVersion3FD99A5E`, `ContactLiveCA6364C0`, `ContactLiveCloudFrontInvokeUrl`,
    `ContactLiveCloudFrontInvoke` and `ContactLiveFunctionUrl8E249A5B`, all `Replacement: None`.
  - `Remove` the origin's two `SiteDistributionOrigin2Invoke…` grants.
  - `Modify CDKMetadata` (`Conditional`).
  - No distribution row, and no `ContactFunction` row, since the bundle was unchanged.
- **Freeze, verify and execute:** frozen, `release:verify` printed `Verified …` with exit 0,
  executed, then publication reopened (`reopen_wait=0`).
- **Checks:**
  - `/` returned 200 to `/about`.
  - The Lambda URL read from the distribution, still the function URL, returned 403 unsigned.
  - The alias policy holds `lambda:InvokeFunctionUrl` and `lambda:InvokeFunction` for
    `cloudfront.amazonaws.com` on distribution `E27OCT3LYYRD8V`. H4's preflight already passes.
  - The owner confirmed that one form submission delivered one email.

H1 is complete for stage `function`. H2 is next. The I1 fixture still needs the first release
that carries a contact-code change after the cutover.

**Post-H1 change-set shape (agent):** the first operator release after H1 that carries a contact-code
change records its `describe-change-set` rows (action, type, logical ID, replacement, each detail's
`Evaluation`/`ChangeSource`) in this plan, with ARNs and values elided. I1 turns it into its second
fixture.

### Task H2: deploy script

**Files:**

- Create: `scripts/backend-deploy.mjs`
- Test: `scripts/backend-deploy.test.mjs`

**Interfaces:**

- `smokeEvent(): object`: the `invoke-local.cjs` event shape with `body: '{}'` and an
  `x-amz-content-sha256` header of the SHA-256 of `{}`.
- `assertSmoke(payload: { statusCode: number }): void` throws unless `statusCode === 400`.
- `deployFunction({ zipPath, stack, aws }): { functionName, previous, version, reused }` runs, in order:
  1. `describe-stacks` (`ContactFunctionName`). It throws "PortfolioStack is updating; re-run
     after the infra release" while `StackStatus` ends in `_IN_PROGRESS` (review finding 4).
  2. `get-alias live`.
  3. `update-function-code --zip-file fileb://…` (no `--publish`), then `wait function-updated-v2`.
  4. `publish-version`. Lambda publishes a new version only when the code or configuration
     changed since the last version. AWS doesn't document what the response holds when nothing
     changed (seventh review), so the response is only a hint.
  5. **Find and verify the version independently** (seventh review). Read `$LATEST` with
     `get-function-configuration`. The candidate is the response's `Version` if it's numeric,
     and otherwise the highest version from `list-versions-by-function`. Read the candidate with
     `get-function-configuration --qualifier <n>`. Promote it only if **both** hold:
     - its `CodeSha256` equals the base64 SHA-256 of the zip and `$LATEST`'s `CodeSha256`;
     - its configuration equals `$LATEST`'s: `Environment`, `MemorySize`, `Timeout`, `Role`,
       `Runtime`, `Handler`, `Architectures`, `Layers`, `LoggingConfig`, `Description` and
       `EphemeralStorage`.

     If the candidate fails, check the other versions newest first and take the first one that
     passes. `reused` is true when that version existed before step 4. If none passes, it throws
     "No published version holds this build and configuration", and `live` is untouched. The
     comparison happens in memory: `gh-backend` already has these read actions, its job is behind
     the `prod` reviewer, and no configuration value is printed (see the no-print test).

  6. `invoke --qualifier <version> --cli-binary-format raw-in-base64-out`, then `assertSmoke`.
  7. `update-alias --function-version <version> --description "commit <sha> verified <iso-time>"`
     (`<sha>` from `GITHUB_SHA`, `<iso-time>` taken after step 4). A reused version whose
     configuration matches `$LATEST` reflects every earlier update, so "verified" is the time I1b
     compares with the function's `LastUpdatedTimestamp`.

  The alias description is the backend's release record (fourth review, finding 1). I1b reads it
  with `GetAlias`, which returns no configuration. It prints
  `Rollback: node scripts/backend-deploy.mjs rollback <previous>`.

- `rollback({ version, stack, aws })` runs `update-alias` to that version.
- CLI: `node scripts/backend-deploy.mjs deploy <zip>` and `node scripts/backend-deploy.mjs rollback <version>`.

- [x] **Step 1: Failing tests:**
  - `it('records the commit on the alias')`: `update-alias` carries `--description commit <sha> verified <time>`,
    with a time no earlier than the `publish-version` call,
    and `rollback` sets `--description "rollback to <version> from <previous>"` (follow-up: deploy appends `previous <n>`). That has no commit, so I1b reports
    the backend as pending until a forward deploy. A rollback is a deliberate incomplete state.
  - `it('reuses a verified version when nothing changed')`: `publish-version` returns version 8,
    which already exists, while `live` is on 7. Version 8's code and configuration both match.
    The call smoke-tests 8 and moves `live` to 8, with `reused: true`.
  - `it('does not trust the publish response')`: `publish-version` returns `$LATEST`, or a
    version whose configuration differs. The call finds the matching version by listing, or
    throws when none matches.
  - `it('refuses a version with another build or configuration')`: a `CodeSha256` mismatch, and
    separately an `Environment` mismatch, each throw before `invoke`, with no `update-alias`.
    The thrown message names the field only, never its value.
  - `it('never prints a configuration response')`: `update-function-code`, `publish-version` and
    `get-alias` responses are captured and parsed for `Version`, `CodeSha256` and
    `FunctionVersion` only. A stubbed response whose
    `Environment` holds a marker value never reaches stdout, stderr or the step summary (spy on
    all three). The same responses carry the owner and sender addresses (fifth review, finding 1).
  - `it('smoke-tests the new version before moving live')`: the order of calls, with `invoke`
    carrying `--qualifier 7` before `update-alias … 7`.
  - `it('leaves live untouched when the smoke test fails')`: a stubbed invoke returning 502 throws,
    and there's no `update-alias` call.
  - `it('rolls back to the recorded version')`.
  - `it('waits for no stack update')`: `UPDATE_IN_PROGRESS` throws before `update-function-code`.
  - `it('the smoke request has no side effects')`: the event body is `{}`, which the backend
    validation rejects with 400.
- [x] **Steps 2–4:** Fail, implement with built-ins only, pass.
- [x] **Step 5:** Commit `feat(release): publish, smoke-test and promote the contact Lambda`.

**Implemented (2026-12-10, branch `feat/backend-deploy`, `04b8ffe`):** `scripts/backend-deploy.mjs`
and its 17 tests, plus a case in `contact.lambda.spec.ts`: the real handler answers the smoke body
`{}` with 400 and makes no S3 or SES call. Mutation checks were run because the script was written
before its tests. Removing the configuration comparison, the smoke test, the stack-status guard or
the reuse flag each fails tests. test:tools now passes 277.

Deviations:

- **Smoke event shape:** `smokeEvent()` uses the Lambda Function URL event shape, the one
  CloudFront's origin sends and the backend spec uses. `invoke-local.cjs` uses the older API
  Gateway shape.
- **`--query` on every Lambda call:** each call limits its response with `--query`, which is
  stricter than parsing the full response for a few fields. `get-function-configuration` asks for
  `CodeSha256` plus the configuration fields above. A test checks every call, and the CLI test spies
  stdout, stderr and the step summary for a marker in `Environment` and for the account ID.
- **Concurrent-update guard:** before checking candidates, the script refuses unless `$LATEST`
  holds the uploaded zip (`CodeSha256`). A concurrent update then fails with a clear error rather
  than "no version matches".
- **Rollback guard:** `rollback` accepts only a published version number, which it checks with
  `list-versions-by-function` before `update-alias`.
- **Commit guard:** `deploy` refuses unless `GITHUB_SHA` is a 40-character lowercase SHA.
- **Testable CLI:** `main(argv, { aws, env, log, error })` is exported. On success, the step summary
  reads `Promoted new|reused version <n> to live (previous <m>).` followed by the rollback command.

**Security review (2026-12-09,
`docs/security-audits/PORTFOLIO_BACKEND_DEPLOY_DIFFERENTIAL_REVIEW_2026-12-09_2770449.md`):** one
high, four medium and two low findings. All are fixed; H2-06 keeps one deliberate limit.

- **H2-01 (high), fixed by order and a gate:** in the `function` stage CloudFront calls
  `$LATEST`, so `update-function-code` served the candidate before its smoke test. The order
  is still needed even though CI's zip turned out byte-identical to CDK's asset (both come from
  `zipDirectory`; H3 live showed one `CodeSha256` across versions 1–3). That was assumed
  otherwise here, but any upload of different code would have served before its smoke test. The
  stack now outputs
  `ContactOrigin`, and `deploy` and `rollback` both refuse unless it is `alias-with-fallback`
  or `alias`. A missing output (any stack released before this change) refuses too. **H4 now
  runs before H3**: `live` is version 1, which the H1 release published from the same asset as
  `$LATEST`, so the cutover changes no served code. Between H4 and H3, the emergency path for a
  backend fix is this script run by the operator with admin credentials, which is H1-02's
  reviewed operator procedure.
- **H2-02 (medium), fixed:** `get-alias` reads `RevisionId` too, and `update-alias` passes it as
  `--revision-id`. `publish-version` passes `--code-sha256` (the zip's) and `--revision-id`
  (`$LATEST`'s, read in the verification step). A concurrent upload, configuration change, deploy
  or rollback fails with `PreconditionFailedException` instead of being overwritten. The
  `$LATEST` check now runs before publishing. Tests: "publishes only the $LATEST it verified" and
  "moves live only from the version it read".
- **H2-03 (medium), fixed:** `rollback` accepts a published version only if its configuration
  equals `$LATEST`'s (field names on refusal) and it passes the smoke test again, then moves
  `live` conditionally. A version that failed smoke fails it again, and one from before a
  configuration change is refused: roll forward instead. It also refuses the version `live` is
  already on.
- **H2-04 (medium), fixed:** `assertSmoke` requires status 400 and a JSON body with `ok: false`,
  `message: 'Validation failed'` and a non-empty `fieldErrors` entry for `name`, `email` and
  `message`. Its messages are fixed strings, so no response text reaches the log. Malformed CLI
  output fails the same way. The backend spec asserts the same body from the real handler.
- **H2-05 (medium), fixed:** `COMPONENT_PATHS.backend` lists `scripts/backend-deploy.mjs` and
  `scripts/cd-freshness.mjs` beside `cd-backend.yml`, with a supersession test.
- **H2-06 (low), fixed with a limit:** `CONFIG_FIELDS` adds `KMSKeyArn`, `VpcConfig`,
  `TracingConfig`, `DeadLetterConfig`, `FileSystemConfigs`, `SnapStart`, `PackageType` and
  `ImageConfigResponse`; missing fields compare as null. A test holds Releasing step 4's list
  equal to it. Defended: `RuntimeVersionConfig` stays out, because Lambda moves `$LATEST`'s
  runtime patch by itself and every older version would then be refused. Lambda's
  `ConfigSha256` isn't used: nothing here has verified what it covers, and there's no
  non-production account to check it in.
- **H2-07 (low), fixed:** the printed rollback command names the stack when it isn't
  `PortfolioStack`.

test:tools passes 285; the script has 25 tests.

**Security review follow-up (2026-12-10,
`docs/security-audits/PORTFOLIO_BACKEND_DEPLOY_FOLLOW_UP_2026-12-10_ADAF35B.md`):** H2-01 and
H2-03 were partially resolved, and H2-02's upload was still unconditional. H2-04, -05 and -07 were
resolved, and the H2-06 limits were accepted. Now:

- **H2-01:** the script writes only when the stack is `CREATE_COMPLETE`, `UPDATE_COMPLETE` or
  `UPDATE_ROLLBACK_COMPLETE`. Failed and unrecognized states refuse, whatever `ContactOrigin` says.
  It then reads CloudFront itself: every Lambda origin of the distribution (`DistributionId`
  output) must be `live`'s function URL (`get-function-url-config --qualifier live`). That's why
  `gh-backend` gains `lambda:GetFunctionUrlConfig` and `cloudfront:GetDistribution` (second
  follow-up: it was `GetDistributionConfig`), a
  toolkit update before H3. The README now puts the cutover before backend CD, gives the
  pre-cutover comparison its own entry point, and prints `origin: alias|function` in Releasing
  step 4. It defines one procedure, under which origin changes (releases) and backend writes never
  overlap, and it documents the operator's backend deploy between H4 and H3.
- **H2-02:** the upload is now conditional too. `update-function-code` passes the `$LATEST`
  `RevisionId` read just before it, so all three writes are conditional.
- **H2-03:** routine rollback goes only to the version recorded in the alias description. A
  forward deploy writes `commit <sha> verified <time> previous <n>`, where `<n>` is the version
  that served before it. The operator must name that version. It must still match `$LATEST`'s
  configuration and pass the smoke test, and the alias write stays conditional. A rollback records
  no predecessor, so a second rollback refuses. Older and never-promoted versions refuse too.
  Exceptional recovery is a forward deploy of a revert commit. There's no bootstrap record for
  version 1: until the first forward deploy there's nothing to roll back to, and that deploy
  records version 1. A release that changes the function's configuration blocks rollback until
  it's promoted, deliberately: rolling back would revert that change. The README's _Backend
  rollback_ states the policy.
- **H2-05:** H3's trigger bullet now names `COMPONENT_PATHS.backend`.
- **H2-06:** the `CONFIG_FIELDS` comment names the projection, and when to revisit it.

test:tools passes 290; the script has 30 tests. Mutation checks: disabling the CloudFront comparison, the stable-status
list or the recorded-target check each fails a test.

**Second follow-up (2026-12-10,
`docs/security-audits/PORTFOLIO_BACKEND_DEPLOY_FOLLOW_UP_2026-12-10_F021C22.md`):** H2-01's cutover
fixes and H2-02's conditional upload were confirmed. Two changes:

- **Same-version retry (H2-03):** a retry whose verified version was already on `live` wrote
  `previous <its own version>`, which lost the real target. Rollback to that version would then
  "succeed" without changing anything. Now a same-version deploy keeps the recorded predecessor,
  or records none if there was none, and its summary then says so. `rollback` refuses the version
  `live` is on. Regression tests cover the retry followed by a rollback to the original
  predecessor, and a retry with no record.
- **Propagation (H2-01):** the reviewer asked that `Deployed` be confirmed before H3. The script
  now enforces it: it reads `get-distribution`, which returns the status together with the
  origins, and refuses unless the status is `Deployed`. `gh-backend`'s grant changes from
  `GetDistributionConfig` to `GetDistribution`. It isn't deployed yet, so there's nothing to
  migrate. The README's resume check names it too.

test:tools passes 293; the script has 33 tests. Mutation checks: dropping the preserved predecessor, the current-version
guard or the `Deployed` check each fails a test.

### Task H3: `cd-backend.yml`

**Preconditions:** H4 is done (H2-01), and a toolkit update has granted `gh-backend`
`lambda:GetFunctionUrlConfig` and `cloudfront:GetDistribution` (H2 follow-ups): the script
reads both before any write, so without them every run fails closed. In the operator handoff,
`get-distribution` reports `Status: Deployed` before H3's first run.

- [x] Same structure and tests as G3. Triggers: `push` paths `COMPONENT_PATHS.backend` plus G2b's `SHARED_PATHS` (verify the trigger list against `scripts/cd-freshness.mjs` when it lands), `workflow_dispatch` (input `rollback-to`, optional version number), and
      `workflow_call`, which Part I uses. `build` runs `pnpm turbo run build --filter=@portfolio/backend...`,
      zips `backend/dist/apps/contact` with `zipDirectory` from `scripts/release-assembly.mjs`
      (`node -e`), and writes `SHA256SUMS`. `deploy` uses `environment: prod` and role `gh-backend`,
      and runs `deploy` or `rollback`. Commit `feat(cd): deploy the contact Lambda through the live alias`.

**Verification (operator):** dispatch, approve, watch. `aws lambda get-alias --function-name <fn> --name live --profile admin`
shows the new version. One live form submission yields one email. Then dispatch with
`rollback-to=<previous>` and confirm the alias moved back. Then, as a **gate before Part I**
(seventh review), **re-run the original deploy run**
(same commit, same zip). This is the retry case where the desired version already exists but
`live` isn't on it (sixth review). Expected: the summary says "reused version <n>", no new
version appears (`aws lambda list-versions-by-function --function-name <fn> --profile admin --query 'Versions[].Version'`,
which prints only the version numbers), the smoke test passes, and `live` is back on `<n>`.

**Precondition (H2-01):** H4 is done, so the stack's `ContactOrigin` output is
`alias-with-fallback`. Before that the script refuses. The form then reaches `live`, so H3's email
checks the version it promoted.

**Implemented (2026-12-10, branch `feat/cd-backend`):** `.github/workflows/cd-backend.yml`
joins the generic CD workflow test through its existing `cd-backend` row: triggers, permissions,
`prod-write`, freshness first, gated steps, OIDC only and the one secret. A test of its own
covers the rest. There's a README _Backend CD_ section and a test for it.

Deviations:

- **The build tars; the deploy job zips.** The generic test requires `artifact-archive.mjs` to
  verify the artifact before use, and that script handles tar archives. So `build` tars
  `backend/dist/apps/contact` (the directory `infra/bin/app.ts` hands to CDK, which a test
  asserts) and checksums the tar. `deploy` verifies and unpacks it, then zips it with
  `zipDirectory` (`node -e`) into `$RUNNER_TEMP/contact.zip`. The zip is deterministic, so a
  re-run of the same commit yields the same `CodeSha256`, which is what the reuse gate depends on.
- **Control paths:** `COMPONENT_PATHS.backend` adds `scripts/artifact-archive.mjs` and
  `scripts/release-assembly.mjs`, which decide the bytes the deploy job sends. The push paths
  match it exactly, and supersession tests cover both.
- **Rollback dispatch:** `rollback-to` is a string input defaulting to empty. The build still runs,
  because `deploy` needs it and job-level conditions are refused by the generic test. The deploy
  step runs `rollback` when the input is set, and `deploy` otherwise.

**Before the first run:** the toolkit update granting `gh-backend` `lambda:GetFunctionUrlConfig`
and `cloudfront:GetDistribution` (H2's `toolkit.mjs`, already on `main`). Without it the script
fails before any write. Merging this PR starts a run, since the workflow file is one of its own
push paths. Leave that run waiting for approval until the toolkit update is done.

**Live (2026-12-10):** the toolkit update ran first (`toolkit_wait=0`). A read-back of
`gh-backend`'s policy showed `lambda:GetFunctionUrlConfig` and `cloudfront:GetDistribution`.
Merging #50 (`7be0d8e`) started `cd-backend` run `48597295312` and a `cd-frontend` run (#50
changed `scripts/cd-freshness.mjs`, a frontend deploy control). The backend's deploy job queued in
`prod-write` first, so it ran first, and the frontend's no-op redeploy followed.

- **Deploy:** `Promoted new version 2 to live (previous 1).` The alias description is
  `commit 7be0d8e… verified 2026-12-10T16:52:46.479Z previous 1`, step 4 printed
  `live (version 2) matches $LATEST`, and one form message delivered one email.
- **Rollback:** a `rollback-to=1` dispatch moved `live` to 1, with `rollback to 1 from 2`.
- **Reuse gate: failed.** Re-running `48597295312` printed `Promoted new version 3 to live
(previous 1).` Versions 1, 2, 3 and `$LATEST` share one `CodeSha256`, and versions 2 and 3
  match in every configuration field (including `RuntimeVersionConfig`). So the build is
  reproducible, and so is the zip: CI's equals CDK's. What failed was the assumption that Lambda
  doesn't publish when nothing changed. Lambda publishes after any `update-function-code`, even
  of identical bytes: each upload moved `LastModified`, and `publish-version` added a copy. Version 2
  repeats version 1 for the same reason. Nothing unsafe went live: version 3 passed the smoke
  test before `live` moved, and it holds the same code and configuration.
- **Fix (branch `fix/backend-reuse`):** `deploy` uploads only when `$LATEST` holds other code,
  conditional on the `RevisionId` it read. It then reuses the newest published version that holds
  this build and `$LATEST`'s configuration, and publishes only when none does. Publishing keeps
  its preconditions and the listing check. The test stub now follows Lambda's rule: a version
  only if `$LATEST` changed since the last publish, with any upload counting. Regression tests
  replay the live sequence (versions 1 and 2 of one build, `live` rolled back to 1): the re-run
  reuses 2, with no upload, no publish and `previous 1`. A deploy, rollback and re-run of one
  build publishes once. Against the merged script, these and the strengthened reuse test fail
  (version 3 again); with the fix they pass.
- **Review of the fix (2026-12-10):** two findings, both fixed.
  - **P2:** reuse skips `publish-version`, and with it that call's `$LATEST` revision check. So
    `deploy` now re-reads `$LATEST` after the smoke test, just before moving `live`. It refuses
    if an update is in progress (`State`/`LastUpdateStatus`), or if the code or any
    `CONFIG_FIELDS` value differs from the snapshot the version was checked against. Without a
    publish, it also refuses if the `RevisionId` moved. After a publish only the content counts:
    Lambda doesn't document whether publishing moves `$LATEST`'s revision, so a revision check
    there could refuse every deploy that publishes. The commit's "verified" time is taken after
    this re-check.
  - **P3:** `list-versions-by-function` returns each version's `CodeSha256`, so only versions of
    this build get a configuration read. A new build reads none before publishing, where it
    used to read one per historical version while holding `prod-write`.
  - Mutation checks: dropping the re-check, its revision clause or the digest filter each fails
    a test. The script has 38 tests.
- **Re-run the gate after the fix merges:** dispatch `cd-backend` (deploy, from `main`). The
  merge itself starts a run, since `scripts/backend-deploy.mjs` is a push path, and that run
  serves as the gate. `live` is on 3 with `previous 1`, so expect
  `Promoted reused version 3 to live (previous 3).` ("previous" is where `live` was) and
  `Rollback: … rollback 1`: version 3 is the newest match, and the alias already on it keeps its
  record. Then dispatch `rollback-to=1` and re-run that deploy. Expect
  `Promoted reused version 3 to live (previous 1).`, and still only versions 1–3.
- **Gate passed (2026-12-10, after #51 merged as `66c911f`):**
  - The merge run printed `Promoted reused version 3 to live (previous 3).` and
    `Rollback: node scripts/backend-deploy.mjs rollback 1`. A `rollback-to=1` dispatch printed
    `Rolled live back to version 1 (was 3).`
  - Re-running the merge run printed `Promoted reused version 3 to live (previous 1).`
  - `list-versions-by-function` still shows only `$LATEST`, 1, 2 and 3, and `live` is on 3 with
    `commit 66c911f… verified 2026-12-10T17:34:11.308Z previous 1`.

  H3 is complete, and the reuse gate before Part I is met. H5 (`alias`) can follow once
  `alias-with-fallback` has been stable for at least a week (from 2026-12-10), with backend CD in
  use.

### Task H4: contact origin cutover (`alias-with-fallback`)

Runs **before H3** (H2-01): backend CD can't write safely while CloudFront calls `$LATEST`.

**Precondition (H1-02, as amended by H2-01):**

- H2 is merged. Its stack adds the `ContactOrigin` output, which arrives with this release.
- `live` serves the released build and configuration: Releasing step 4's comparison prints
  `live (version 1) matches $LATEST`. It covers `CodeSha256` and H2's configuration fields, so
  a configuration-only change counts too (follow-up review). Nothing has written `$LATEST` since
  the H1 release published version 1. If it doesn't match, stop: the cutover would change served
  code.

- [x] **Step 1:** Before the PR, run _Contact origin_'s alias-grant read-back. Expect two
      statements for `cloudfront.amazonaws.com`, each ending in the stack's `DistributionId`.
- [x] **Step 2:** A one-line PR sets `portfolio.contactOrigin` to `alias-with-fallback`, and the
      `cdk.json` test expects it. Commit `feat(infra): cut the contact origin over to the live alias`.

**Preconditions verified (2026-12-10, after H2 merged):** the comparison printed
`live (version 1) matches $LATEST`. The alias read-back showed `lambda:InvokeFunctionUrl` and
`lambda:InvokeFunction` for `cloudfront.amazonaws.com`, both on `E27OCT3LYYRD8V`. H2's merge also
started a `cd-frontend` run, because `scripts/cd-freshness.mjs` is one of its deploy controls.
That's expected: it redeploys the same build and moves the frontend release record forward.
Approve it outside the H4 release window.

- [x] **Step 3 (operator release):** the change set must have exactly these rows:
  - `Modify SiteDistribution390DED28`, `Replacement: False`. The only template change is
    `Origins[1].DomainName`.
  - The four alias records (`AliasA…`, `AliasAAAA…`) as `Modify`, each with
    `ChangeSource: ResourceAttribute`, `Evaluation: Dynamic` and
    `CausingEntity: SiteDistribution390DED28.DomainName`. CloudFormation lists every reference to
    a modified distribution's domain name; the records' template doesn't change. (Corrected at
    release: the gate first named `CDKMetadata`, which a context-only change leaves alone.)

  Any `Lambda::Url` or `Lambda::Permission` row means stop. Start _Contact origin_'s probe
  before executing, and keep it running for 20 minutes after `UPDATE_COMPLETE`.

- [x] **Step 4:** Every probe line is 400. Then:
  - Releasing step 4: the unsigned check against the origin read from the distribution, now the
    alias URL, returns 403.
  - One form submission delivers one email.
  - `get-alias live` shows the promoted version.

  On any 403, the rollback is a one-line PR setting `function`, and its change set is the
  reverse origin-only modify, with the same four dynamic alias-record rows.

**Live (2026-12-10):** release run `48587323430` from `25d066d` (#48's merge). The change set
had five rows: the distribution's `DirectModification` of `DistributionConfig`, and the four
alias records as dynamic `ResourceAttribute` re-evaluations of its `DomainName`. A path-only
diff of the deployed and prepared templates showed exactly
`Origins.1.DomainName…Fn::GetAtt.0` (the function URL's logical ID becoming the alias URL's) and
`Outputs.ContactOrigin`. Freeze `toolkit_wait=0`, `release:verify` verified 2 frozen objects
and 1 change-set asset reference, `stack_wait=0` at 11:11:23. The probe ran from 11:09:34 to
about 11:35, every line 400. Afterwards:

- `ContactOrigin` is `alias-with-fallback`.
- The unsigned request to the origin returns 403.
- `origin: alias`, and the distribution is `Deployed`.
- `live` is on version 1.

One form message delivered exactly one email. Publication reopened (`reopen_wait=0`).

Before this, H2's merge started `cd-frontend` (`scripts/cd-freshness.mjs` is one of its deploy
controls). It was approved and deployed before the release, not during it.

### Task H5: remove the function URL (`alias`)

After H4 has been stable for at least a week, with backend CD in use:

- [ ] A one-line PR sets `portfolio.contactOrigin` to `alias`, and the `cdk.json` test expects it.
      Commit `chore(infra): remove the contact function URL fallback`.
- [ ] **Operator release:** the change set must have exactly these rows:
  - `Remove ContactFunctionFunctionUrl51DE4E10`.
  - `Remove ContactFunctionCloudFrontInvokeUrl` and `Remove ContactFunctionCloudFrontInvoke`.
  - `CDKMetadata`, if the construct set's metadata changes.

  A distribution row means stop. Run the probe for 5 minutes, then Releasing step 4.

---

## Part I — Infra CD (#9 Infra)

### Task I1: guard and pipeline mode in `prepare-release.mjs`

**Review 2026-12-08 (M-01, blocking for I4):** `release:verify` must also verify the change set's
stack and parameter inputs. On a pipeline update, `OwnerEmail`, `SenderEmail` and both SES
identity flags must equal the live stack's values (previous values), compared without printing
them. Any parameter change goes only through a reviewed operator release. First confirm in the
validation account how `DescribeChangeSet` reports previous and `NoEcho` values. Add a regression
test: matching template, matching frozen assets, one unexpected parameter, so verify must fail.
Also add a masked parameter comparison to README step 3's operator review.

**Files:** `scripts/prepare-release.mjs`, `scripts/deploy-assembly.test.mjs` and the fixture
`scripts/fixtures/change-set-contact-code.json` (the 11-row shape; logical IDs from today's
template, ARNs and values elided)

**Interfaces:**

- `guardChangeSet(changeSet): { tripped: boolean, reasons: string[], reevaluated: string[] }`
  (Decision 5):
  - A row is **re-evaluated only** (amended by the I1-02 review and follow-up below) when it's
    `Modify`, `Replacement` isn't `True`, and every `Details[]` entry is `Evaluation: Dynamic` and
    names a value that is proven fixed: a `ResourceAttribute` `<source>.<attribute>` or a
    `ResourceReference` `<source>` (its Ref), where the source's type (from its row, or the reviewed
    template when it has none) lists that attribute or Ref as fixed, and the source keeps its
    physical identity (no row but present in the template, `Replacement: False`, or itself proven).
    Such rows go to `reevaluated` and never trip, including `AWS::Lambda::Permission` and
    `Replacement: Conditional`. Any other dynamic row is judged by the rules below.
  - Every other row trips on: any `Remove`; `Replacement` `True` or `Conditional`; `ResourceType`
    starting `AWS::IAM::`, or equal to `AWS::Lambda::Permission`, `AWS::S3::BucketPolicy` or
    `AWS::SNS::TopicPolicy`; any `AWS::SES::EmailIdentity` change.
  - Each reason is `<Action> <ResourceType> <LogicalResourceId>`.
- `siteEdgeChanged(changeSet): boolean`: true when a row with a `Static` detail modifies
  `AWS::CloudFront::ResponseHeadersPolicy` or the `AWS::CloudFront::Function` whose logical ID
  starts `SiteSpaRewrite` (Decision 4).
- `prepareContext(env): 'operator' | 'pipeline'`. It returns `operator` when `GITHUB_ACTIONS` is
  unset. It returns `pipeline` only when `GITHUB_ACTIONS === 'true'`,
  `PORTFOLIO_PIPELINE_PREPARE === 'true'` and `GITHUB_WORKFLOW_REF` ends with
  `/.github/workflows/cd-infra.yml@refs/heads/main`. Otherwise it throws the existing
  "Use an AWS operator session to prepare releases." error.
- `cdkPrepareArgs({ stack, name, parameters }): string[]`. In pipeline mode, `parameters` is `{}`,
  so there are no `--parameters` and CDK's default `--previous-parameters` reuses the owner and
  sender values.
- In pipeline mode the script appends `has-changes=true|false` (`false`, with no ARN and exit 0,
  when CDK reports no changes or the change set fails with "didn't contain changes"),
  `change-set-ref=<name>/<uuid>` (the ARN without the account; see I1-01 below),
  `guard=tripped|clean`,
  `lambda-changed=true|false` (an Add, Remove, replacement or `Static` Modify of the contact
  function, logical ID `ContactFunction…`; see I1-05) and
  `site-edge-changed=true|false` to `$GITHUB_OUTPUT`, and the reasons plus the re-evaluated rows to
  `$GITHUB_STEP_SUMMARY`.

- [x] **Step 1: Failing tests:**
  - One per tripping rule, each with a `Static` detail.
  - `it('the recorded contact-code change set is clean')`: the 11-row fixture (`ContactFunction`
    and both `CDKBucketDeployment`s `Modify` with `Static` details; the function URL, both
    `Lambda::Permission`s (`Replacement: Conditional`), the distribution and four
    `AWS::Route53::RecordSet`s `Modify` with only `ResourceAttribute`/`Dynamic` details) gives
    `guard=clean`, with 8 `reevaluated` rows and `lambda-changed=true`.
  - `it('a Static change to a Lambda permission still trips')`.
  - `clean` covers a CloudFront-only `Modify`.
  - `siteEdgeChanged` is true for a `Static` headers-policy change and false for the fixture.
  - After H1's post-release record: `it('the post-H1 contact-code change set is clean')` with that
    fixture.
  - `it('an empty change set is a successful no-op')`: both no-change signatures give
    `has-changes=false`, no `change-set-ref` and exit 0.
  - `prepareContext` rejects the wrong workflow ref, a non-main ref and a missing flag.
    `cdkPrepareArgs` in pipeline mode contains no `--parameters`.
  - The existing `inspectChangeSet` tests stay green (exit code 2 behavior unchanged for operators).
  - `guard <file>` CLI: trips on `change-set-g1-removals.json` with exactly its `Remove` rows, and is
    clean on the 11-row contact-code fixture. It makes no AWS call.
- [x] **Steps 2–4:** Fail, implement, pass. Tests are in `scripts/prepare-release.test.mjs` (27).
- [ ] **Step 5:** Commit `feat(release): guard change sets and allow prepare from the infra pipeline`.
- [x] **Step 6 (M-01):** the parameter check in `release:verify` and README step 3.

**M-01 probe 2026-12-10 (production stack, never executed, deleted):** a change set with the
previous template and every parameter `UsePreviousValue=true` failed with "didn't contain
changes". Its `DescribeChangeSet` output:

- `UsePreviousValue` is absent from every parameter, so "the pipeline used previous values" can't be
  read back. The check compares results instead.
- `CreateOwnerSesIdentity` and `CreateSenderSesIdentity` return their plain values (`false`), so they
  are compared directly with `describe-stacks`.
- `OwnerEmail` and `SenderEmail` return `****`. Both always reach the function's environment and
  its SES conditions, so a changed email always produces a `ParameterReference` detail naming it.
  H4's operator prepare passed both emails explicitly and produced none, so an explicit value equal
  to the live one isn't reported as a change.
- `BootstrapVersion` returns its SSM name, compared directly.

`checkParameters` (in `verify-release-assets.mjs`) requires the change set's keys to equal the
reviewed template's, and each to be unchanged against the live stack. A changed visible value, a
`ParameterReference` detail, or an added or removed key counts as a change, and every change must
be named in `PORTFOLIO_PARAMETER_CHANGES`. Only an operator can set it: `release:verify` refuses
it under GitHub Actions. Verify also requires the change set's `StackName` to equal the target
stack. It prints names and statuses only.

**Review 2026-12-10 (`docs/security-audits/PORTFOLIO_INFRA_GUARD_DIFFERENTIAL_REVIEW_2026-12-10_72B5D86.md`):**

- **I1-01 (medium), masked ARN as a job output. Fixed.** Pipeline mode outputs
  `change-set-ref=<name>/<uuid>` instead of the ARN. `release:verify` accepts that reference (or
  a full ARN for the operator), checks its shape, and rebuilds the ARN from the trusted account and
  region. I4 passes the same reference to verify and execute. A test asserts no 12-digit run
  appears in any output. The GitHub handoff itself is an I4 acceptance test.
- **I1-02 (medium), dynamic rows suppressing review. Fixed, with the noise exception kept but
  proven.** A dynamic-only row is exempt only when every causing entity is a fixed attribute
  (`Arn`, `DomainName`, `FunctionArn`, `FunctionUrl`, `Id`) or the Ref of a resource that keeps
  its physical identity in this change set: no row, `Modify` with `Replacement: False`, or itself
  proven (cycles fail). Then the referenced value is the same after execution, so no property
  changes and nothing is recreated. A replaced or conditionally replaced source, an attribute
  outside the list, or a missing or malformed cause trips the normal rules. The proof is the
  narrowing the review asked for, so guarded types aren't tripped unconditionally. A contact code
  release always re-evaluates both CloudFront invoke permissions off `ContactFunction.Arn`. Tripping
  them would make every code release a guarded dispatch and teach the reviewer to approve guarded
  dispatches routinely. The CDK metadata exemption is limited to `Conditional`. The contact-code
  fixture's reconstructed `RequiresRecreation` was corrected to `Always` for the function URL and
  both permissions.
- **I1-03 (medium), masked parameters reported unchanged. Fixed.** A hidden value is `unchanged`
  only with a witness: an unconditional template resource that uses it (a Ref or `${name}` in
  `Fn::Sub`) and already exists (no row, or a `Modify` row, whose details list every changed
  property). Otherwise the value is `unverified`, which fails like a change unless named.
  The pipeline also passes no parameters, so CDK keeps the previous values by construction, and
  verify is the independent check. Tests cover an Add-only consumer, an add plus remove, a Modify
  consumer, a conditional-only consumer and a named override.
- **I1-04 (low), missing plan as a no-op. Fixed.** `preparedOutcome` reports no changes only on
  CDK's own no-change line or an empty-set `FAILED` reason. A `ChangeSetNotFound` without CDK's
  line, any other describe error, or a status other than `CREATE_COMPLETE` with
  `ExecutionStatus: AVAILABLE` fails. Prepare now keeps CDK's stderr, where CDK reports.
- **I1-05 (low), lifecycle rows and flags. Fixed.** Add, Remove and replacement rows set the flags
  as well as `Static` modifies. `lambda-changed` is scoped to the contact function, which backend
  CD promotes, so G1's handler removal doesn't set it.

**Follow-up 2026-12-10 (`docs/security-audits/PORTFOLIO_INFRA_GUARD_FOLLOW_UP_2026-12-10_BE7363C.md`):**

- **I1-02, attribute stability by type. Fixed.** `STABLE_VALUES` lists, per resource type, whether
  its Ref and which `Fn::GetAtt` attributes stay fixed while the resource isn't replaced:
  `AWS::Lambda::Function` (Ref, `Arn`), `AWS::Lambda::Url` (`FunctionArn`, `FunctionUrl`),
  `AWS::Lambda::Alias` (Ref, `AliasArn`), `AWS::CloudFront::Distribution` (Ref, `DomainName`,
  `Id`). No custom resource type is listed. The source's type comes from its row, or from the
  reviewed template when it has none, and the two must agree. A source with no row must exist in
  the template, so without the template (the offline CLI without its optional template argument)
  such a source isn't proven. A `ResourceAttribute` detail must name `<source>.<attribute>` and a
  `ResourceReference` detail a bare `<source>`. Every hop of a chain needs the same evidence.
  Prepare reads the reviewed template from the verified assembly and passes it to the guard. The
  four fixtures keep their verdicts, because every source in them has its own row.
- **I1-03, inactive references and detail-less rows. Fixed.** A witness must use the parameter
  directly: a value that is exactly `{ "Ref": <name> }`, reached from `Properties` through plain
  keys and array indexes, with no intrinsic function on the path (`Fn::If`, `Fn::Sub`,
  `Fn::Join` and the rest don't count). A Modify row counts as a witness only when it has details.
  Verify names the witness path. On today's template both emails are witnessed by the function
  role's SES policy conditions (`ses:Recipients`, `ses:FromAddress`). The before/after behavior
  (that a changed email puts a `ParameterReference` on that resource) is confirmed by the
  changed-value probe recorded below.

**Changed-value probe 2026-12-10 (production, previous template, never executed, deleted):**
`OwnerEmail` set to a placeholder, every other parameter `UsePreviousValue=true`. The change set
was `CREATE_COMPLETE`/`AVAILABLE` with 12 rows. Three carry `Static ParameterReference OwnerEmail`:
the witness `ContactFunctionServiceRoleDefaultPolicyE28D1695` (`PolicyDocument`), the contact
function (`Environment`) and the alarm subscription (`Endpoint`, `Replacement: True`). So the
verifier reports `OwnerEmail changed`, and the guard trips on the policy and the subscription. The
other nine rows (4 alias records, both fallback CloudFront permissions, both function URLs, the
distribution) are dynamic re-evaluations off `ContactFunction1CFEEAD3.Arn`,
`ContactLiveFunctionUrl8E249A5B.FunctionUrl` and `SiteDistribution390DED28.DomainName`, and the
type-aware proof accepts all nine. Saved, sanitized, as
`scripts/fixtures/change-set-owner-email-probe.json`: the first alias-era fixture with recorded
details. Both scripts have regression tests against it.

**Follow-up 2026-12-10 (`docs/security-audits/PORTFOLIO_INFRA_GUARD_FOLLOW_UP_2026-12-10_83BA388.md`):**
I1-02 and I1-03 resolved, and I1 ready to push. The review's advisory was that a release that
rewires a witness should also be checked against the deployed template. That is now enforced: the
verifier reads the stack's deployed template (`get-template --template-stage Original`, covered
by the existing `readStack` grant), and a witness must have the same resource, type, no
condition, and the same direct-use path there. Otherwise the value is `unverified`. On today's
template both emails are still witnessed. The hosted handoff remains an I4 acceptance check.

**Deviations recorded 2026-12-10:**

- `AWS::CDK::Metadata` is exempt from the `Conditional`-replacement rule. Every recorded change set
  shows it as `Replacement: Conditional`, and it carries no runtime behavior.
- G1's recorded change set trips on its 7 `Remove` rows **and** the static
  `Modify AWS::S3::BucketPolicy SiteSiteBucketPolicy0953BA94` (the bucket policy dropped the
  deployment role's grant). The step above expected only the removals. Tripping it is correct.
- The four fixtures (`change-set-{contact-code,g1-removals,h1-alias,h4-cutover}.json`) are
  reconstructed from the change-set tables recorded during G1, H1 and H4. Only H4's `Details` were
  queried directly. The others follow the recorded Static/Dynamic split. ARNs are `<elided>`.
- The post-H1 contact-code fixture waits for the first code release after H1. The H4 fixture
  covers the alias-era re-evaluation of the 4 alias records in the meantime.
- A `ChangeSetNotFound` after CDK ran counts as a no-change result only when CDK's own output
  also reported no changes (I1-04 below).

### Task I1b: deployment state (fourth review, finding 1; fifth review)

**Review 2026-12-09 (G preparation follow-up, F-04, blocking):** a frontend deploy that fails after
its first upload leaves the previous `_release/frontend.json` readable while the origin serves a
mixed tree. Before I1b treats the record as live-state evidence, the deploy marks the release
incomplete from its first mutation until the final record (for example, it deletes or rewrites the
record first, or writes a pending marker), and I1b treats that state as pending. Test: an existing
record, a deploy that fails after a partial upload, then I1b reports the frontend pending.

The state is derived from non-sensitive records and live, public facts. It never reads the
function configuration (fifth review, finding 1) and never depends on `Stacks[].ChangeSetId`,
which AWS documents as optional (fifth review, gap 1). The reference point is the run's own commit
`R` (`GITHUB_SHA`). `complete` only trusts that reference after `execute` succeeded, or when
there was nothing to execute (fifth review, gap 2). So "the stack is at `R`'s template" holds
whenever the check matters.

**Files:** `scripts/deploy-state.mjs` and `scripts/build-digest.mjs` (built-ins only), with
`scripts/deploy-state.test.mjs` and `scripts/build-digest.test.mjs` (inject `aws`, `git` and
`fetch`)

**Interfaces:**

- `treeDigest(dir): string` is the SHA-256 over the sorted `<relative path>\0<sha256 of content>\n`
  lines of every file under `dir`. `release-build.yml` outputs `frontend-digest` =
  `treeDigest(frontend/dist)` of the build it packaged. G2's deploy writes the same function's
  result into the release record.
- `pendingDeploys({ aws, git, fetch, ref, expectedFrontendDigest }): { frontend, backend, reasons }`:
  - **frontend** is pending when any of these holds:
    1. `_release/frontend.json` is missing;
    2. **incompatible edge:** the live CSP (`fetch` the headers of `/about`, then `cspFromHeaders`)
       doesn't cover the record's `inlineScriptHashes` and `scriptOrigins`, or the live rewrite
       function's routes (`cloudfront get-function --stage LIVE`, `deployedRoutes`) don't include
       the record's `routes`;
    3. **different build** (fifth review, finding 2; sixth review): the recorded commit is `R`
       **or an ancestor of `R`**, and the recorded `digest` differs from
       `expectedFrontendDigest`. This covers newer frontend source, and also a build-variable
       change with no frontend commit at all. For example: the live build is from A, a docs-only
       commit B lands, `VITE_SITE_URL` changes, and the build at B has different canonical URLs
       under the same CSP and routes. A Git path check would see nothing. It replaces the earlier
       Git path rule and same-commit rule;
    4. the recorded commit isn't on `main`.

    A recorded commit that is a descendant of `R` is checked by rule 2 only: it's newer than
    this run, and its own build was right for its own commit.

  - **backend** is pending when any of these holds:
    1. the `live` alias description has no `commit <sha> verified <time>` (a forward deploy writes
       `commit <sha> verified <time> previous <n>`; a rollback writes `rollback to <n> from <m>`);
    2. the recorded commit is an ancestor of `R`, and `git log <recorded>..R -- <G2b backend paths>`
       is non-empty;
    3. **configuration or code changed after the live version was published:**
       `describe-stack-resource --logical-resource-id <contact function>` reports a
       `LastUpdatedTimestamp` later than the recorded verified time. The version is a snapshot of
       `$LATEST` at publish time, so a later CloudFormation update to the function never reached
       `live`. This replaces the configuration comparison, and reads only a timestamp;
    4. the recorded commit isn't on `main`.
  - Unknown answers (an API error, an unparsable record) make the component pending. The check
    never passes on an unknown answer.
- CLI: `node scripts/deploy-state.mjs <ref> <expected-frontend-digest> [--require-none]` appends
  `backend-pending` and `frontend-pending` to `$GITHUB_OUTPUT` and the reasons to
  `$GITHUB_STEP_SUMMARY`. With `--require-none`, it exits 1 when either is pending. It prints no
  AWS response body.
- Both jobs that run it check out with `fetch-depth: 0`, so the ancestry checks have the history
  (fifth review, gap 1).

- [x] **Step 1: Failing tests:**
  - `treeDigest` is equal for the same tree in any file order, and differs on one changed byte or
    one renamed file.
  - Each pending reason on its own, for both components. A recorded commit newer than `R` with a
    compatible edge isn't pending. Only `infra/` commits since the recorded commit, with no later
    function update, aren't pending.
  - `it('two builds of one commit with different inputs')`: the record's commit equals `R`, and
    the digests of two fixture dists that differ only in an analytics token attribute differ.
    Frontend is pending, and becomes not pending once the record carries the expected digest.
  - `it('a build variable changed after a docs-only commit')`: the record's commit is an ancestor
    of `R` with only `docs/` commits between them. The fixture dists differ only in a canonical
    URL, under the same CSP and routes. Frontend is pending.
  - `it('a newer frontend commit with an identical build')`: the record's commit is an ancestor,
    a frontend commit lies between, and the digests are equal (for example, a comment-only
    change). Frontend isn't pending.
  - `it('never reads the function configuration')`: the injected `aws` throws on
    `get-function-configuration`, `get-function` and `list-versions-by-function`, and every test
    still passes.
- [x] **Step 2 (agent, no credentials): determinism.** Build `@portfolio/frontend` twice from a
      clean checkout with the same env, and compare `treeDigest`. They must be equal, or rule 4
      would fire on every run. If they differ, find the varying file with `diff -r` and **stop**:
      the owner decides between making that output deterministic and narrowing the digest.
- [x] **Steps 3–5:** Fail, implement, pass. Commit `feat(release): derive pending deploys from public records and the live edge`.

**Recorded 2026-12-10:**

- **Determinism.** Two builds of `e2a07a0` (`frontend/dist` and `dist-ssr` removed before each, the
  same `VITE_SITE_URL` and a placeholder `VITE_CF_ANALYTICS_TOKEN`) gave identical trees: 17 files,
  digest `172375da…`, and `diff -rq` was silent. No checkout path appears in the output. The one
  time-dependent value is the footer year in the prerendered pages (`© <span>2026</span>`). From 1
  January a fresh build differs from the live one, so the frontend reads as pending until it is
  redeployed. That is correct, because the live footer is stale. A build that straddles midnight
  UTC on 1 January is the only case where two builds of one input differ.
- **F-04.** `deploySite` writes `{ commit, digest, pending: true }` to `_release/frontend.json`
  after both guards and before the first upload, and the complete record last. The frontend role
  may overwrite the record but not read or delete it, so the marker is an overwrite. First
  publication skips the marker: its precondition is an absent record, and a pending marker left
  by an interrupted first run would block both retry modes (CD-01). An absent record already reads
  as pending. Tests: the order of writes, only a pending record after a failure at any upload
  step, a complete record last on the re-run, and no marker in first publication.
- **Deviations.**
  - The live-CSP check compares the record's `inlineScriptHashes` and `scriptOrigins` with the
    `script-src` tokens of the CSP that `cspFromHeaders` reads from a `HEAD` of
    `https://iwamototech.ca/about` (`redirect: manual`, as `curl -sI`). It has its own directive
    parser, so `csp-coverage.mjs` (a frontend CD control) is unchanged.
  - `ContactFunction1CFEEAD3` is pinned by a new `infra/test/portfolio-stack.test.ts` case, since
    rule 3 of the backend reads its `LastUpdatedTimestamp` by that ID.
  - A recorded commit unrelated to `R` (neither ancestor nor descendant) is pending for both
    components. A rollback description (`rollback to <n> from <m>`) is pending under backend rule 1.
  - The setup read (stack outputs for the bucket and function name) failing makes both pending.
  - The tests' `treeDigest` cases already existed from G2 (`build-digest.test.mjs`).

**Differential review 2026-12-10 (`docs/security-audits/PORTFOLIO_DEPLOY_STATE_DIFFERENTIAL_REVIEW_2026-12-10_95745CD.md`):**

- **DS-01 (medium), the frontend could read as current without a healthy, enforcing edge. Fixed.**
  The reader uses the publisher's gate, `enforcingCspFromHeaders`: a 2xx with exactly one enforcing
  `Content-Security-Policy`. A redirect, an error status or a Report-Only policy alone reads as
  unknown, so the frontend is pending. Fetch joins repeated headers with `, `, so each policy is put
  on its own line first, and two enforcing policies read as ambiguous. The comparison is the new
  `requirementProblems` in `csp-coverage.mjs`: the policy half of `coverageProblems`, run on the
  record's `inlineScriptHashes` and `scriptOrigins`. It covers the hashes and origins in
  `script-src`, the beacon endpoint in `connect-src` (the beacon is recognized by its origin, since
  a record keeps origins only), no `https://` origin for a build without external scripts, and no
  unsafe keyword. Existing records need no new field.
- **DS-02 (medium), a merge could hide a backend change. Fixed.** The backend history check is
  `git log --first-parent`, as cd-freshness reads main (CD-02), so each merge is diffed against
  its first parent. A real-git test merges a topic that never touched `backend/` while resolving
  `backend/` to the topic's older tree: plain `git log` shows nothing, `--first-parent` shows the
  merge, and the reader reports the backend pending.
- **DS-03 (low), a partial record schema. Fixed.** `recordShape` accepts exactly the two shapes the
  publisher writes: `{ commit, digest, pending: true }`, or the five complete fields with no
  `pending`. Commits and digests must be strings, hashes `'sha256-…'`, origins bare `https://`
  origins and routes absolute paths. Anything else, including a `pending` other than `true`, is
  malformed, and so pending. Existing complete records (which omit `pending`) are unchanged.
- **Linked F-04 test.** It starts from a bucket holding a complete record, runs `deploySite` until
  the page copy fails after the bundle upload, and feeds the stored record to the reader. The
  reader reports "a frontend deploy started and did not finish".
- **I4 concurrency.** `complete` joins `prod-write`, recorded in I4.
- **Follow-up 2026-12-10 (`…/PORTFOLIO_DEPLOY_STATE_FOLLOW_UP_2026-12-10_09DC621.md`): DS-01
  duplicate directives. Fixed.** DS-02 and DS-03 closed. Within one policy, the shared
  `directives()` parser kept the last duplicate directive, while a browser enforces the first and
  ignores later ones. It now keeps the first, with names compared case-insensitively. This also
  closes the same gap in the publisher's `coverageProblems`, which shares the parser. Tests: a
  leading narrow `script-src` (either case) fails both `coverageProblems` and
  `requirementProblems`, a later `connect-src` can't supply the beacon endpoint, and the reader
  reports the frontend pending.
- **Backend evidence.** The reader relies on the alias's writers and the stack's update time. Direct
  Lambda drift outside CloudFormation and backend CD stays outside its evidence, by the role
  boundary that keeps it away from the function configuration.

### Task I2: removed (Decision 14)

The pipeline keeps the asset freeze, so there is no unfrozen verification mode.
`scripts/verify-release-assets.mjs` stays unchanged: it always requires the freeze.

### Task I3: fetch the pinned CDK CLI

**Files:** `scripts/fetch-cdk-cli.mjs` and `scripts/fetch-cdk-cli.test.mjs`

- [x] `lockfileIntegrity(lockText: string, version: string): string` reads the `aws-cdk@<version>:`
      entry's `integrity`. The CLI `node scripts/fetch-cdk-cli.mjs <dir>` runs
      `npm pack aws-cdk@<CDK_CLI_VERSION> --ignore-scripts --json --pack-destination <dir>`, compares
      the integrity, and extracts with `tar -xzf`. It prints the absolute `package/bin/cdk` path.
      Test against a lockfile fragment and a mismatching pack. This automates README one-time
      setup step 3. Commit `feat(release): fetch the reviewed CDK CLI by lockfile integrity`.
- **Done 2026-12-10.** Besides npm's report, the script hashes the tarball on disk, requires one
  `aws-cdk@<version>` lockfile entry, refuses a non-empty directory, and lists the archive before
  extracting, refusing any member outside `package/`. tar gets only names relative to the directory,
  so Git Bash's GNU tar never reads a drive letter as a host. A real run fetched 2.1149.0 with a
  matching integrity.

### Task I4: reusable release build and `cd-infra.yml`

**Review 2026-12-08 (M-01):** the execute job doesn't run `execute-change-set` unless I1's
parameter-aware `release:verify` passes for the exact ARN from the plan job, with the freeze
active through execution and rollback.

**Follow-up review 2026-12-08 (F-01):** I4's first production run on `main` also verifies both
chained calls, `cd-infra.yml` → `cd-frontend.yml` and `cd-infra.yml` → `cd-backend.yml`. For each
chained job, print only these claims (never the token):

- `job_workflow_ref`: the called file `@refs/heads/main`;
- `workflow_ref` (the caller): `cd-infra.yml@refs/heads/main`;
- `event_name`, `ref` (`refs/heads/main`) and `environment` (`prod`);
- the assumed role ARN.

The `sub` must equal the role's trust `sub` character for character. Any mismatch stops before a
deploy step.

**Files:**

- Create: `.github/workflows/release-build.yml` (`on: workflow_call` with inputs `target`,
  `expire-messages` and `retention-days`; the current `deploy.yml` build job, unchanged in order:
  validate settings, `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm synth`,
  `node scripts/csp-coverage.mjs frontend/dist infra/cdk.out`, then
  `node scripts/release-assembly.mjs create infra/cdk.out release` and upload; outputs
  `artifact-name`, `assembly-sha256` and `frontend-digest` (I1b's `treeDigest` of `frontend/dist`)). There's no `origin-stage` input (#13).
- Modify: `.github/workflows/deploy.yml` (the `build` job becomes `uses: ./.github/workflows/release-build.yml`
  with `retention-days: 7`)
- Create: `.github/workflows/cd-infra.yml`
- Modify: `scripts/deploy-workflow.test.mjs`. Four tests move from `deploy.yml` to
  `release-build.yml`:
  `manual releases are main-only, publish artifacts and have no AWS access` (the artifact,
  `release-assembly.mjs create` and no-AWS assertions), `release builds package a strict synth,
never check-only output`, `the analytics token reaches production builds only` and
  `release builds check the strict synth CSP against the built pages`.
  `release builds have no contact origin stage` checks both files.

- [x] **Step 1: Failing tests:**
  - `deploy.yml` is `workflow_dispatch` only, keeps the main-only `if:`, and calls
    `release-build.yml` with `retention-days: 7`.
  - `release-build.yml` has no `id-token`, `environment:`, `origin-stage` or
    `PORTFOLIO_ORIGIN_STAGE`, and no `secrets.` other than the account secrets A2b introduced, which
    it declares under `on.workflow_call.secrets` and both callers pass explicitly (Decision 17). It
    keeps A2b's encrypt step and uploads only `release.tar.age`. Its steps are in the order check → strict synth → CSP coverage →
    package. `VITE_CF_ANALYTICS_TOKEN` appears exactly twice, both on the one production-only build env
    line (the key and `vars.VITE_CF_ANALYTICS_TOKEN`).
  - `cd-infra.yml`: triggers `push` paths `infra/**` (with `!infra/bootstrap/**`) and
    `workflow_dispatch` with input `allow-guarded-changes` (boolean, default false).
  - Jobs are `build` (`uses: ./.github/workflows/release-build.yml` with `target: production`,
    `expire-messages: true`, `retention-days: 1`), `plan`, `execute`, `backend` and `frontend`.
  - `plan`: `environment: prod-plan`, role `gh-infra-plan`. With that role, before chaining, it
    runs `node scripts/deploy-state.mjs "$GITHUB_SHA" "${{ needs.build.outputs.frontend-digest }}"`
    (I1b; checkout with `fetch-depth: 0`), which outputs `backend-pending` and `frontend-pending`. Then a second
    `configure-aws-credentials` step with `role-chaining: true`, `role-skip-session-tagging: true`
    and `role-to-assume …role/portfolio-portfolio-prepare-us-east-1`. It runs
    `node scripts/fetch-cdk-cli.mjs` and `node scripts/prepare-release.mjs` with
    `PORTFOLIO_PIPELINE_PREPARE: 'true'`. It fails when `guard == 'tripped'` unless
    `inputs.allow-guarded-changes`.
  - `execute`: `environment: prod`, role `gh-infra-execute` chained to
    `…portfolio-portfolio-execute-us-east-1`. It downloads the release artifact, decrypts it with
    `secrets.PORTFOLIO_PIPELINE_AGE_IDENTITY` (Decision 17), checks its
    digest, and runs `node scripts/verify-release-assets.mjs <release-dir> <commit> <run-id> <assembly-sha256> <change-set-ref>`
    with the plan job's `change-set-ref` output (I1-01: a full ARN contains the masked account, so
    GitHub would drop it from a job output). The verifier rebuilds the ARN from its trusted account
    and region, and the execute step uses that same rebuilt ARN. A missing `change-set-ref` when
    `has-changes == 'true'` fails the job,
    with the freeze required (the script's only mode), so it refuses unless
    `FreezeAssets=true` is in effect. Only then `aws cloudformation execute-change-set` and
    `wait stack-update-complete`. The workflow contains no `requireFreeze`, no freeze-skipping
    flag and no `PortfolioToolkit` call. The step summary ends with "Reopen publication:
    `FreezeAssets=false` through the toolkit review flow."
  - `plan` also outputs `has-changes` (I1: `false` when CDK reports no changes or the change set
    is empty), and `execute` has `if: needs.plan.outputs.has-changes == 'true'`, so a no-op run
    never asks for approval (review, medium 2).
  - `execute` has `concurrency: { group: prod-write, cancel-in-progress: false, queue: max }` (G3).
    The group is released when `execute` ends, before the chained jobs start, so they never wait
    on their own run. (This replaces the earlier `gh run list` check, which had a
    check-then-write race.)
  - `execute`, before verify and `execute-change-set`, runs the **re-plan check** (re-review
    finding 3; third review, finding 3). It checks out with `fetch-depth: 0` and always runs
    `node scripts/cd-freshness.mjs --refuse "$GITHUB_SHA" infra`. The `infra` paths include the
    frontend and backend paths (G2b), so this covers three cases:
    - an older infra run that would reverse a newer infra release;
    - a chained component with a newer commit;
    - a newer build whose routes or CSP hashes the older template would undo.

    If any later commit touched those paths, it refuses with "Superseded by `<sha>`: re-plan from
    main (`gh workflow run cd-infra.yml --ref main`)" and executes nothing. The check is a step of
    `execute`, so a re-run fetches `main` again and repeats it.

  - `backend`: `needs: [plan, execute]`,
    `if: always() && needs.plan.result == 'success' && (needs.execute.result == 'success' || needs.execute.result == 'skipped') && (needs.plan.outputs.lambda-changed == 'true' || needs.plan.outputs.backend-pending == 'true')`.
    So a re-plan with an empty change set (`execute` skipped) still deploys a component that an
    earlier run left behind (fourth review, finding 1), and a refused or failed `execute` never
    chains.
    `uses: ./.github/workflows/cd-backend.yml` with `chained: true`, caller `permissions: { contents: read, id-token: write }`.
  - `frontend` (Decision 4): `needs: [plan, execute]`, the same `if:` with `site-edge-changed` and
    `frontend-pending`,
    `uses: ./.github/workflows/cd-frontend.yml` with `chained: true`, the same caller `permissions`.
    (Review finding 3: the `needs` context holds only direct dependencies, so `needs: execute` alone
    would make `needs.plan.outputs` empty and both jobs would always skip. A reusable workflow's
    jobs can't have more permissions than the caller job grants, so the caller grants
    `id-token: write`, and the called workflow's own job-level `permissions` narrow it again.)
  - `complete`: `needs: [build, plan, execute, backend, frontend]`, `if: always() && needs.plan.result == 'success'`,
    `environment: prod-plan`, role `gh-infra-plan`, checkout with `fetch-depth: 0`. Two steps:
    1. **Execution happened when it had to** (fifth review, gap 2): if
       `needs.plan.outputs.has-changes == 'true'` and `needs.execute.result != 'success'`, fail
       with "The change set wasn't executed (`<result>`); the stack isn't at this commit. Re-plan
       from main." Otherwise the old stack could be healthy and the live state clean while the
       release never happened.
    2. **Nothing is pending:** `node scripts/deploy-state.mjs "$GITHUB_SHA" "${{ needs.build.outputs.frontend-digest }}" --require-none`.

    **I1b review (2026-12-10, I4 integration):** `complete` joins the writer queue,
    `concurrency: { group: prod-write, cancel-in-progress: false, queue: max }`, so no frontend or
    backend deploy can run between its reads of the record, the edge and the alias. It runs after
    both chained jobs have finished, as `needs` already requires.
    It fails with "Pending: <components>. Dispatch `gh workflow run cd-infra.yml --ref main`;
    it deploys pending components even with an empty change set."

    The run is green only when this job is.

  - A generic test over **every** workflow: each `needs.<job>` referenced in a job's `if:`, `with:`
    or `env:` names a job in that job's own `needs` list.
  - Concurrency group `cd-infra`.
  - `execute` runs `verify-release-assets.mjs` before `execute-change-set`, and the workflow never
    mentions `requireFreeze`, `FreezeAssets` as an input, or `PortfolioToolkit`.
- [x] **Steps 2–4:** Fail, implement, pass, then `actionlint`. Commit `feat(cd): prepare, guard and execute infra change sets through prod`.

**Implemented 2026-12-10, with these deviations:**

- **`release-build.yml` runs in `prod-build`.** Step 1's "no `environment:`" predates the
  2026-12-09 deviation that ties every value-reading job to an environment. Its build job keeps
  `environment: { name: prod-build, deployment: false }` and the test pins that block. Callers
  pass `PORTFOLIO_AWS_ACCOUNT` by name. That secret lives only in the environments, which GitHub
  documents as supported: the called job, which sets `environment`, receives the environment
  value. `PORTFOLIO_VALIDATION_AWS_ACCOUNT` is `required: false`, and only `deploy.yml` passes it.
- **The chained callers also grant `actions: read`.** A called job can't have more permissions
  than its caller grants, and the deploy jobs of `cd-frontend` and `cd-backend` hold
  `actions: read` for the freshness successor query. With only `contents` and `id-token`, the run
  would be rejected at startup.
- **The rebuilt ARN reaches `execute-change-set` as a step output.** `verify-release-assets.mjs`
  appends `change-set-arn=<arn>` to `GITHUB_OUTPUT`, and that output stays inside the job. The
  execute step refuses an empty value, so if GitHub ever drops the masked value, nothing
  executes. `release-assembly.mjs create` likewise writes `assembly-sha256`, and the release build
  writes `frontend-digest` with `treeDigest`.
- **F-01 is automated.** [`scripts/oidc-claims.mjs`](../../../scripts/oidc-claims.mjs) runs in
  both deploy jobs after the freshness check and before any role is assumed. It requests the job's
  own token (audience `sts.amazonaws.com`) and prints only `sub`, `job_workflow_ref`,
  `workflow_ref`, `event_name`, `ref` and `environment`. It fails on any mismatch:
  - `job_workflow_ref` must be the called file at `main`;
  - `workflow_ref` must be `cd-infra.yml@refs/heads/main` when chained, and the file itself when
    direct;
  - `ref` must be `main` and `environment` must be `prod`;
  - `sub` must be the trust's subject, built from the toolkit's `GitHubSubjectPrefix`, which a
    test ties to the policy tests.

  A following step prints the assumed role ARN (account masked). The script joins both
  components' control paths. The operator still compares the printed `sub` with the live trust on
  the first chained run.

- **`deploy-state --require-none`** now prints "Pending: <components>. Dispatch …" before
  exiting 1.
- **Fixed in passing:** `deploy.yml`'s summary line `"Artifact ID \`$ARTIFACT_ID\`"` used
  unescaped backticks, so bash ran the ID as a command. The release build escapes them.
- **`actionlint` (run by the operator, `rhysd/actionlint:1.7.12`).** 1.7.7 doesn't know
  `environment.deployment`, which 1.7.12 added. No release knows `concurrency.queue` yet, so the run
  ignores exactly that message
  (`-ignore 'unexpected key "queue" for "concurrency" section'`). The one finding, SC2016 on the
  reopen reminder's literal Markdown backticks, is suppressed in place.
- **Operator prerequisites before the first run:**
  - set `PORTFOLIO_AWS_ACCOUNT` and `PORTFOLIO_PIPELINE_AGE_IDENTITY` in `prod-plan`;
  - set `PORTFOLIO_PIPELINE_AGE_IDENTITY` in `prod`;
  - generate that pipeline key with `age-keygen`, and set its public key as
    `PORTFOLIO_PIPELINE_AGE_RECIPIENT` in `prod-build`;
  - confirm that `GitHubDeploy` is on in the toolkit, so the `gh-infra-plan` and
    `gh-infra-execute` roles and their chaining trust exist.

**Review 2026-12-10 (`docs/security-audits/PORTFOLIO_INFRA_CD_DIFFERENTIAL_REVIEW_2026-12-10_27BB7DD.md`):
conditional approval, three medium and one low. All four are fixed.**

- **ICD-01 (medium), an older plan survives a fix to an infra control. Fixed.**
  `CONTROL_PATHS.infra` names `cd-infra`'s own controls and joins `COMPONENT_PATHS.infra`. Those
  controls are `cd-infra.yml`, `release-build.yml`, `prepare-release.mjs`,
  `verify-release-assets.mjs`, `fetch-cdk-cli.mjs`, `deploy-state.mjs`, `release-assembly.mjs`,
  `artifact-archive.mjs`, `build-digest.mjs` and `cd-freshness.mjs`.
  - `execute` refuses a superseded plan as before.
  - The plan job now runs the same `--refuse … infra` check first, because an empty change set
    chains straight from the plan.
  - Tests: each control-only commit supersedes `infra` and neither component.
  - What stays as it is: re-running only a chained job later. Its component's own freshness check
    covers the controls that deploy it, while the infra controls only decided whether to chain.
  - Rollout: no `cd-infra` run exists before this merge, so no older run needs cancelling.
- **ICD-02 (medium), the no-review `prod-plan` receives the workstation's identity. Fixed.**
  - `release-build.yml` takes `encrypt-for: owner | pipeline`. `deploy.yml` encrypts to the
    owner's key, and `cd-infra` encrypts to `PORTFOLIO_PIPELINE_AGE_RECIPIENT`, a separate key.
  - The build refuses a missing pipeline key, and one equal to the owner's.
  - `prod-plan` and `prod` hold only `PORTFOLIO_PIPELINE_AGE_IDENTITY`. The owner's identity never
    enters GitHub, so an Actions job can't open an operator release.
  - The live configuration had no identity in Actions yet (`prod-plan` held no secrets), so
    nothing needs rotating.
- **ICD-03 (medium), Infra CD can switch message expiration on. Fixed through the guard.** Any
  `AWS::S3::Bucket` row with a `LifecycleConfiguration` detail, static or dynamic, trips with
  "`<row>` (lifecycle: object expiration may change)". The plan summary names the bucket. So
  turning expiration on or off, or shortening it, needs `allow-guarded-changes` after review. Tests
  cover a lifecycle-only row, a mixed row, a non-lifecycle bucket row and a non-bucket row. The
  real fixtures still pass unchanged. `cd-infra` keeps `expire-messages: true`, which is the
  production setting and `deploy.yml`'s default, and the README says so.
- **ICD-04 (low), extraction before validation. Fixed.**
  - The release build outputs `artifact-sha256` (the ciphertext) and `release-tar-sha256` (the
    plaintext tar).
  - Both consumers check the ciphertext before decrypting. They then decrypt to a private file and
    run `artifact-archive.mjs`, which checks the tar's digest and every entry type and path before
    extracting into an empty directory.
  - The identity file is removed on exit, error included.
  - The plan job assumes the prepare role only after the archive check and the CLI fetch.
  - The archive script accepted a tar built the way the release build builds it (`./` entries).

**Follow-up 2026-12-10 (`…/PORTFOLIO_INFRA_CD_FOLLOW_UP_2026-12-10_41348CE.md`): ICD-02 and ICD-04
addressed. ICD-01 and ICD-03 are now fixed too.**

- **ICD-01: an infra-control fix landing after an empty plan's check. Fixed at the deploy
  itself.**
  - `--refuse frontend|backend` (chained runs only) now checks `CHAINED_PATHS`: the component's
    paths plus `CONTROL_PATHS.infra`.
  - The chained deploy job runs that check after its own `prod` approval and before any role. A
    control fix that lands at any point before the write refuses it, and so does a job-only
    re-run, which repeats the step.
  - Direct deploys keep their component paths.
  - Tests: an infra-control commit (`deploy-state.mjs`, `cd-infra.yml`) refuses both chained
    deploys through the CLI and leaves both direct ones fresh.
- **ICD-03: dependence on CloudFormation's optional detail fields. Fails closed.** The guard also
  trips on a bucket `Modify` row with no details, or with a `Properties` detail that doesn't name
  its property. As evidence of the real shape, G1's recorded change set
  (`change-set-g1-removals.json`) holds the one real bucket row,
  `Modify SiteSiteBucket7CA177D5`, and it names its property (`Properties`/`Tags`).
  - **Second follow-up (`…/PORTFOLIO_INFRA_CD_FOLLOW_UP_2026-12-10_DDC7A88.md`):** ICD-01 closed.
    ICD-03 was still partial, because `Target` and `Target.Attribute` are optional too. A bucket
    detail missing either now trips as ambiguous. **The reviewer confirmed the fix at `3d4138b`
    (2026-12-10), so all four findings are closed.** Hosted verification remains part of rollout:
    secret placement, the first run's claims and the no-op path.
  - **Rollout, stage 1 (2026-12-10, PR #55 merged as `0cf1b8b`):**
    - Setup confirmed:
      - `prod-plan` holds `PORTFOLIO_AWS_ACCOUNT` and `PORTFOLIO_PIPELINE_AGE_IDENTITY`, and `prod`
        holds `PORTFOLIO_PIPELINE_AGE_IDENTITY`.
      - `PORTFOLIO_PIPELINE_AGE_RECIPIENT` in `prod-build` differs from the owner's. Both are
        post-quantum `age1pq1…` keys, which age v1.4.0 supports.
      - `gh-infra-plan` and `gh-infra-execute` exist. The prepare and execute roles each trust the
        operator role and their GitHub role.
    - The merge's direct runs, `cd-frontend` 48672200754 and `cd-backend` 48672200744, both
      succeeded. Their OIDC claims step printed the direct-run claims:
      - `workflow_ref` equals `job_workflow_ref` (the called file `@refs/heads/main`);
      - `event_name` is `push`, `ref` is `refs/heads/main` and `environment` is `prod`;
      - each `sub` is `repo:19CWI@70977642/my-portfolio@1478693279:environment:prod:job_workflow_ref:19CWI/my-portfolio/.github/workflows/<file>@refs/heads/main`.
    - Log scan: the backend log holds no standalone 12-digit number. The frontend log holds one,
      14 times, and it's the tail of a UUID in `actions/checkout`'s temporary credentials file
      name, not the account ID. The exact-ID count is the operator's step.
    - **Verification case 1 (no-op) passed:** `cd-infra` run 48674665696, dispatched on
      `0cf1b8b`. It was dispatched rather than triggered by a comment commit, and the result is
      equivalent.
      - `build` succeeded, encrypted to the pipeline key.
      - `plan` succeeded in about 22 seconds:
        - fresh at `0cf1b8b`, with `frontend: current` and `backend: current`;
        - the artifact passed the digest, decrypt and archive checks;
        - the prepare role and the fetched CLI ran, and it reported `No changes to prepare.`
      - `execute`, `backend` and `frontend` were skipped, and no `prod` approval was requested.
      - `complete` succeeded, with both components current.
      - The only 12-digit number in the run's logs is the `000000000000` placeholder in the
        build script's text, so the account ID count is 0.
    - **Verification case 2 (a run with changes) passed, 2026-12-11 to 2026-12-12.** It shipped
      the apex SPF record with two reversible markers. The run IDs, change-set shapes and
      deviations are in the [SES follow-ups plan](2026-12-11-ses-email-followups.md#b2-evidence-2026-12-11-to-2026-12-12).
      - Supersession: A refused after B; A′ refused without the freeze, then executed frozen.
        Sub-case D's chained frontend refused with "Superseded by `<E>`".
      - A′'s chained deploys printed `workflow_ref` = `cd-infra.yml@refs/heads/main` (F-01).
      - Not exercised, by owner decision: "Pending: backend" and its re-plan recovery. The
        same recovery path cleared a pending frontend in R′.
      - Found and fixed (#70): `actions/checkout` moves `origin/main` to the run's commit, so
        `deploy-state` reported the wrong pending reason in overtaken runs.
  - Rollout check (operator, optional now that it fails closed): when a retention change is next
    prepared on the validation stack, save its `describe-change-set` and confirm the
    `LifecycleConfiguration` detail.

**Owner sequence for a pipeline infra release (Decision 14):**

1. `plan` prepares the change set, publishes its assets and runs the guard. `execute` waits at the
   `prod` approval.
2. Before approving, the owner freezes the toolkit (`FreezeAssets=true` as the sole override,
   through the toolkit review flow) and waits for `UPDATE_COMPLETE`.
3. The owner approves `prod`. The job verifies the frozen release and executes the reviewed ARN.
   Without the freeze it refuses and executes nothing.
4. After the job (and any chained `cd-backend`/`cd-frontend`) finishes, the owner reopens
   (`FreezeAssets=false`, toolkit review flow).
5. **The release is complete only when the `complete` job is green** (third review, finding 2;
   fourth review, finding 1; fifth review). It requires a successful execute whenever there were
   changes, then reads the live state (I1b), not run results: a green
   superseded run may have deployed nothing, and a green earlier run may have published before
   the stack update. If it's red, the owner reopens (a re-plan has to publish assets), dispatches
   `gh workflow run cd-infra.yml --ref main` and follows steps 1–4 again. With an empty change
   set, `execute` is skipped and the pending components still deploy. Until `complete` is green,
   the site runs in the Decision 4 window (new edge, previous pages or function version).

While frozen, no other prepare (pipeline or operator) can publish assets. `cd-infra`'s concurrency
group keeps pipeline runs serial. Frontend and backend CD don't use the asset bucket and are
unaffected.

**Which commit may be promoted (review finding 4):**

- **Only the newest infra inputs execute.** Concurrency doesn't guarantee push order, so
  `execute` refuses whenever a later commit touched the infra, frontend or backend paths, and
  asks for a re-plan from `main` (third review, finding 3).
- **One production writer at a time.** `execute` and both deploy jobs share the `prod-write` group
  with `queue: max`, so CloudFormation and backend CD never update the contact function at once.
  The backend deploy also refuses while `PortfolioStack` is `*_IN_PROGRESS` (H2), which covers
  operator releases that run outside GitHub. (The earlier objection to a shared group, that GitHub
  cancels the older pending job, no longer applies with `queue: max`.)
- **Before execute: an infra change and its component must ship together** (re-review finding 3).
  Suppose infra run A changes the function's configuration while backend run B publishes. B's
  version captures the old configuration (a published version is an immutable snapshot of
  `$LATEST`). A then updates `$LATEST`, and if A's chained backend skipped, `live` would keep the
  old settings while A reports success. So when A would chain a component and a later commit
  touched it, `execute` refuses and asks for a re-plan from `main`. The new run builds infra and
  the component from the same newer commit.
- **After execute: a superseded chain fails, and a superseded direct deploy skips** (third
  review, finding 2). Suppose commit C lands while A executes. A's chained job then refuses and
  the run fails with the re-plan instruction, because C's own run may be unable to deploy without
  infra (for example, a new prerendered route the live rewrite function lacks), and re-running it
  would fail the same way. The re-plan from `main` builds infra and the components from C
  together. A superseded **direct** deploy still ends successfully with "Superseded by `<sha>`":
  the newer commit's run owns that deploy, and if that run can't deploy without infra, its own
  coverage or route guard says to dispatch `cd-infra`.
- Every production write still needs the owner's `prod` approval.

**Accepted window (Decision 4):** under `enforce`, between the execute and the chained frontend
upload (minutes), pages still carry the previous inline-script hash, so the theme bootstrap is
blocked until hydration. Pages still render. No transitional retained-hash list.

**Verification (operator), three separate cases (review, medium 2):**

1. **No-op.** Merge a comment in `infra/lib/config.ts`. Expected: `plan` succeeds with
   `has-changes=false` and `guard=clean`. `execute`, `backend` and `frontend` are **skipped**, no
   `prod` approval is requested, and `PortfolioStack`'s `LastUpdatedTime` is unchanged.
2. **A reversible change that exercises the freeze, both chains and supersession.** Merge change A:
   a new `Comment` on the `SiteHeadersPolicy` response headers policy and a new `Description` on
   the contact function. Expected: `guard=clean`, `has-changes=true`, `site-edge-changed=true`,
   `lambda-changed=true`, and `execute` waits for review.
   - While A waits, merge B, which touches both components (a code comment under `frontend/src/`
     and one under `backend/apps/contact/src/`). Approve B's `cd-frontend` and `cd-backend`
     deploys as they reach `prod`. Record whether they queued behind A's waiting `execute` in
     `prod-write`; either order is acceptable.
   - Approve A (no freeze needed: the re-plan check runs before verification). Expected: it
     refuses with "Superseded by `<B>`", and `PortfolioStack` is unchanged.
   - `gh workflow run cd-infra.yml --ref main` (run A′, at B or later). Approve A′ **without**
     freezing. Expected: "The asset freeze is not in effect", and nothing executed. Then freeze
     and re-run A′'s `execute`. Expected: `UPDATE_COMPLETE`. The chained `backend` publishes a version whose
     `Description` is A's (`aws lambda get-function-configuration --qualifier live --query Description`),
     the smoke test passes, `live` moves, and one form submission yields one email. The chained
     `frontend` deploys A′'s build, and `csp-coverage` against the live headers passes. Then
     reopen.
   - **Revert, with a commit landing during execute** (third review, finding 2). Revert A with
     commit R, and start the same sequence. After approving R's `execute` with the freeze on, and
     while CloudFormation is still updating (the distribution update takes minutes), merge C, a
     frontend-only code comment. Expected:
     - R's chained `backend` reaches `prod`: **reject** it, so the stack update succeeds and the
       backend fails (fourth review, finding 1).
     - R's chained `frontend` fails with "Superseded by `<C>`: re-plan from main", and the
       `cd-infra` run is **red**, not green.
     - C's direct `cd-frontend` deploys C once approved.
     - R's `complete` job fails with "Pending: backend": the contact function's
       `LastUpdatedTimestamp` (R's update to `Description`) is later than `live`'s recorded
       verified time. The frontend isn't pending: C's record is a descendant of R, and its edge
       inputs are covered by the live CSP and routes.
     - Reopen, then `gh workflow run cd-infra.yml --ref main`. Expected: `has-changes=false` (C is
       comment-only), so `execute` is skipped. `backend-pending=true`, so the chained `backend`
       still runs. Approve it: `live`'s `Description` returns to the previous value. `frontend` is
       skipped, and `complete` is green. Record the run IDs.
   - **A build variable changed after a docs-only commit** (sixth review). With no release in
     flight and `complete` green, merge D, a docs-only commit. Change `VITE_SITE_URL` to
     `https://www.iwamototech.ca`. `siteUrl.ts` normalizes trailing slashes, so the value has to
     differ in host to change the build. Then `gh workflow run cd-infra.yml --ref main`.
     Expected: `has-changes=false` (same CSP and routes), so `execute` is skipped. The plan
     reports `frontend-pending=true` with reason "different build". The chained `frontend`
     reaches `prod`: **reject** it, so the wrong URL never ships. `complete` fails with
     "Pending: frontend". Restore `VITE_SITE_URL` and dispatch again. Expected: the digest matches
     the live record, nothing is pending, no deploy is requested, and `complete` is green. That
     proves both directions without publishing the changed build.
   - The case where C can't deploy directly (a new route) is covered by G2's
     `refuses to deploy a route the live viewer function does not know` test and by the re-plan
     path. It isn't staged live, to avoid publishing a test page.
3. **Guard** (seventh review). A branch dispatch can't reach the guard: `prod-plan` and
   `prepareContext` admit only `main`, so it would only test branch denial (already proved in F4).
   Instead, replay a real change set that holds removals, without executing anything.
   - G1's operator release removes the `BucketDeployment` resources. Its rollout saves
     `describe-change-set` as `scripts/fixtures/change-set-g1-removals.json` (ARNs and values
     elided).
   - I1 adds a CLI `node scripts/prepare-release.mjs guard <describe-change-set.json>` that runs
     `guardChangeSet` and prints the reasons. A test expects that fixture to trip with exactly
     the recorded `Remove` rows.
   - The workflow test (I4 Step 1) proves that `guard == 'tripped'` fails the plan job unless
     `allow-guarded-changes`.
   - Live: after G1's release, the operator runs the guard CLI on the saved JSON. Expected: it
     trips with the removals, and nothing is created or executed.

**Known failure modes:**

- `Release preparation requires the reviewed CDK CLI` means I3 extracted the wrong path.
- `Assume the dedicated portfolio prepare role` means chaining failed, so look at the second step's
  output.
- "No updates are to be performed" or a `FAILED` change set with "didn't contain changes" must
  produce `has-changes=false` (I1, with its own test). If it doesn't, the I1 test was wrong.
- `UPDATE_ROLLBACK_FAILED`: follow `infra/bootstrap/README.md`. The pipeline never continues a
  rollback.

---

## Part K — Terraform foundation for the Cloudflare proxy (#22 prep)

**Scope:** a reviewed Terraform pipeline that manages one existing, harmless Cloudflare object, so
#22 (nameservers, proxy, DNS migration, origin lock) becomes a reviewed change rather than
greenfield work. Out of scope: any zone, DNS record, proxy setting, write-capable Cloudflare token
or Route 53 change.

**Design (Decisions 1–3, 8 and 9):**

- **Versions (Decision 3).** Terraform CLI pinned exactly in `terraform/.terraform-version` (1.17.x;
  1.17.3 was current on 2026-12-04), `required_version = "~> 1.17.0"`. Cloudflare provider
  `cloudflare/cloudflare` `~> 5.29` (v5 is the current major; v4 gets only patches). v5 is
  generated from the API schema: nested blocks became attributes (`x = { … }`), several resources
  were renamed (`cloudflare_record` → `cloudflare_dns_record`), and `tf-migrate` replaces
  `cmd/migrate`. Greenfield v5 config needs none of that. `.terraform.lock.hcl` is committed, with
  hashes for `linux_amd64` and `windows_amd64`. Dependabot gets a `terraform` entry for the
  provider. Its docs list Terraform support up to 1.15.x, so if its first run errors, drop the entry
  and bump by hand.
- **State (Decision 1).** S3 backend, `use_lockfile = true` (native S3 locking; DynamoDB locking is
  deprecated), `encrypt = true`, key `cloudflare/terraform.tfstate`. The bucket
  `portfolio-${Qualifier}-tfstate-${AWS::AccountId}-${AWS::Region}` is in `PortfolioToolkit` under
  `TerraformStateEnabled` (K3), deployed in the single G4 toolkit update. Readers: account IAM
  administrators and the two Terraform roles. State must never hold a credential. The first
  resource's state holds only the public beacon site token. #22 decides how the origin-lock secret
  avoids state (write-only or ephemeral arguments).
- **Credentials.** One Cloudflare API token, scoped to the one account, with only **Account
  Settings Read**, and an expiry. It's stored as the environment secret `CLOUDFLARE_API_TOKEN` in
  both `cloudflare-plan` and `cloudflare`. The only apply here is an import (state write, no
  Cloudflare write), and K6 confirms against the real API that the read token suffices
  (Decision 9). The Web Analytics update endpoint needs Account Settings Write, an account-wide
  grant, so a write token is #22's decision. AWS access is through K3's two toolkit roles.
- **Identifiers (Decision 8).** The Cloudflare account ID and the Web Analytics site tag are
  environment secrets `CLOUDFLARE_ACCOUNT_ID` and `CF_ANALYTICS_SITE_TAG` in both environments (secrets, not variables, since K5, so logs mask them),
  passed as `TF_VAR_cloudflare_account_id` and `TF_VAR_analytics_site_tag`. They're never
  committed. The state bucket name is passed with `-backend-config` from the existing
  `PORTFOLIO_AWS_ACCOUNT` repository secret (Decision 17).
- **Plans run on `main` only (Decision 2).** The OIDC subject includes `job_workflow_ref`, which for
  a PR is `…@refs/pull/<n>/merge`, so a PR plan would need `StringLike`. PRs get credential-free
  `fmt`/`validate`/`tflint` (K2). The reviewer reads the `main` plan before approving `apply`.
- **Plan output.** Logs are public after G2. Never set `TF_LOG`. Never print `terraform show -json`,
  and never upload a plan file or plan JSON as an artifact. Provider-sensitive values print as
  `(sensitive value)`. The step summary lists only address and action. `apply` re-plans in its own
  job and refuses unless its digest equals the plan job's, so no plan file crosses jobs.

### Task K1 (agent, no credentials): `terraform/` component

**Files:**

- Create: `terraform/versions.tf` (`required_version`, `required_providers`, `backend "s3"` with
  `key = "cloudflare/terraform.tfstate"`, `region = "us-east-1"`, `use_lockfile = true` and
  `encrypt = true`; `bucket` comes from `-backend-config=bucket=…`, so no account ID is committed)
- Create: `terraform/providers.tf` (`provider "cloudflare" {}`; the token comes from
  `CLOUDFLARE_API_TOKEN`), `terraform/variables.tf` (`cloudflare_account_id`, `analytics_site_tag`,
  both `type = string` with a `validation` of `^[0-9a-f]{32}$`)
- Create: `terraform/web-analytics.tf`: `resource "cloudflare_web_analytics_site" "portfolio"`
  with `account_id = var.cloudflare_account_id`, `host = "iwamototech.ca"` and
  `auto_install = false` (ROADMAP #22: automatic injection stays off), plus an `import` block with
  `id = "${var.cloudflare_account_id}/${var.analytics_site_tag}"`
- Create: `terraform/.terraform-version`, `terraform/.tflint.hcl` (bundled `terraform` plugin,
  `preset = "recommended"`), `terraform/.terraform.lock.hcl`
- Modify: `.gitignore` (`terraform/.terraform/`, `*.tfplan`, `terraform/plan.json`) and
  `.prettierignore` (`terraform/`)
- Modify: `.github/dependabot.yml` (if Part E has landed): `package-ecosystem: "terraform"`,
  `directory: "/terraform"`, weekly, with the same cooldown
- Test: `scripts/terraform-config.test.mjs`

- [x] **Step 1: Write failing tests:**
  - `it('pins Terraform and the Cloudflare provider in one place')`: `.terraform-version` is exact
    `1.17.Z`. `required_version` is `~> 1.17.0`. The provider source is `cloudflare/cloudflare`
    with `~> 5.`. The lock file has a `cloudflare/cloudflare` entry whose `version` satisfies the
    constraint and has at least 2 `h1:` hashes.
  - `it('keeps state remote, locked and encrypted')`: the backend `s3` has `use_lockfile = true`
    and `encrypt = true`, with no `dynamodb_table`, no `bucket` and no literal 12-digit number.
  - `it('keeps Cloudflare automatic injection off')`: `auto_install = false`, with no `zone_tag`
    and no `cloudflare_dns_record`, `cloudflare_zone` or `*_setting` resource (#22 owns those).
  - `it('commits no account identifier or token')`: no 32-hex string and no `api_token` in
    `terraform/**/*.tf`.
  - If `dependabot.yml` exists: it has the `terraform` entry for `/terraform`.
- [x] **Step 2:** `pnpm test:tools` should fail on the new tests only.
- [x] **Step 3:** Write the files. Generate the lock file locally with the pinned CLI:
      `terraform -chdir=terraform init -backend=false`, then
      `terraform -chdir=terraform providers lock -platform=linux_amd64 -platform=windows_amd64`.
- [x] **Step 4:** `terraform -chdir=terraform fmt -check -recursive`,
      `terraform -chdir=terraform validate` and `tflint --chdir=terraform` should be silent.
      `pnpm test:tools` should pass.
- [x] **Step 5:** Run the full gate, then commit
      `feat(terraform): add the Cloudflare component with remote locked state`.

### Task K2 (with C1/C2): the credential-free `terraform` CI component

- C1 already maps `terraform/**` to the `terraform` component (see C1).
- C2 adds job `terraform`, `if: needs.changes.outputs.terraform == 'true'`, in `summary.needs`, with
  no `environment:`, no `id-token` and no `secrets.`. Steps:
  - checkout (`persist-credentials: false`);
  - read `terraform/.terraform-version` into a step output;
  - SHA-pinned `hashicorp/setup-terraform` (v4.0.1 at writing) with that `terraform_version` and
    `terraform_wrapper: false`;
  - `terraform -chdir=terraform fmt -check -recursive`;
  - `init -backend=false -lockfile=readonly`;
  - `validate`;
  - SHA-pinned `terraform-linters/setup-tflint` (v6.3.2 at writing; tflint v0.66.0);
  - `tflint --chdir=terraform`.
- `deploy-workflow.test.mjs`: `test('the terraform CI job needs no credentials')`. It runs
  `-lockfile=readonly` and is in `summary.needs`, so `CI result` covers it. If K1 hasn't landed
  when C2 does, the job and test arrive with K1 instead, and C1's mapping still applies.

### Task K3 (with F1): state bucket and Terraform roles in `PortfolioToolkit`

**Interfaces:**

- New parameter `TerraformState` (`true`/`false`, default `false`).
- New condition `TerraformStateEnabled` = `And(GitHubDeploy, TerraformState = true)`.
- New rule `TerraformStateNeedsGitHub`: `RuleCondition` is `TerraformState = true`, and the
  assertion is `GitHubSubjectPrefix ≠ unused`.
- Resources, all under `TerraformStateEnabled`:
  - `TerraformStateBucket`: SSE-S3, versioning, `NoncurrentVersionExpiration` after 90 days, abort
    incomplete multipart after 1 day, BPA, `BucketOwnerEnforced`, and
    `DeletionPolicy`/`UpdateReplacePolicy: Retain`.
  - `TerraformStateBucketPolicy`: an SSL-only deny.
  - `GitHubTerraformPlanRole` (`portfolio-${Qualifier}-gh-tf-plan`): trusts
    `environment:cloudflare-plan`, file `terraform.yml`. It gets `s3:ListBucket` on the bucket with
    `StringEquals s3:prefix = cloudflare/terraform.tfstate`, and `s3:GetObject` on the state key
    only. It runs `plan -lock=false`.
  - `GitHubTerraformApplyRole` (`portfolio-${Qualifier}-gh-tf-apply`): trusts
    `environment:cloudflare`, file `terraform.yml`. It gets `s3:ListBucket` (same condition),
    `s3:GetObject`/`s3:PutObject` on the state key, and
    `s3:GetObject`/`s3:PutObject`/`s3:DeleteObject` on `cloudflare/terraform.tfstate.tflock`.
- New conditional output `TerraformStateBucketName`.

- [x] **Step 1: Failing tests** in `infra/bootstrap/policy.test.mjs`:
  - The two Terraform roles join F1's trust table, with `StringEquals` only.
  - `the Terraform plan role reads only the state object`: no `s3:PutObject` and nothing on
    `.tflock`.
  - `the Terraform apply role writes only the state object and its lock file`: the exact action ×
    resource union from the S3 backend docs, with no `s3:DeleteObject` on the state key.
  - `the state bucket is private, versioned, encrypted, SSL-only and retained`.
  - `Terraform resources exist only under TerraformStateEnabled`.
  - `TerraformState requires the GitHub subject prefix` (rule evaluation).
  - The F1 size assertion covers these resources.
- [x] **Steps 2–4:** Fail, implement with `allow`, `role`, `sub` and `federatedTrust`, pass.
- [x] **Step 5:** These land in the F1 commit. F3 adds `TerraformState=true` to its overrides
      (**GATE G4**), and F3 Step 4 also pastes both Terraform roles' trust documents.

### Task K4 (agent): plan digest and guard

**Files:** `scripts/terraform-plan.mjs` (built-ins only, because the OIDC job doesn't install
pnpm) and `scripts/terraform-plan.test.mjs`

**Interfaces:**

- `summarizePlan(plan: object): { changes: { address, type, actions, importing: boolean }[], digest: string }`.
  `changes` holds only **actionable** rows (review, medium 3): a row whose actions aren't
  `['no-op']`, or a `['no-op']` row with `change.importing`. Ordinary no-op rows and `read`
  (data source) rows are excluded. The digest is the SHA-256 over those rows, mapped to
  `address`, `actions`, `change.importing.id` and `change.after`, with every path in
  `after_sensitive` replaced by `"<sensitive>"`. Keys are sorted, so the digest doesn't depend on
  key order.
- `guardPlan(summary, { allowedTypes, allowDestroy, importOnly }): { tripped, reasons }`. Each
  check is independent:
  - **Type:** any `type` outside `allowedTypes` (for this part exactly
    `['cloudflare_web_analytics_site']`) trips. No option waives it.
  - **Destroy:** a `delete` (including replace, `["delete","create"]` in either order) trips unless
    `allowDestroy`. `allowDestroy` waives only this check.
  - **Import only:** when `importOnly` is a list of addresses, every actionable row must be a
    `['no-op']` import, and the set of imported addresses must equal the list exactly. Any
    create, update, missing or extra import trips.
- CLI: `node scripts/terraform-plan.mjs summarize <plan.json> [--allow-destroy] [--import-only <address>]`
  writes `digest=`, `changes=<n>` (actionable rows, so a pending import counts as 1) and
  `guard=clean|tripped` to `$GITHUB_OUTPUT`, and a Markdown table of address and action to
  `$GITHUB_STEP_SUMMARY`. It prints no attribute value to stdout.

- [x] **Step 1: Failing tests:**
  - An import-only plan gives `importing: true`, `actions ['no-op']`, `changes=1` and
    `guard=clean` with `--import-only cloudflare_web_analytics_site.portfolio`.
  - With `--import-only`, an update, a create, a second import or a missing import each trips.
  - A plan of only ordinary no-op rows (the post-import state) gives `changes=0` and `guard=clean`.
  - A delete trips, and passes with `--allow-destroy`. An unlisted type trips **with and without**
    `--allow-destroy`, including an unlisted-type delete.
  - The digest is equal for reordered keys and differs when an `after` value changes.
  - A sensitive value never appears in the CLI's stdout or step summary (spy on both).
- [x] **Steps 2–4:** Fail, implement, pass. Commit `feat(terraform): summarize and guard plans without printing values`.

### Task K5 (agent): `terraform.yml`

- [x] **Step 1: Failing tests** in `deploy-workflow.test.mjs`, joining G3's table-driven CD test:
  - Triggers: `push` on `[main]` with paths `terraform/**`, and `workflow_dispatch` with input
    `allow-destroy` (boolean, default false). No `pull_request*`.
  - `plan`: `environment: cloudflare-plan`, job-level `id-token: write`, role
    `…role/portfolio-portfolio-gh-tf-plan`, and
    `terraform plan -lock=false -input=false -no-color -out=tfplan`. Then
    `terraform show -json tfplan > "$RUNNER_TEMP/plan.json"` (redirected, never echoed) and
    `node scripts/terraform-plan.mjs summarize "$RUNNER_TEMP/plan.json"`, passing `--allow-destroy`
    only when `inputs.allow-destroy` is true, and `--import-only cloudflare_web_analytics_site.portfolio`
    while K1's `import` block exists. It fails on `guard == 'tripped'` with no exception: the
    destroy override is applied inside the guard, never by skipping it. Outputs: `digest` and
    `changes`. The `apply` job's re-plan summary uses the same flags.
  - A test asserts `--import-only` is present while `terraform/` has an `import` block and absent
    after (the K6 follow-up PR removes both together).
  - `apply`: `needs: plan`, `if: needs.plan.outputs.changes != '0'`, `environment: cloudflare`,
    role `…gh-tf-apply`. It re-plans with the lock (`-lock-timeout=60s`), summarizes, refuses unless
    its `digest` equals `needs.plan.outputs.digest`, then runs `terraform apply -input=false tfplan`.
  - Both jobs: `init -input=false -lockfile=readonly -backend-config=bucket=portfolio-portfolio-tfstate-${{ secrets.PORTFOLIO_AWS_ACCOUNT }}-us-east-1`.
    `TF_VAR_cloudflare_account_id: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}` and
    `TF_VAR_analytics_site_tag: ${{ vars.CF_ANALYTICS_SITE_TAG }}`.
    `CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}` at **step** level, only on the
    `plan`/`apply` steps. setup-node from `.nvmrc` for the summary script; no `pnpm install`.
  - The workflow as a whole: no `TF_LOG`, no `upload-artifact`, `concurrency` group `terraform` with
    `cancel-in-progress: false`, top-level `permissions: contents: read`, and every action
    SHA-pinned.
  - C2's `CI stays read-only` still forbids `secrets.` in `ci.yml`.
- [x] **Steps 2–4:** Fail, write the workflow, pass, then `actionlint`.
- [x] **Step 5:** Run the full gate and commit `feat(cd): plan and apply Cloudflare Terraform through reviewed environments`.

**Done (2026-12-10).** K1–K4 landed in 3694c18, 49b21da and the F1 toolkit commit. K5 differs from
the spec above in four ways:

- **Identifiers are environment secrets, not variables** (Decision 8 amended). The import ID is
  `<account_id>/<site_tag>`, and Terraform prints addresses and IDs in plan and error output.
  Secrets make GitHub mask them in the public logs. Variables are printed as they are.
  `PORTFOLIO_AWS_ACCOUNT` is also an environment secret in both environments, since the
  repository has no repository-level secrets.
- **`apply` refuses a superseded plan.** `cd-freshness.mjs --refuse <sha> terraform` runs first,
  over `terraform/` and the workflow's controls (`terraform.yml`, `terraform-plan.mjs`,
  `cd-freshness.mjs`). The digest check alone can't catch a re-run of an older run's `apply`
  after a newer one applied: the old config re-plans to the same changes it showed before, so the
  digests match and the newer change would be reverted.
- **The push paths include those controls**, as for the other CD workflows, so a control fix
  re-plans under the new control. `cd-freshness.test.mjs` checks that they match.
- **Own tests, not a `CD_WORKFLOWS` row.** The table-driven test assumes a credential-free build
  job and deploy jobs, and `terraform.yml` has neither. Its four tests cover the spec above.
  `terraform apply` also gets `-no-color`.

**Review (2026-12-10, `PORTFOLIO_TERRAFORM_CD_DIFFERENTIAL_REVIEW_2026-12-10_4A91A2B`):**

- **TFCD-01 (medium), fixed.** `apply` checks freshness again just before `terraform apply`, so a
  commit that lands during the re-plan refuses it. Some window always remains between the check
  and the write. A commit landing in it starts its own run, which the `terraform` concurrency
  group holds pending until this one ends. A still newer run can replace a pending one, so the
  newest pending run is the one that plans next. It still needs its own plan review and
  `cloudflare` approval before it applies.
- **TFCD-02 (medium), fixed.** The digest also binds each row's `before` (redacted with
  `before_sensitive`), `after_unknown` and `previous_address`. A moved resource is actionable
  even as a no-op, and the guard trips on any move. A write (any action but `no-op`) whose
  `before_sensitive` or `after_sensitive` marks a path trips with no override. A sensitive value
  can't be bound by a digest printed to public logs, so #22 decides how to bind one (for example,
  a keyed digest) before such a write is allowed. The import is a no-op, so it still passes.
- **TFCD-03 (low), fixed.** `.nvmrc` is a Terraform control path and push path, and `apply`
  sets up the pinned Node before its first freshness check.
- **Empty-state gate, closed by seeding.** Terraform 1.17.3's S3 client treats only `NotFound`
  (HEAD) or `NoSuchKey` (GET) as no state. Any other error, including the 403 that S3 can return
  for a missing key when `s3:ListBucket` doesn't apply to the request, fails the plan. A
  zero-byte object reads as no state. So K6 Step 3a seeds an empty state object, which keeps the
  plan role read-only and its `s3:prefix` condition unchanged.

**Follow-up review (2026-12-10, `PORTFOLIO_TERRAFORM_CD_FOLLOW_UP_2026-12-10_4E448AA`):**

- **TFCD-04 (medium), fixed.** The seed upload is create-only (`--if-none-match "*"`), so it can't
  replace existing state. A precondition failure means an object is already there: inspect it and
  keep it.
- **TFCD-05 (low), fixed.** The guard allows only the action sequences `no-op`, `create`,
  `update`, `delete` and both replace orders. Anything else trips with no override, including
  `forget` (which detaches a resource from state without a delete) and any action Terraform adds
  later.

### Task K6 (operator, **GATE G5**): token, scope check and the import-only first apply

Precondition: G2 (public), B4 (subject template and the `cloudflare`/`cloudflare-plan`
environments), F3 with `TerraformState=true`, and F4 proved.

- [x] **Step 1:** Create the Cloudflare API token (Account Settings Read, this account only, with
      an expiry). Then `gh secret set CLOUDFLARE_API_TOKEN -R 19CWI/my-portfolio --env cloudflare-plan`
      and the same with `--env cloudflare` (each prompts). Set `CLOUDFLARE_ACCOUNT_ID`,
      `CF_ANALYTICS_SITE_TAG` and `PORTFOLIO_AWS_ACCOUNT` the same way, as **secrets** in both
      environments (K5 deviation). Never paste values. Confirm that the toolkit has
      `TerraformState=true`: `gh-tf-plan` and `gh-tf-apply` exist and trust
      `environment:cloudflare-plan` and `environment:cloudflare` with `terraform.yml`.
- [x] **Step 2: Confirm the token scope against the real API (Decision 9).** In a local shell with
      the token in an environment variable (never echoed), read the site:
      `curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $CF_TOKEN" "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT/rum/site_info/$CF_SITE_TAG"`.
      Expected: `200`. On `403`, **stop**: the owner decides the token scope before anything else.
      Then unset the variables.
- [x] **Step 3 (agent reads back):** `gh api repos/19CWI/my-portfolio/environments/cloudflare --jq '.protection_rules[].type'`
      should list `required_reviewers` and `branch_policy`. `gh secret list -R 19CWI/my-portfolio --env cloudflare`
      should show the name only.
- [x] **Step 3a: Seed the empty state** (review, empty-state gate). With the admin profile, create
      a zero-byte state object **only if none exists** (TFCD-04), then confirm its size:
      `aws s3api put-object --bucket <state bucket> --key cloudflare/terraform.tfstate --if-none-match "*" --profile admin`
      and
      `aws s3api head-object --bucket <state bucket> --key cloudflare/terraform.tfstate --profile admin --query ContentLength`
      should print `0`. On `PreconditionFailed` (412), an object is already there: never
      overwrite it. Run the `head-object` check. A `0` is an earlier seed, so reuse it. Anything
      else is existing state: **stop** and keep it. The bucket name is the toolkit output
      `TerraformStateBucketName`; mask the account ID in anything you paste. Step 4's read-only
      plan must then report exactly the one import. If it fails with `Unable to access object`,
      **stop**: the role, not the state, needs a decision.
- [x] **Step 4:** Merge K1–K5. `terraform.yml` runs on the push. Expected `plan`: `changes=1`,
      the one import of `cloudflare_web_analytics_site.portfolio` with `actions ['no-op']`, and
      `guard=clean`. The import-only guard trips on any `update` or `create` (fix the config to
      match the site; an update would also fail for lack of write permission), so the job fails
      before `apply` can run.
- [x] **Step 5:** Type `APPROVE G5`, then approve `cloudflare`. Expected:
      `Apply complete! Resources: 1 imported, 0 added, 0 changed, 0 destroyed.` Then
      `aws s3api list-objects-v2 --bucket <state bucket> --prefix cloudflare/ --profile admin --query 'Contents[].Key'`
      shows the state key, and
      `aws s3api head-object --bucket <state bucket> --key cloudflare/terraform.tfstate.tflock --profile admin`
      returns 404. That checks for a **current** lock object. `list-object-versions` would also list
      historical lock versions and delete markers, which the versioned bucket keeps after a normal
      unlock (re-review, medium).
      **Done (2026-12-10), Steps 1–5:**

- **Steps 1–3.** The token is Account Settings Read for this account only, with an expiry. Both
  environments hold all four secrets. On the first try only `cloudflare-plan` had them; the
  Step 3 read-back caught the empty `cloudflare`, and the secrets were set again in both from
  stdin. The scope check printed `200`. `cloudflare` lists `required_reviewers` and
  `branch_policy`. `TerraformStateBucketName` exists. `gh-tf-plan` trusts exactly
  `environment:cloudflare-plan`, and `gh-tf-apply` exactly `environment:cloudflare`, each with
  `terraform.yml@refs/heads/main`.
- **Step 3a.** The create-only seed succeeded: SSE-S3, the empty MD5 ETag `d41d8cd9…`, and
  `ContentLength` `0`.
- **Step 4, first run (48693234796, #57's merge `d55ddb8`).** The guard tripped as designed:
  `Plan: 1 to import, 0 to add, 1 to change`, the change being `+ host = "iwamototech.ca"`.
  Cloudflare's read returns no `host` for a gray-clouded site, so the imported value is `null`.
  `auto_install = false` matched. `apply` never ran. #58 (`79ce34f`) added
  `lifecycle { ignore_changes = [host] }` (exactly `host`, tested), so a host change is #22's
  decision.
- **Step 4, second run (48695579292, `79ce34f`).** `Plan: 1 to import, 0 to add, 0 to change, 0
to destroy.` The summary had one `import` row, `changes=1 guard=clean`, digest
  `2bf996cb…`. The masked log scan found no account ID; every identifier printed as `***`.
- **Step 5.** `APPROVE G5`, then the `cloudflare` approval. Both freshness checks passed. The
  re-plan's digest equalled the plan's, and the output was `Apply complete! Resources: 1
imported, 0 added, 0 changed, 0 destroyed.` The state object is 1831 bytes, and the current
  `.tflock` returns 404.

- [x] **Step 6 (agent), the post-import no-op** (re-review, medium). After a successful import, the
      import-only guard is correctly unsatisfiable: the resource is already in state, so the plan
      has no import row, and `--import-only` would trip on the missing import. So first a
      follow-up PR removes the `import` block and the `--import-only` flag together (the K1 and K5
      tests flip to "no `import` block" and "no `--import-only`"). Its push runs `terraform.yml`.
      Expected: `changes=0` (the imported resource is an ordinary no-op row, which
      `summarizePlan` excludes), `guard=clean`, and `apply` skipped. The beacon on `/about` is
      unchanged:
      `curl -s https://iwamototech.ca/about | grep -c cloudflareinsights` prints 1. The PR also
      drops `analytics_site_tag`, its `TF_VAR_` lines and the `CF_ANALYTICS_SITE_TAG` secret,
      which only formed the import ID (tflint rejects an unused variable). After the merge, delete
      that secret from both environments.

**Done (2026-12-10), Step 6.** #59 (`f358848`) removed the import. Its run, 48699988393, printed
`No changes. Your infrastructure matches the configuration.` and `changes=0 guard=clean`, and
`apply` was skipped. The masked log scan found no account ID. The `/about` beacon check printed
`1`, and `CF_ANALYTICS_SITE_TAG` is deleted from both environments. K6 and G5 are complete.

**Known failure modes:** `AccessDenied` on `.tflock` from `plan` means `-lock=false` is missing.
`Error acquiring the state lock` on apply means another run holds it; concurrency should prevent
that. Read the lock file's `Who`, and never `force-unlock` without G5. Cloudflare
`Authentication error (10000)` means a token scope or account mismatch: repeat Step 2.

**Sources (checked 2026-12-04):**

- Terraform S3 backend (`use_lockfile`, DynamoDB deprecation, IAM for the state and `.tflock`):
  developer.hashicorp.com/terraform/language/backend/s3.
- Cloudflare provider resource `web_analytics_site` (schema, import `<account_id>/<site_id>`) and
  the v5 upgrade and migration guides: github.com/cloudflare/terraform-provider-cloudflare `docs/`.
- Releases: provider v5.29.0 (2026-11-11), Terraform 1.17.3 (releases.hashicorp.com/terraform).
- Cloudflare API, Web Analytics update needs "Account Settings Write":
  developers.cloudflare.com/api/resources/rum/subresources/site_info.
- GitHub OIDC subject and `job_workflow_ref`, and secrets for forks and Dependabot:
  docs.github.com/en/actions/reference/security/oidc and …/use-secrets.
- Dependabot supported ecosystems (`terraform`, Terraform ≤ 1.15.x; pnpm v7–v12):
  docs.github.com/en/code-security/dependabot/ecosystems-supported-by-dependabot.
- `hashicorp/setup-terraform` README (v4, `terraform_wrapper`).

---

## Part J — Close-out

### Task J1: documentation and roadmap

**Files:**

- `README.md`:
  - AWS releases: pipelines first, and the operator release as the fallback and for
    toolkit-sensitive changes. Infra pipeline releases keep the freeze: approve only after freezing,
    and reopen after the job.
  - "GitHub never holds AWS credentials" becomes the role and environment model. The Actions
    workflows hold no AWS secrets; the only secret is the read-only Cloudflare token in the
    Terraform environments.
  - **Security headers and CSP › Known coupling:** replace "today every release redeploys the site
    with its stack". Frontend CD refuses to upload when the live CSP doesn't cover the build.
    Changing the inline theme script, adding an inline script, or adding or removing the beacon
    needs an infra release first. `cd-infra` chains `cd-frontend` after an execute that changed the
    headers policy or the SPA rewrite function. Under `enforce` there's a minutes-long, theme-only
    window.
  - A short Terraform section: layout, state, environments, the plan digest, and #22 as next.
- `infra/bootstrap/README.md`: the GitHub and Terraform roles, `TerraformState`.
- `ROADMAP.md`: #7, #8, #9, #15 and #21 ✅ with dates, Phase 2 lines, and #22 notes that the
  Terraform foundation (Part K) exists.
- `TODO.md`.
- `frontend/src/content/projects.ts`: the highlight returns to "deployed through per-component
  GitHub Actions pipelines with OIDC".

- [x] Run the full gate and commit `docs: describe the published repository and per-component pipelines`.
      Request a whole-branch review (superpowers:requesting-code-review) and the security review
      skill on the Part F, I and K diffs. The owner merges; the agent never merges.

**Done (2026-12-11).** Differences from the list above:

- **`TODO.md` is left to the owner.** It's the owner's working file and never committed by the
  agent.
- **The Terraform section already existed** (K5). J1 adds its layout, state and #22 as next.
- **Also corrected:** the architecture's origin (the `live` alias's URL, since H4) and CSP mode
  (enforced). The frontend CD coupling now dispatches `cd-infra` instead of an operator release.
  The repository tree lists `terraform/`. The status in both READMEs' security-review paragraph
  is current: I4's first stack change and H5 are still to come.
- **Reviews:** each part already had a differential security review with follow-ups:
  `PORTFOLIO_PUBLICATION_CICD_*` (Parts A–F), `PORTFOLIO_FRONTEND_CD_*` (G),
  `PORTFOLIO_BACKEND_DEPLOY_*`, `PORTFOLIO_CONTACT_LIVE_ALIAS_*` and `PORTFOLIO_DEPLOY_STATE_*`
  (H), `PORTFOLIO_INFRA_GUARD_*` and `PORTFOLIO_INFRA_CD_*` (I), and `PORTFOLIO_TERRAFORM_CD_*`
  (K). J1 changes documentation, the project highlight and the README test that checks the stored credentials. The owner's reviewer reviews this PR.

### Task J2: record evidence

- [ ] In this plan, record:
  - the `sub_claim_prefix` after B4, the PR-ref count from A3 and the A4b residual-exposure
    decision. The first changed commits and every other old ID stay in the private operator folder
    (re-review finding 2);
  - the ruleset ID;
  - the measured toolkit size after F3;
  - the first successful run IDs of `cd-frontend`, `cd-backend`, `cd-infra` and `terraform`;
  - the F4 denial run ID;
  - the K6 import run ID;
  - the change-set ARNs of the G1 and H1 manual releases, and the post-H1 change-set shape.

**Recorded (2026-12-11).** Commit SHAs from before the purge stay private (R2). Every value below
is public and holds no account ID.

| Evidence                            | Value                                                                                                                       | Where               |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `sub_claim_prefix` after B4         | `repo:19CWI@70977642/my-portfolio@1478693279`                                                                               | B4, F3 Step 1       |
| PR refs and residual exposure       | 20 read-only pre-purge PR refs, 199 commits reachable only through them; accepted and published                             | Decisions 18 and 19 |
| `main` ruleset                      | `28538172`                                                                                                                  | B2 result           |
| Toolkit size                        | 44,707 bytes for today's `toolkit.mjs` (the Agent validation command), against 51,200 inline                                | Measured 2026-12-11 |
| F4 trust probes                     | success through the trust `48177521406`, wrong workflow `48177886304`, wrong branch (refused before any step) `48178595436` | F4                  |
| First `cd-frontend` deploy          | `48456636829` (`b78bcdc`, 2026-12-10). `48177521406` was F4's probe                                                         | G3                  |
| First `cd-backend` deploy           | `48597295312` (`7be0d8e`, #50): promoted new version 3                                                                      | H3                  |
| First `cd-infra` run                | `48674665696` (`0cf1b8b`): a clean no-op                                                                                    | I4 case 1           |
| First `cd-infra` stack change       | `48877156731` (`7eb6343`, A′ of I4 case 2): the apex SPF record and both chained deploys                                    | I4 case 2           |
| First `terraform` apply (K6 import) | `48695579292` (`79ce34f`, #58)                                                                                              | K6                  |
| G1 operator release                 | run `48394469326` (`d51d173`, #40), 15-row change set                                                                       | G1                  |
| H4 operator release                 | run `48587323430` (`25d066d`, #48), 5-row change set                                                                        | H4                  |

**Not recorded, by decision:** change-set ARNs embed the account ID (Decision 17), so the plan
keeps their row shapes instead, with ARNs elided. **Still open:** the post-H1 contact-code shape
waits for the first contact-code release after H1. H5's removal adds its own run IDs when it
happens. I4 case 2's are in the SES follow-ups plan.
