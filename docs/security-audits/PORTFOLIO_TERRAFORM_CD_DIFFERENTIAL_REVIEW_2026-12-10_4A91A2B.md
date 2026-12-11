# Portfolio Terraform CD differential security review

## Executive summary

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 2 |
| Low | 1 |

**Overall risk** · Medium  
**Recommendation** · Conditional approval for the K6 import. Close the freshness window and verify planning against an empty S3 backend before the first apply. Strengthen what the digest binds before enabling Cloudflare write operations.

The branch adds one workflow that reads a Cloudflare Web Analytics site and imports it into AWS-backed Terraform state after an environment approval. The current import-only guard and the planned read-only Cloudflare token limit the immediate impact to state adoption. The new workflow takes its only freshness reading well before the state write, and its plan comparison binds a subset of the information that matters once it can update or delete a remote object.

**Review coverage** · All six changed files examined, with deeper tracing of the workflow, IAM policies, state backend and plan guard. Four areas lack integration or targeted coverage, as listed below. No changed guard has more than six existing direct production invocation sites, and the two Terraform plan guards feed one production apply.

## What changed

| Ref | Commit | Role |
| --- | --- | --- |
| Branch merge base | `0cf1b8b5fe3096dc6efbf5e7cad47793c454cf96` | Baseline for the differential |
| `feat/terraform-cd` | `4a91a2be2ea8c829192d4f6caed3e1b55726fd2c` | K5 workflow and freshness integration, dated December 10, 2026 |
| Local `origin/main` | `254f8134c4ac15da319338b586f5774761ac8103` | Four commits ahead of the merge base. Their net diff updates the publication plan only |

| Changed file | Added | Removed | Review priority | Production reach |
| --- | ---: | ---: | --- | --- |
| `.github/workflows/terraform.yml` | 146 | 0 | High | Two jobs and one apply to the Terraform backend |
| `scripts/cd-freshness.mjs` | 16 | 4 | High | One new CLI invocation and six existing ones |
| `scripts/cd-freshness.test.mjs` | 40 | 4 | Low | Tests |
| `scripts/deploy-workflow.test.mjs` | 201 | 2 | Low | Tests |
| `README.md` | 24 | 0 | Medium | Operator guidance |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 37 | 16 | Medium | K5 record and K6 rollout instructions |
| **Total** | **464** | **26** | | |

## Findings

### TFCD-01 · Medium · An approved apply can outlive the commit it checked

**Evidence** · `.github/workflows/terraform.yml:L97–L125`, `:L135–L146`, `scripts/cd-freshness.mjs:L126–L152`  
**Introduced by** · `4a91a2b`  
**Reach** · The single Terraform apply job. **Confidence** · High.

The apply job checks `origin/main` once, immediately after checkout. It then installs tools, assumes the apply role, initializes the backend, runs a fresh plan, renders it and checks the digest before the state write. A relevant commit can land on `main` while any of that work is in progress. The concurrency group keeps Terraform runs from applying concurrently and leaves the active run in progress. The digest can still match because both plans use the earlier configuration and guard. Repository changes do not advance Terraform's S3 state revision.

The immediate consequence under K6 is adoption under superseded code even when the newer commit changes the import or its controls. Once Cloudflare writes are enabled, the same gap also affects resource changes. The existing test checks a commit already present at invocation and asserts that the freshness check runs before credentials. It leaves the interval after that check untested. [GitHub concurrency behavior](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency).

**Remediation** · Keep the early check and recheck freshness immediately before invoking Terraform apply, using the selected Node runtime. Treat a failed fetch or a superseding commit as an apply failure. Add coverage for a relevant commit arriving during the re-plan. A final check narrows the interval between validation and the write.

### TFCD-02 · Medium · The digest misses material changes to a plan's prior object and state operations

**Evidence** · `scripts/terraform-plan.mjs:L50–L73`, `:L81–L102`, `.github/workflows/terraform.yml:L135–L146`, `README.md:L594–L598`  
**Introduced by** · `49b21da` defined this projection. `4a91a2b` makes it the approval comparison for production.  
**Reach** · Both summarizer calls and the single apply job. **Confidence** · High for the projection. Impact depends on the operation.

The digest covers the resource address, actions, import ID and redacted desired attributes. It omits the prior object and unknown-value markers. Terraform records the target of a deletion in `before` and leaves `after` unset, so a change to the underlying object at an address can leave the deletion digest unchanged. Terraform also represents state moves with `previous_address`, which the guard never reads. A move represented as an ordinary no-op is dropped before the guard and contributes nothing to the change count. The step summary exposes address and action only, so it gives reviewers no independent check on these differences.

For K6, the guard requires the configured import address and binds the import ID, and it rejects a deletion even if a dispatch requests `allow-destroy`. The deletion impact therefore applies to the post-import workflow if it enables Cloudflare writes. The matching-digest claim is broader than what the workflow proves. Existing tests exercise digest stability, value changes and deliberate sensitive-value redaction, but have no assertions for prior object identity, unknown-value markers or state moves. [Terraform JSON plan format](https://developer.hashicorp.com/terraform/internals/json-format), [Terraform state moves](https://developer.hashicorp.com/terraform/language/modules/develop/refactoring).

**Remediation** · Before enabling Cloudflare mutations, define and enforce the exact allowed operations. Bind resource identity and material state-change fields in the approval comparison, including prior identity for destructive actions and known versus unknown values. Explicitly account for or reject state moves. Keep sensitive data out of logs and public summaries, and reject changes whose sensitive values the comparison cannot safely bind. Add tests for same-address identity changes and a real Terraform state-move plan.

### TFCD-03 · Low · The Node runtime pin is outside the Terraform freshness controls

**Evidence** · `.github/workflows/terraform.yml:L9–L16`, `:L55–L57`, `:L102–L112`, `scripts/cd-freshness.mjs:L25–L34`, `:L74–L79`  
**Introduced by** · `4a91a2b`  
**Reach** · Both Terraform jobs. **Confidence** · High.

Both summaries depend on `.nvmrc`, but changing that file alone neither starts Terraform on `main` nor invalidates an older Terraform run. The first freshness check also runs under the runner's preinstalled Node, before the job selects the repo version. An urgent Node bump can leave an earlier run eligible under the old pin. A runner image change can affect the freshness check independently of the repo pin. The tests establish agreement between the workflow and script's path lists, and both lists omit this input.

**Remediation** · Add `.nvmrc` to Terraform's trigger and freshness paths. Select the repo's Node version before the freshness check and cover the pin in the path test.

## First-import verification

**Treat empty-state initialization as a rollout gate.** The baseline IAM grant on the dedicated bucket allows `s3:ListBucket` only for requests bearing the exact state-key prefix (`infra/bootstrap/toolkit.mjs:L181–L190`). Terraform 1.17.3 uses `HeadObject` to discover the state object and treats HTTP 404 as empty state. A missing key can produce HTTP 403 when the principal lacks applicable bucket-list permission. The HEAD request carries the object key and no list prefix. The role tests assert the policy shape, and the PR CI disables backend initialization, leaving this distinction unverified against AWS. Terraform has a fallback for denied listing of its default non-default-workspace prefix, so that denial by itself does not establish a failure.

Confirm that the first read-only plan succeeds with the deployed roles while the state is absent. If it hits a missing-key 403, fix the empty-state bootstrap while retaining the plan role's no-write boundary. The apply role can write the exact state object plus its lock. Verify both environments' main-only settings, required approval on `cloudflare`, and account-scoped Cloudflare read permission as part of K6. Cloudflare documents a separate write permission for mutations. [AWS HeadObject permission behavior](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html), [Terraform 1.17.3 S3 state read](https://raw.githubusercontent.com/hashicorp/terraform/v1.17.3/internal/backend/remote-state/s3/client.go), [Terraform 1.17.3 workspace discovery](https://raw.githubusercontent.com/hashicorp/terraform/v1.17.3/internal/backend/remote-state/s3/backend_state.go), [Cloudflare Web Analytics read permission](https://developers.cloudflare.com/api/rum/site-info/methods/get/), [Cloudflare Web Analytics write permission](https://developers.cloudflare.com/api/rum/site-info/methods/update/).

## Baseline and blast radius

| Trust boundary or changed interface | Callers and affected state |
| --- | --- |
| Protected `main` to GitHub environments | Two credentialed jobs. The checked-in plan records main-only branch policy for both environments, with a required reviewer on `cloudflare` (`docs/superpowers/plans/2026-12-02-publication-and-cicd.md:L1127–L1133`). PR Terraform CI remains credential-free (`.github/workflows/ci.yml:L137–L160`). |
| GitHub OIDC to AWS | Two distinct role assumptions, each scoped by exact audience, repository, environment, workflow and main ref. The plan role can read one state key in one private, versioned, encrypted bucket. The apply role adds write access to that key and lifecycle access to its lock object (`infra/bootstrap/toolkit.mjs:L30–L52`, `:L181–L190`, `:L565–L633`). |
| Terraform plan guard to apply | Two summary invocations, one in each job, and one digest comparison. A guard exit fails its step. The apply runs the re-plan file from the same job, with no plan artifact transfer. The committed configuration declares exactly one Cloudflare Web Analytics site (`terraform/web-analytics.tf:L4–L14`). |
| Shared freshness CLI | Seven production invocations across five steps in four workflows. The new Terraform component uses `--refuse`, so it does not enter the GitHub successor lookup used by direct frontend and backend deploys. The existing six invocations retain their component paths. |
| `COMPONENT_PATHS` outside the freshness CLI | One production importer, `scripts/deploy-state.mjs:L15`, which reads the existing backend component at `:L222`. The Terraform entry adds no CDK deployment dependency. |

The saved Terraform file and its JSON stay on ephemeral runners. The Node guard emits a digest, counts, resource addresses and actions, with neither attribute values nor import ID in its output. Terraform itself writes human-readable CLI output to the run log. K6 therefore relies separately on the current resource shape and the exact identifier values being configured as GitHub secrets. The workflow SHA-pins its actions and initializes against the checked-in provider lockfile with `-lockfile=readonly`. It uses the backend lock for the re-plan and again for the saved-plan apply. [Terraform saved-plan apply behavior](https://developer.hashicorp.com/terraform/cli/commands/apply).

## Historical context

- `ead8082` added the separate Terraform IAM policies. `3694c18` added the S3 backend and import configuration. `49b21da` added the plan guard and redacted digest. The K5 commit leaves those controls in place and connects them to deployment.
- `a90f1ed` changed freshness to follow first-parent history. `ddc7a88` extended refusal to fixes affecting chained CD. The Terraform integration preserves those paths and adds a separate refuse component. Blame and the zero-context diff showed the altered lines change accepted arguments and the recovery message, with no removal of ancestry, fetch-error or stale-commit rejection.
- The pre-existing K6 instructions already pair removal of the import block and both import-only flags. With the flags present, an ordinary no-op after a successful import trips the expected-import check. Treat that as the documented import transition (`docs/superpowers/plans/2026-12-02-publication-and-cicd.md:L3613–L3617`).

## Test coverage and verification

| Area | Evidence from existing tests | Gap |
| --- | --- | --- |
| Apply freshness | Temporary Git repos cover later Terraform paths, unrelated changes, fail-closed Git behavior and first-parent semantics. Workflow assertions require the early check. | Relevant commit landing after the early check. |
| Reviewed plan | Unit and CLI fixtures cover the import allowlist, deletion flags, digest equality and redacted output. Workflow assertions cover the saved-plan handoff. | Prior object identity, unknown values and move representation in real Terraform output. |
| Runtime pin | Workflow source asserts `node-version-file: .nvmrc`. A test compares trigger and freshness lists. | Node pin changes do not participate in the matching lists or freshness fixture. |
| Empty backend and roles | Policy assertions check the exact IAM grant. Local Terraform config and PR CI use backend-disabled validation. | First plan against an absent state object under the deployed read-only role and the subsequent reviewed import. |

The focused Node test run passed for `cd-freshness`, `deploy-workflow`, `terraform-plan`, `terraform-config` and the toolkit policy suite. Terraform 1.17.3 passed formatting and local validation. Prettier passed on all six branch files, and `git diff --check` passed for the branch delta. The workflow source tests exercise structure and ordering. Live GitHub Actions, OIDC, S3 and Cloudflare behavior were outside the executed checks, and actionlint was unavailable locally.

## Review method and disposition

Focused differential strategy for 183 tracked source and configuration files. The review covered all six changed files, the one-hop deploy and Terraform dependencies, policy and documentation history, production caller counts, existing tests and primary platform documentation. The base is the merge base of the checked-out branch and the local `origin/main`. The four main-only commits were also checked for overlapping executable changes. Confidence is high for the code paths and medium for the first hosted run because live settings, token scope and empty-state behavior remain unverified.

1. Before K6 approval, address TFCD-01 and run the empty-state rollout check with the read-only plan role.
2. Include TFCD-03 when updating the freshness control.
3. Before a Cloudflare write token or non-import operations are enabled, resolve TFCD-02 and retain separate read-only and write permissions in the two environments.
