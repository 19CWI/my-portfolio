# SES configuration set differential security review

December 1, 2026 · `main` at `<pre-purge commit>` → `worktree-ses-configuration-set` at `<pre-purge commit>`

## Executive summary

**Overall risk is Medium. Production rollout is conditional on freezing and verifying the release assets before executing the change set.** The new rollout plan carries forward the root README's optional freeze, while the toolkit operator guide requires the freeze to preserve the separation between release preparation and execution. The application change preserves the sender and owner-only recipient restrictions introduced by the previous security remediation. The CloudFormation execution policy matches the 13 actions declared by the public SES configuration-set create, read, update, and delete handlers in `us-east-1`.

| Severity | Count |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 1 |
| Low | 3 |

Reviewed 13 of 13 changed files, including six commits and 518 additions and 12 deletions. All 72 targeted tests passed. Three verification gaps remain across live IAM and mail delivery, Lambda update and rollback, and operator procedures. No changed runtime path has more than five direct production call sites. Git history showed that the prior owner-only notification control remains in place.

## Findings

### M-01 · The rollout plan permits execution with mutable release assets

**Medium · High source confidence · Requires asset-publishing access while publication is open.** The new plan tells the operator to open publication for preparation, inspect the change set, and optionally freeze the asset bucket before execution. The prepare and file-publishing access can still write to the toolkit asset bucket until the conditional bucket-policy deny takes effect. The synthesized contact Lambda references the deployment zip by bucket and key without a version ID. If the object at that key changes after review, the reviewed change-set ARN and the hash of the original local assembly provide no assurance that the Lambda receives the reviewed bytes. One changed Lambda code asset is directly in scope. The same release procedure covers the site assets. [New rollout plan](../superpowers/plans/2026-12-01-ses-configuration-set.md#L264) · [Asset permissions](../../infra/bootstrap/toolkit.mjs#L49) · [Conditional deny](../../infra/bootstrap/toolkit.mjs#L104) · [Change-set preparation](../../scripts/prepare-release.mjs#L123)

**History and recommendation.** Plan commit `<pre-purge commit>` repeats the optional freeze already present on `main` in the root README. The procedure in the toolkit guide, introduced by the `<pre-purge commit>` deployment-role remediation, requires a freeze and verification of the referenced bytes. Use that procedure as the production gate. Complete publication, set and verify `FreezeAssets=true`, verify the exact referenced S3 objects against the reviewed release, and approve and execute the recorded ARN while the freeze remains active. Align the plan and the root release instructions. The policy tests assert the generated deny, and the release tests verify the local assembly digest. Release-time verification of the deployed object bytes remains an operator step. [Root release instructions](../../README.md#L216) · [Toolkit procedure](../../infra/bootstrap/README.md#L82) · [Policy tests](../../infra/bootstrap/policy.test.mjs)

### L-01 · The toolkit grants management of every configuration set with the stack prefix

**Low · High source confidence · Requires a CloudFormation execution path or equivalent privileged access.** Commit `<pre-purge commit>` authorizes lifecycle operations against `configuration-set/${AppStackName}-*`. The app creates one fixed name, `${AppStackName}-contact-mail`. A separate set in the same account and Region can match the prefix even if another workload owns it. The execution grant reaches deletion and changes to sending and delivery options on any such matching set. The contact Lambda's own send policy references the exact set and retains the mailbox restrictions. The other sets that currently match the prefix depend on live inventory. [Execution policy](../../infra/bootstrap/portfolio-execution-policy.json#L225) · [Workload boundary](../../infra/bootstrap/toolkit.mjs#L84) · [Configuration set and runtime policy](../../infra/lib/constructs/contact-service.ts#L85) · [SES IAM reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sesv2.html)

Scope the execution grant and the workload boundary's configuration-set entry to `${AppStackName}-contact-mail`. Keep the schema-derived action list and change the ARN assertions to pin the exact resource. The current tests pin the prefix and the 13 distinct actions. [Toolkit policy tests](../../infra/bootstrap/policy.test.mjs#L114)

### L-02 · A Lambda rollback can temporarily break contact submissions

**Low · High source confidence, moderate confidence in the timing on a live stack.** Commits `<pre-purge commit>` and `<pre-purge commit>` add a required bootstrap variable and introduce it in the same Lambda update that deploys the code. The signed function URL targets the unqualified function. AWS documents a window between CloudFormation's sequential Lambda configuration and code updates. During a rollback that removes the variable while the new code can still run, an invocation in that window can fail during Nest initialization before the S3 archive write. The same condition affects the legacy integration where it still exists. This is distinct from a rejected SES send after a successful write, which the existing service logs while returning success. [Required variable](../../backend/apps/contact/src/contact.config.ts#L33) · [Bootstrap](../../backend/libs/common/src/bootstrap.ts#L44) · [Lambda environment](../../infra/lib/constructs/contact-service.ts#L105) · [Ingress wiring](../../infra/lib/portfolio-stack.ts#L34) · [Archive and send ordering](../../backend/apps/contact/src/contact.service.ts#L46) · [CloudFormation Lambda update behavior](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html)

For a rollout that requires continuous contact intake, stage the set, IAM policy, and Lambda environment ahead of the code, then reverse that order for rollback. A versioned deployment with alias-qualified ingress is another option if the release process needs atomic code and configuration changes. The synth confirms that the function references the set and depends on its inline policy. The config test confirms the missing variable throws, and the Lambda test covers a configured request. Neither exercises the live update and rollback window. [Config test](../../backend/apps/contact/src/contact.config.spec.ts#L14) · [Lambda test](../../backend/apps/contact/src/contact.lambda.spec.ts#L89)

### L-03 · The old configuration set cleanup checks only event destinations

**Low · High source confidence · Requires optional administrator cleanup and another sender using the set.** The new plan's preflight checks the contact sender and, conditionally, its domain. The cleanup then uses the event-destination list to decide whether the old set is unused. That list identifies event routing. It gives no inventory of other identities that use the set as their default or applications that name it explicitly. If any such dependency exists, deletion can interrupt other mail. Detaching a domain default can also change the delivery settings of other senders under that domain. A successful contact smoke test exercises the new set. [Preflight](../superpowers/plans/2026-12-01-ses-configuration-set.md#L206) · [Optional cleanup](../superpowers/plans/2026-12-01-ses-configuration-set.md#L292) · [Event destinations API](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_GetConfigurationSetEventDestinations.html) · [SES default-set behavior](https://docs.aws.amazon.com/ses/latest/dg/managing-configuration-sets.html#understanding-default-configuration-sets)

Leave detachment and deletion out of this rollout unless the SES operator has inventoried default associations, domain inheritance, and explicit references across senders, and has validated the affected workloads. No change to identity defaults is required for the app to use the new set. [Sending with an explicit set](https://docs.aws.amazon.com/ses/latest/dg/managing-configuration-sets-default-overriding.html)

## What changed

All branch commits are dated December 1, 2026. The merge base and the local `main` and `origin/main` refs resolve to `<pre-purge commit>`. HEAD resolves to `<pre-purge commit>`. The starting worktree had no tracked or untracked changes in Git status.

| Commit | Change |
| --- | --- |
| `<pre-purge commit>` | Threads an explicit configuration set through the contact app and covers SDK input and startup configuration. |
| `<pre-purge commit>` | Provisions a named TLS-required set and grants the Lambda permission to send through it. |
| `<pre-purge commit>` | Moves the test environment helper to module scope. |
| `<pre-purge commit>` | Adds workload-boundary and CloudFormation execution permissions for configuration sets. |
| `<pre-purge commit>` | Pins the policy test to the full handler action list. |
| `<pre-purge commit>` | Documents deployment and optional cleanup. |

| Changed file | Added | Removed | Review risk |
| --- | ---: | ---: | --- |
| `backend/apps/contact/src/adapters/ses-mailer.spec.ts` | 28 | 0 | Low |
| `backend/apps/contact/src/adapters/ses-mailer.ts` | 2 | 0 | High, external call |
| `backend/apps/contact/src/contact.config.spec.ts` | 31 | 0 | Low |
| `backend/apps/contact/src/contact.config.ts` | 8 | 0 | Medium, startup requirement |
| `backend/apps/contact/src/contact.lambda.spec.ts` | 2 | 0 | Low |
| `backend/apps/contact/src/contact.module.ts` | 1 | 1 | High, mail adapter wiring |
| `docs/superpowers/plans/2026-12-01-ses-configuration-set.md` | 308 | 0 | High, operator instructions |
| `infra/bootstrap/README.md` | 3 | 1 | Low, contextual documentation |
| `infra/bootstrap/policy.test.mjs` | 51 | 0 | Low |
| `infra/bootstrap/portfolio-execution-policy.json` | 24 | 0 | High, deployment permissions |
| `infra/bootstrap/toolkit.mjs` | 11 | 6 | High, workload permissions boundary |
| `infra/lib/constructs/contact-service.ts` | 21 | 4 | High, SES resource and Lambda role policy |
| `infra/test/portfolio-stack.test.ts` | 28 | 0 | Low |
| **Total** | **518** | **12** | **13 files** |

## Baseline and Git history

- In `main`, CloudFront routes the signed contact path to an IAM-authorized Lambda URL, and the first two migration stages retain the legacy API integration. The controller applies server-side validation. Accepted requests go through a honeypot check, one private S3 archive write, and one owner notification. Visitor input supplies message content and the validated reply-to address. Trusted configuration supplies the sender and actual recipient. [Ingress](../../infra/lib/portfolio-stack.ts#L34) · [Controller](../../backend/apps/contact/src/contact.controller.ts#L11) · [Contact service](../../backend/apps/contact/src/contact.service.ts#L29) · [Notification template](../../backend/apps/contact/src/emails.ts#L3)
- Baseline blame ties the sender equality, all-recipients equality, and recipient presence conditions in the Lambda policy and workload boundary to `<pre-purge commit>`, the remediation for the prior visitor auto-reply finding. The app identity ARN scope dates to `acac00a`. The branch replaces the identity-only resource shape with identity plus configuration set and preserves all three predicates. The boundary update also preserves the identity entry. The Git pickaxe and blame checks found no reintroduction of the visitor reply path or removal of the mailbox checks. [Previous review](PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md#L50) · [Current Lambda policy](../../infra/lib/constructs/contact-service.ts#L114) · [Current boundary](../../infra/bootstrap/toolkit.mjs#L84)
- Baseline mail omits an explicit set, allowing an identity default to apply. The head sends with the stack set, whose definition requires TLS to the recipient mail server. SES treats the configuration set as optional in its authorization model, so the normal Lambda application's mandatory environment value and explicit SDK request establish set use. For local AWS mode, omitting the environment value continues to permit identity-default behavior. [Current runtime configuration](../../backend/apps/contact/src/contact.config.ts#L23) · [SDK request](../../backend/apps/contact/src/adapters/ses-mailer.ts#L5) · [IAM resource types](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sesv2.html) · [TLS delivery options](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-ses-configurationset-deliveryoptions.html)
- The deployment trust chain remains GitHub build → separate prepare and execute operator roles → scoped CloudFormation service role → bounded application roles. The application and toolkit mailbox parameters must agree, the sender must be verified, and the recipient must be eligible for delivery under the account's SES status. The production rollout still assumes those live settings align. [Toolkit role separation](../../infra/bootstrap/toolkit.mjs#L49) · [App boundary setting](../../infra/bin/app.ts#L39) · [Mailbox setup](../../README.md#L171)

## Blast radius

Counts refer to production wiring in source and logical resources in one signed validation synth. The separate legacy and signed integrations converge on the same function. Tests and documentation references are excluded from call counts.

| Changed surface | Direct production reach | Downstream effect |
| --- | --- | --- |
| `loadContactConfig` → `SesMailer` | One Nest config provider, one adapter factory, and one service call to the mailer | One SES SDK call per accepted submission after the S3 write. |
| `ContactService` CDK construct | One instantiation and one contact Lambda definition | Up to two ingress integrations during cutover, one private archive, one SES set and one exact set grant. |
| Toolkit workload boundary | One generated managed policy and two role attachments in the signed validation template | Only the contact role has a matching SES identity-policy allow in that template. |
| Toolkit configuration-set execution grant | One generated CloudFormation execution role per toolkit | One intended stack-managed set. Effective management extends to all matching names in the account and Region. |
| Release asset freeze and cleanup | One documented release procedure and one optional cleanup path | The freeze governs the release asset bucket. Cleanup can reach other SES senders if they share the old set. |

## Tests and verification

| Check | Result |
| --- | --- |
| `node --test scripts/*.test.mjs infra/bootstrap/policy.test.mjs` | 24 passed. Confirms role separation, freeze policy shape, SES condition preservation, and configuration-set permissions. |
| `pnpm --filter @portfolio/backend test` | 21 passed across seven files. Confirms config requirements, SDK request fields, owner-only Lambda request handling, and existing archive-first failure behavior. Windows SWC required the trusted user cache for this run. |
| `pnpm --filter @portfolio/infra test` | 27 passed. Confirms the TLS setting, environment reference, IAM resources and conditions, and stage and naming behavior. |
| Backend and infra `typecheck` scripts | Both passed. |
| Signed validation CDK synthesis with a fixture account and local build assets | Confirmed the configuration set name and `Ref`, the function's dependency on its IAM policy, the unqualified function URL, and the Lambda code's unversioned S3 reference. |
| Independent CloudFormation schema comparison | Exact match against the public `us-east-1` create, read, update, and delete handler union. `ListConfigurationSets` appears only under the list handler. [AWS schema downloads](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/resource-type-schemas.html) |
| `git diff --check main...HEAD` | Passed. |

Three verification gaps remain. First, the tests mock the AWS service calls. A validation-stack rollout can confirm that the effective boundary permits the new set for the owner, rejects other recipients, and delivers to the owner over the configured TLS path. Second, assertions describe steady-state templates and requests. They leave invocation behavior during deployment and rollback to be validated. Third, release and policy tests check hashes and template controls individually. The rollout relies on operator confirmation of frozen object bytes and, if cleanup proceeds, a separate dependency inventory. No line-coverage percentage was measured.

## Scope and confidence

Focused differential review of a medium-sized repository with 142 tracked paths, including 104 script and source files counted by extension. Compared the committed range, read all changed files and the immediate runtime, IAM, and release dependencies, checked Git blame and pickaxe history, counted production call sites, and compared the generated permission list against AWS's public schema. Confidence is high for the policy and source behavior and moderate for production impact, which depends on operator decisions, deployment timing, and account state. Verification used local tests, synthesis, and public AWS documentation. Live AWS resources, mail delivery, policy propagation, S3 asset bytes, and identity associations remain unverified.
