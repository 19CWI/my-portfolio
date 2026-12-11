# Portfolio Terraform CD follow-up review

## Disposition

| Item | Result at `4e448aa` |
| --- | --- |
| TFCD-01 · Medium · Freshness during re-plan | Resolved. The apply job checks again after the digest comparison and immediately before apply. |
| TFCD-02 · Medium · Incomplete approval digest and unguarded moves | Resolved for the K6 import. The digest binds the missing fields, and the guard rejects moves and non-no-op changes that involve Terraform-marked sensitive values. TFCD-05 tracks a separate post-import state operation. |
| TFCD-03 · Low · Node runtime outside freshness control | Resolved. `.nvmrc` triggers and invalidates Terraform runs. Both apply freshness checks use the selected Node runtime. |
| Empty-state rollout gate | Zero-byte handling verified from the pinned Terraform and AWS SDK sources. The seed command needs overwrite protection, and the first plan against AWS remains unverified. |

**Recommendation** · Conditional approval for K6. Make the seed create-only before anyone runs Step 3a, then verify that the read-only plan reports exactly the expected import.

The review covers all nine files in `4a91a2b..4e448aa`, with 283 insertions and 27 deletions. It uses the original K5 commit as the comparison point. The follow-up touches both plan summaries and the single privileged apply job, and adds one documented admin upload to the same S3 state key. [Original differential review](PORTFOLIO_TERRAFORM_CD_DIFFERENTIAL_REVIEW_2026-12-10_4A91A2B.md).

## New findings

### TFCD-04 · Medium · The seed command can replace existing Terraform state

**Evidence** · `docs/superpowers/plans/2026-12-02-publication-and-cicd.md:L3620–L3627`, `infra/bootstrap/toolkit.mjs:L577–L583`. Added in `4e448aa`.

K6 Step 3a directs an administrator to issue an unconditional `PutObject` at the production state key, then confirm that the current object's size is zero. If the key already contains state from an earlier import or another authorized operation, the upload makes an empty version current. The size check still passes. Terraform then reads the empty version as absent state. Bucket versioning preserves older versions within the retention period, but later plans read the current version and can lose track of previously managed resources.

Add `--if-none-match "*"` to the seed upload. Treat a precondition failure as a reason to inspect the current object and preserve any existing state. An existing zero-byte seed can be reused. The condition belongs on the write itself so it also covers a concurrent update. The installed AWS CLI model accepts `IfNoneMatch`. [AWS S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html), [AWS CLI PutObject reference](https://docs.aws.amazon.com/cli/latest/reference/s3api/put-object.html).

### TFCD-05 · Low · Post-import guard accepts state detachment

**Evidence** · `scripts/terraform-plan.mjs:L60–L86`, `:L97–L118`. The operation policy dates to `49b21da` and remains in `4e448aa`.

Terraform has a `forget` action that removes a managed resource from state while leaving the remote object in place. The guard checks for `delete`, moves, unlisted resource types and marked sensitive values. With the import-only flag removed, an allowed-type `forget` without marked sensitive values can pass without `allow-destroy`. This still requires review of the apply job. It can detach the analytics site from management using the existing AWS state-write role, even if the Cloudflare token is read-only.

The current import-only rule rejects this action. Before the K6 cleanup removes that rule, explicitly allow the intended action sequences and reject state detachment unless the change has a separate policy decision and approval. Add a parser and guard assertion for Terraform's `forget` action. [Terraform state removal](https://developer.hashicorp.com/terraform/language/state/remove), [Terraform 1.17.3 JSON action encoding](https://raw.githubusercontent.com/hashicorp/terraform/v1.17.3/internal/command/jsonplan/plan.go).

## Evidence for the original findings

- **TFCD-01.** The second invocation follows the digest comparison and is immediately before `terraform apply` (`.github/workflows/terraform.yml:L137–L151`). The same CLI fetches `main` and refuses stale or unknown inputs on both checks (`scripts/cd-freshness.mjs:L128–L151`, `:L206–L228`). The workflow test verifies both calls and their order. The final check narrows the interval between the last read of `main` and the write. The K5 notes overstate what happens afterward because GitHub can replace a pending run in the group. A successor also has its usual plan and approval requirements. [GitHub Actions concurrency](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency).
- **TFCD-02.** Both summaries now hash the prior object, unknown-value markers and move source, in addition to address, actions, import ID and planned object (`scripts/terraform-plan.mjs:L60–L87`). Tests confirm that changing a deletion's prior ID changes the digest, nested sensitive markers cause refusal for writes, and the no-op import still passes. A credential-free Terraform 1.17.3 plan using its built-in provider confirmed that a real no-op state move is retained and rejected with the provider type allowed.
- **TFCD-03.** The push filter includes `.nvmrc` (`.github/workflows/terraform.yml:L9–L17`), the Terraform freshness paths include it (`scripts/cd-freshness.mjs:L74–L81`), and Node setup precedes the first apply check (`.github/workflows/terraform.yml:L101–L108`). The freshness suite covers a later commit that touches the pin and checks the lists agree.
- **Empty state.** The pinned Terraform client uses the S3 downloader after the metadata read and maps a successful zero-length payload to absent state. The pinned AWS Go downloader handles HTTP 416 as end of the read in its unknown-length branch. Together these support a zero-byte sentinel while keeping the plan role read-only. Local AWS CLI model inspection verified the availability of the conditional-write option. A live plan still needs to establish that the deployed role can read the seeded object and reach the guarded import. [Terraform 1.17.3 S3 client](https://raw.githubusercontent.com/hashicorp/terraform/v1.17.3/internal/backend/remote-state/s3/client.go), [Pinned AWS S3 downloader](https://raw.githubusercontent.com/aws/aws-sdk-go-v2/feature/s3/manager/v1.17.22/feature/s3/manager/download.go).

## Verification and limits

- All 426 tool tests passed on the checked-out `4e448aa`. Oxlint and repository-wide Prettier checks passed.
- Terraform 1.17.3 passed formatting and local configuration validation. The separate built-in-provider fixture confirmed move handling against real plan JSON without contacting Cloudflare or AWS.
- The workflow, scripts and edited runbook pass `git diff --check`. Across the entire commit, Git flags Markdown hard-break spaces in the original review added to version control.
- Local checks cover workflow structure and guard behavior. Actionlint, hosted environment approvals, OIDC, live S3 and Cloudflare remain unverified.
