# Portfolio publication and CI/CD differential security review

**Review date** December 8, 2026  
**Branch** `feat/toolkit-github-roles` in `.claude/worktrees/publication-cicd`  
**Comparison** `ecefd2878cc89d8f4041ba4733a98930f3de3f41` (`main` and merge base) through `94e2d4ac31c3220aa3c1e06abe2f979794b0360d` (reviewed HEAD)

## Executive summary

**Overall risk is Medium. Conditional approval for the opt-in toolkit change.** Resolve M-01 before enabling automated production infrastructure execution. The branch adds six GitHub roles behind explicit configuration and preserves the credential-free release build. The target deployment workflows and their live authorization checks remain rollout work. The primary gap is that the proposed execute job verifies the assembly and frozen asset bytes without verifying the change set's parameter contract.

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 1 |
| Low | 2 |

The review covered all five changed files across two commits, with 818 additions and 10 deletions. Two new roles chain into the existing prepare and execute roles for one application stack per toolkit. Three coverage gaps correspond to the findings below. The local tooling run passed all 195 tests. Live GitHub, AWS, and Cloudflare controls remain unverified in this review.

## Findings

### M-01 · Infrastructure CD verifies the template and assets but leaves change-set parameters unchecked

**Medium. High source confidence. Production impact requires infrastructure CD to be enabled and a `prod` approval.** In `ead8082`, the `prod-plan` role can assume `PrepareRole`, which is authorized to create a change set for the application stack with the fixed CloudFormation service role. The planned prepare script relies on CDK to reuse previous parameters. That restriction belongs to the script. The IAM role can submit its own parameter values, and the planned execute job takes the ARN from the plan and verifies it with the existing `release:verify`. That verifier checks the original template and the frozen objects. CloudFormation stores parameter inputs separately, and the verifier never checks them. [Role and preparation grant](../../infra/bootstrap/toolkit.mjs#L103-L129) · [Federated prepare path](../../infra/bootstrap/toolkit.mjs#L159-L167) · [Planned parameter handling](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1853-L1865) · [Planned execute step](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2021-L2037) · [Verifier](../../scripts/verify-release-assets.mjs#L110-L128) · [AWS change-set inputs](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeChangeSet.html)

A compromised `prod-plan` job could submit a different contact or SES parameter configuration under an otherwise identical template. Assuming the resulting release is approved, the execute-side check would still accept matching frozen assets. The application uses these parameters in the contact Lambda environment and SES policy. An unexpected mailbox change can break delivery because the AWS toolkit boundary independently restricts the sender and recipient to its own configured values. The operator-only baseline exposed the same verifier limitation to operator-prepared releases. This branch extends preparation to a GitHub environment whose branch restriction has no reviewer requirement. [Contact parameters](../../infra/lib/constructs/contact-service.ts#L69-L90) · [Lambda environment and mail policy](../../infra/lib/constructs/contact-service.ts#L137-L161) · [Toolkit mail boundary](../../infra/bootstrap/toolkit.mjs#L216-L226) · [Environment settings recorded in B4](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1019-L1028)

Verify the exact approved ARN and its stack and parameter inputs from the execute session. Require the existing values for `OwnerEmail`, `SenderEmail`, and both SES identity flags on ordinary pipeline updates. Use an explicitly reviewed operator path for parameter changes. Confirm how the AWS response represents previous values and masked inputs in the validation account, and keep mailbox values out of logs. Add a regression test for a matching template and matching assets with unexpected parameter inputs. Keep the asset freeze active through execution and rollback. [CloudFormation parameter contract](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_Parameter.html) · [Existing verifier tests](../../scripts/verify-release-assets.test.mjs#L140-L184) · [Freeze and approval sequence](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2090-L2099)

### L-01 · Site deployment roles inherit a wildcard bucket scope

**Low. High source confidence. Impact requires an additional matching bucket and effective authorization on it.** `ead8082` reuses `SiteBucketPattern` for the frontend publisher and the infrastructure planner's `_release/*` read. The documented prefix form can cover multiple buckets. The frontend role can list matching buckets, write outside `assets/*`, and delete `static/*`. The planner can read release markers from matching buckets. With a second matching bucket in the same AWS account, the grants cover it as well as the application origin. Cross-account access would additionally require resource-side authorization. The staging-bucket statements already demonstrate how to restrict resource ownership. [S3 ARN helper](../../infra/bootstrap/toolkit.mjs#L62-L82) · [Staging-bucket ownership check](../../infra/bootstrap/toolkit.mjs#L94-L102) · [Site grants](../../infra/bootstrap/toolkit.mjs#L134-L165) · [Documented bucket inputs](../../infra/bootstrap/README.md#L28-L33) · [AWS S3 authorization](https://docs.aws.amazon.com/service-authorization/latest/reference/list_s3.html)

Use the site's exact physical bucket name for the two federated access paths and apply the account-ownership condition to the allows. Retain the media deny. Update the tests to check the ownership condition and denial for a second bucket that matches the current prefix. The current assertions pin the shared bucket expression. [Policy tests](../../infra/bootstrap/policy.test.mjs#L1380-L1442)

### L-02 · Retained Terraform state loses its HTTPS-only bucket policy

**Low. High source confidence. Impact requires toolkit removal, replacement, or disabling the Terraform state resources.** `ead8082` retains `TerraformStateBucket` on deletion and replacement. `TerraformStateBucketPolicy`, which provides the `aws:SecureTransport` deny, uses default deletion and replacement behavior. The retirement operation can therefore leave the versioned state bucket and its objects in the account without its TLS deny. Encryption at rest and public-access blocking are properties of the retained bucket. AWS confirms that CloudFormation removes an `AWS::S3::BucketPolicy` with the default deletion policy. [State bucket and policy](../../infra/bootstrap/toolkit.mjs#L540-L592) · [AWS bucket-policy lifecycle](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-s3-bucketpolicy.html) · [CloudFormation deletion and removal semantics](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)

Retain the HTTPS-only policy alongside the bucket on deletion and replacement. Record ownership and reattachment of the retained resources if the toolkit manages them again. Extend the existing retention test to assert both lifecycle attributes on the policy. [State bucket test](../../infra/bootstrap/policy.test.mjs#L1596-L1647)

## What changed

| Commit in order | Date | Purpose |
| --- | --- | --- |
| `ead8082` | 2026-12-08 | Introduces the GitHub OIDC provider option, scoped pipeline roles, execute-side asset reads, and the optional Terraform state backend. |
| `94e2d4a` | 2026-12-08 | Documents the H-01 relaxation and records implementation and rollout status. |

| File | Added | Removed | Review focus |
| --- | ---: | ---: | --- |
| `infra/bootstrap/toolkit.mjs` | 268 | 4 | High. Federation, role chaining, S3 mutation, state retention, and deploy permissions. |
| `infra/bootstrap/policy.test.mjs` | 468 | 4 | Low. Tests for trust, privilege scope, feature conditions, provider configuration, and size. |
| `infra/bootstrap/README.md` | 43 | 0 | Medium. Parameter setup and assurances about the new trust boundary. |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 29 | 2 | Medium. F0 handler permissions, implementation record, and rollout dependencies. |
| `README.md` | 10 | 0 | Low. Summary of H-01 and the planned compensating controls. |

## Blast radius and history

| Boundary | Direct consumers or grants per toolkit | Effective scope |
| --- | --- | --- |
| GitHub OIDC subject builder | One helper and six roles, across four named workflows and four environments | Four roles with GitHub enabled. Two additional Terraform roles when Terraform state is enabled. Each role uses an exact audience and subject. |
| Toolkit operator trust | Two trust updates, one GitHub principal added to each | The infra planner gains change-set preparation and staging writes through the prepare and publishing roles. The infra executor gains execution and staging reads through the execute role. Both target one application stack. |
| Frontend and backend | Two roles | One configured distribution and rewrite function, the site bucket set matched by the input pattern, and the Lambda function names and qualified ARNs matched by the stack's contact prefix. |
| Terraform backend | Two roles, one bucket, one state key and one lock key | Plan reads state. Apply writes state and manages its lock. The state key has no delete grant. The bucket retains prior object versions for 90 days. |

`4273b17` addressed H-01 by removing GitHub federation from a combined build-and-deploy job and replacing the default CDK administrator execution role with separated operator sessions and a scoped CloudFormation role. `84fa2d4` added the staging bucket owner condition. `ead8082` restores federation through six purpose-specific roles and adds two conditional trust principals. The exact OIDC subject, human operator principals, scoped CloudFormation service role, workload boundary, and staging-bucket deny are visible in the reviewed source. The original deployment job's broad bootstrap access does not return in this diff. [Original H-01](PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md#L44) · [Federated trust](../../infra/bootstrap/toolkit.mjs#L30-L52) · [Operator trust](../../infra/bootstrap/toolkit.mjs#L186-L202) · [Asset freeze](../../infra/bootstrap/toolkit.mjs#L262-L267) · [Role attachments](../../infra/bootstrap/toolkit.mjs#L435-L500)

The SES follow-up established the freeze-and-verify procedure. The staging deny still limits asset mutation during the freeze, and the execute role gains the reads needed to verify it. AWS authorizes execution at the application-stack scope here. The reviewed ARN, guard result, and freeze are checked through the operator procedure and planned workflow. The prior CSP and access-log follow-ups concern other runtime and provisioning paths, which were outside this review. [SES follow-up](PORTFOLIO_SES_CONFIGURATION_SET_FOLLOW_UP_2026-12-01.md#L16) · [CSP and logging follow-up](PORTFOLIO_CSP_LOGGING_FOLLOW_UP_2026-12-04.md) · [AWS CloudFormation authorization](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudformation.html)

## Test coverage and rollout verification

| Area | Evidence | Remaining verification |
| --- | --- | --- |
| Templates | All 73 bootstrap policy tests passed. The rendered compact template is 44,444 bytes. Tests cover condition placement, all six trust documents, inline policy size, role separation, and the state bucket. | Published role assumption and CloudFormation behavior for the enabled configuration. |
| Release tooling | All 195 tooling tests passed, including existing credential-free workflow and frozen-asset checks. Changed JavaScript passed Oxlint, changed files passed Prettier, and the committed diff passed `git diff --check`. | Execute-side parameter checks from M-01. The current branch has no matching deployment workflows. |
| GitHub environments | B4 records `main`-only restrictions on four environments, an owner reviewer on `prod` and `cloudflare`, self-review enabled, and administrator bypass disabled. | F4 checks the actual token and role. Include intended reusable callers in the rollout checks. GitHub's `job_workflow_ref` identifies the called workflow, and environment branch rules separately check the run's `GITHUB_REF`. [B4](../superpowers/plans/2026-12-02-publication-and-cicd.md#L993-L1028) · [F4](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1428-L1462) · [GitHub reusable-workflow claims](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-with-reusable-workflows) · [GitHub environment rules](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#deployment-branches-and-tags) |
| Terraform state | The tests pin the exact state and lock ARNs, and the default-workspace restriction aligns with the intended layout. Terraform 1.17.3 tolerates denied enumeration under its default workspace prefix. | K6 should verify initial backend initialization and state reads in a fresh bucket, and confirm that apply releases the current lock object. [Terraform S3 backend](https://developer.hashicorp.com/terraform/language/backend/s3) · [Terraform 1.17.3 implementation](https://github.com/hashicorp/terraform/blob/v1.17.3/internal/backend/remote-state/s3/backend_state.go) · [K6](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2435-L2465) |

## Rollout recommendation

- Before infra CD handles production, close M-01 and verify the actual OIDC subjects, role assumptions, guard behavior, and freeze sequence through F3, F4, and I4. Record which controls are verified as each workflow becomes active. The current README describes several future controls in the present tense. [README security review](../../README.md#L548-L556) · [F3](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1403-L1426) · [I4](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1987)
- Narrow the site grants as part of enabling frontend CD. Preserve state and transport protections together before adopting the optional remote backend, then complete K6 with the role policies as deployed. [Toolkit guide](../../infra/bootstrap/README.md#L152-L179)

## Scope and confidence

Focused review of the committed delta in a 220-path repository, with all changed files read and deeper tracing through the release verifier, AWS trust and policy generation, app parameters, and Terraform state lifecycle. Git history and blame established the original H-01 remediation and the later role changes. Static conclusions have high confidence. Deployment behavior and impact depend on live environment settings, AWS resource inventory, and workflows still in the plan. Verification used local tests and tooling and published service references. The full `pnpm check` gate was unverified because the pinned pnpm release could not be fetched and verified. Live cloud verification remains pending.
