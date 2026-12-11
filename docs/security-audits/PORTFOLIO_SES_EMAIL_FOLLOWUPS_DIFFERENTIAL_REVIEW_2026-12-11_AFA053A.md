# SES and email follow-ups differential security review

**Review date** 2026-12-11  
**Branch** `worktree-ses-email-followups`  
**Base** `2724fd9e55e3eca0d096701d1f77c9b501af6d1c` (`origin/main` and merge base)  
**Reviewed head** `afa053a6c27bd43a97075f02ac267ed43fd744d3`

## Executive summary

**Overall risk is medium. Recommendation is conditional.** Split the current worktree into the planned PRs and complete their individual gates before merging or deploying. The infrastructure diff narrows the existing ACM validation grant and adds the intended SPF record. The new authority over apex TXT persists after the SPF rollout, even though the rollout's value inspection applies only to the drill.

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 2 |
| Low | 2 |

Reviewed 13 of 13 changed files across 12 commits. The offline application template added one resource and changed two properties. The offline toolkit template changed two policy-bearing resources and added two parameters and a rule. Two high-risk integration surfaces remain open for verification in the live environment: the reviewed toolkit change set and the application change sets for I4 case 2.

## Findings

### SES-01 · Medium · Merging this branch as PR 0 skips the staged rollout

**Evidence** The plan designates this worktree as docs-only PR 0, gates PR 1 on the apex DNS inventory and gates PR 2 on the deployed toolkit update. The reviewed head contains the IAM changes, the new Route 53 record and both application markers. Task 0.1, Task 0.2 and D0 are still unchecked in the committed plan. The roadmap records the owner's production-access decision while the README still describes operation in the sandbox. [Plan, lines 149–177](../superpowers/plans/2026-12-11-ses-email-followups.md#L149), [plan, lines 208–217](../superpowers/plans/2026-12-11-ses-email-followups.md#L208), [D0](../superpowers/plans/2026-12-11-ses-email-followups.md#L525), [ROADMAP](../../ROADMAP.md#L24), [README](../../README.md#L949).

A direct merge to `main` matches the workflow's `infra/**` push filter because the stack constructs are outside `infra/bootstrap/**`. The workflow can prepare the SPF addition before B1 has granted the execution role apex TXT access or before Task 0.2 has selected the SPF path. Production approval and the asset freeze still gate execution. If approved against the baseline toolkit, the Route 53 write is outside the role's permissions and can fail the stack update. An existing apex TXT set can independently cause the create to fail, which is why the same deployment must follow the marker-only path if that preflight finds one. [Workflow trigger](../../.github/workflows/cd-infra.yml#L8), [execute gate](../../.github/workflows/cd-infra.yml#L136), [plan fallback](../superpowers/plans/2026-12-11-ses-email-followups.md#L233), [AWS guidance on conflicting record creation](https://repost.aws/knowledge-center/cloudformation-resolve-route53-errors).

**History and scope** The code lands in `40ad5d2`, `89a876a` and `8d4cb52`. The final plan commit `afa053a` added the PR 0 and PR 1 gates without separating the branch contents. One push-triggered workflow and one application stack are involved, with up to two chained deploy jobs. Local synthesis verifies the triggering stack changes. No automation test checks the composition and ordering of the three PRs.

**Resolution** Create the docs-only PR 0, record D0 before merging it and keep the SPF deployment documentation with the applicable stage. Apply Task 0.2 to PR 1 before merging and verify B1 reaches `UPDATE_COMPLETE` before merging PR 2. Check the actual diff of each PR against its target branch.

### SES-02 · Medium · The execution role keeps broad apex TXT authority after the release

**Evidence** The new statement grants `route53:ChangeResourceRecordSets` on the configured hosted zone for the apex TXT name and type. With no action selector, the grant includes create, upsert and delete across that name and type. Route 53's IAM condition keys have no record-value restriction. This policy is attached to the general CloudFormation execution role. The plan checks the intended value for A and A′ and withdraws the grant on the marker-only path. It leaves the grant in place on the SPF path, and the general release guard does not require additional guarded-change approval for an ordinary in-place Route 53 record edit. [New grant](../../infra/bootstrap/portfolio-mail-domain-policy.json#L68), [role attachment](../../infra/bootstrap/toolkit.mjs#L480), [runbook value check](../superpowers/plans/2026-12-11-ses-email-followups.md#L437), [grant withdrawal](../superpowers/plans/2026-12-11-ses-email-followups.md#L268), [release guard](../../scripts/prepare-release.mjs#L180), [Route 53 condition keys](https://docs.aws.amazon.com/service-authorization/latest/reference/list_route53.html).

A later approved stack update can replace the DNS data at the apex. That authority covers SPF, future TXT verification records and any other apex TXT data. It can affect services that accept apex TXT as proof of domain control. Exploitability depends on privileged CloudFormation access or a stack change reaching production approval. The public contact endpoint has no path to this permission. The baseline already permits writes to the MAIL FROM subdomain and DMARC record, so the new exposure is authority over the apex TXT set itself. [Existing mail DNS grants](../../infra/bootstrap/portfolio-mail-domain-policy.json#L24), [example of apex TXT domain verification](https://learn.microsoft.com/en-us/microsoft-365/enterprise/external-domain-name-system-records).

**History and scope** `40ad5d2` adds this capability. One attached execution role gains access to one hosted zone and one name/type pair. The reviewed application template has one intended writer. The policy test verifies the allowed pair and several denied pairs. It provides no action or record-value enforcement.

**Resolution** Choose and record a steady-state control before deploying B1. One option is to withdraw the grant after the successful release and temporarily restore it through toolkit review for future approved DNS changes. If the grant stays, extend the release approval guard to require explicit review for effective modifications to the apex TXT set. Bind the B2 template check to the preflight zone by reporting a local `HostedZoneId` match without sharing the ID. Keep create and rollback permissions available during the initial release.

### SES-03 · Low · The custom-domain bootstrap and certificate recovery instructions leave token discovery implicit

**Evidence** The toolkit now rejects `unused` ACM tokens as soon as a real `DomainName` is supplied, irrespective of `AllowWildcardIds`. The production plan explicitly reads tokens from an already-issued certificate. The generic creation and replacement instructions say to read the certificate or hosted zone without describing the prerequisite when starting in a fresh account or recovering without the existing records. The app normally provisions its certificate through CloudFormation, so the documented default path cannot supply those values in a fresh custom-domain environment. The default-domain validation environment avoids this dependency. [Creation instructions](../../infra/bootstrap/README.md#L7), [replacement instructions](../../infra/bootstrap/README.md#L150), [parameter rule](../../infra/bootstrap/toolkit.mjs#L369), [application certificate](../../infra/lib/portfolio-stack.ts#L78), [production discovery](../superpowers/plans/2026-12-11-ses-email-followups.md#L192).

**History and scope** `40ad5d2` adds the rule and instructions. The affected path is first deployment or recovery of one custom-domain stack and its certificate. The rule is unit tested. There is no rehearsal for discovery when the certificate or validation records are absent.

**Resolution** Add an operator path to obtain both tokens in the target account before bootstrapping the custom domain. Include how to obtain the validation records from a separately reviewed ACM request and how to preserve the pinned names during cutover. For a new name, clarify which operator can make that discovery request before the execution role's `RequestCertificate` scope expands. [ACM DNS validation and token reuse](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html).

### SES-04 · Low · The marker-only runbook asks to retain apex TXT values in the repository

**Evidence** Task 0.2 stores the original set privately and says to share only its equality result. The marker-only instructions then say D1 records the existing set's values. Part D calls for a docs PR and gives a value-free inventory description. Following the earlier wording can copy third-party TXT verification data into persistent Git history even though the snapshot comparison only requires a match result. Severity is low because records on a publicly delegated apex can already be observable while published. [Private snapshot](../superpowers/plans/2026-12-11-ses-email-followups.md#L180), [conflicting instruction](../superpowers/plans/2026-12-11-ses-email-followups.md#L263), [D1](../superpowers/plans/2026-12-11-ses-email-followups.md#L532).

**History and scope** The marker-only instructions and evidence handling evolved in `9ccfc3a`, `e38a157` and `5119b55`. The affected surface is one private DNS snapshot and one docs PR. This is a runbook review finding.

**Resolution** Record the existence of the set, the deferred SPF decision and the snapshot comparison result. Keep the values in the private operator snapshot.

## What changed

All 12 branch commits are dated 2026-12-11. The plan and roadmap landed first, followed by the toolkit grant, stack record, marker changes and the final rollout gates.

| File | Added | Removed | Review priority |
| --- | ---: | ---: | --- |
| `README.md` | 4 | 1 | Low |
| `ROADMAP.md` | 22 | 8 | Low |
| `docs/superpowers/plans/2026-12-11-ses-email-followups.md` | 627 | 0 | High, production rollout |
| `infra/bootstrap/README.md` | 28 | 18 | Medium, operational prerequisites |
| `infra/bootstrap/policy.test.mjs` | 49 | 4 | Low |
| `infra/bootstrap/portfolio-execution-policy.json` | 22 | 5 | High, DNS permissions |
| `infra/bootstrap/portfolio-mail-domain-policy.json` | 12 | 0 | High, DNS permissions |
| `infra/bootstrap/toolkit.mjs` | 14 | 0 | High, execution role and rule |
| `infra/lib/constructs/contact-service.ts` | 1 | 1 | Medium, deployment trigger |
| `infra/lib/constructs/mail-domain.ts` | 11 | 1 | High, public DNS and rollback |
| `infra/lib/constructs/security-headers.ts` | 1 | 1 | Medium, deployment trigger |
| `infra/test/mail-domain.test.ts` | 21 | 6 | Low |
| `infra/test/portfolio-stack.test.ts` | 4 | 2 | Low |
| **Total** | **816** | **47** | |

### Historical context and trust boundaries

- Baseline blame traces `DnsValidationAndAliases` to security hardening commit `4273b17`. `40ad5d2` removes its two wildcard DNS names, limits apex and www aliases to A/AAAA and separates the two exact ACM CNAME names. This closes the overlap with underscore-prefixed names below the apex. The three dedicated SES DKIM names have their own policy, introduced in `3ebea32`. [Alias and ACM policy](../../infra/bootstrap/portfolio-execution-policy.json#L315), [SES DKIM policy](../../infra/bootstrap/portfolio-mail-domain-policy.json#L23), [original follow-up note](../superpowers/plans/2026-12-02-ses-domain-identity.md#L820).
- An administrator updates the toolkit. The prepare role creates a change set for the application stack. The production-approved execute job verifies the freeze and reviewed artifacts before CloudFormation invokes the execution role. The workload boundary and Lambda role each constrain SES recipients to `OwnerEmail`. [Toolkit role separation](../../infra/bootstrap/toolkit.mjs#L107), [execution gate](../../.github/workflows/cd-infra.yml#L136), [workload boundary](../../infra/bootstrap/toolkit.mjs#L232), [Lambda grant](../../infra/lib/constructs/contact-service.ts#L149).
- The apex SPF policy applies to the apex envelope sender or HELO identity. SES uses the `mail.` subdomain for custom MAIL FROM and falls back to its own domain on MX failure under the configured behavior. The plan requires the owner to confirm that other legitimate senders do not use the apex before publication. [Mail domain configuration](../../infra/lib/constructs/mail-domain.ts#L73), [sender preflight](../superpowers/plans/2026-12-11-ses-email-followups.md#L155), [SES MAIL FROM behavior](https://docs.aws.amazon.com/ses/latest/dg/mail-from.html).
- `89a876a` covers first-create rollback with `RetainExceptOnCreate` and retains replacements. The existing imported mail-record lifecycle assertions still pass. The actual Route 53 rollback and collision behavior in this environment requires an operator check if a release fails. [Construct](../../infra/lib/constructs/mail-domain.ts#L126), [retention tests](../../infra/test/mail-domain.test.ts#L48), [CloudFormation deletion policies](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html).

## Blast radius

| Change | Direct use and affected resources | Breadth |
| --- | --- | --- |
| `SiteAliases` and `CertificateValidation` | One inline policy on one execution role for one hosted zone. Four A/AAAA alias name/type pairs and two CNAME validation names. | Low |
| `ApexSpfRecord` and the SPF construct | One managed policy attachment and one added record. `MailDomain` has one production construct call site in `PortfolioStack`. | Low |
| Lambda and response-headers markers | One production construct call site each. One function and one response-headers policy. A successful stack execution can start one backend and one frontend chain. | Low |

Counts use production call sites and separately list affected cloud resources. The changes have no 21-or-more-caller surface. [Production construct calls](../../infra/lib/portfolio-stack.ts#L40), [headers call](../../infra/lib/constructs/static-site.ts#L206), [chained jobs](../../.github/workflows/cd-infra.yml#L240).

## Test coverage and verification

| Check | Result |
| --- | --- |
| Node tooling and bootstrap policy suites | Passed using the installed Node 26.14.0. |
| Infrastructure Vitest suite | 117 passed across eight files. |
| Lint, formatting for the 13 changed files and branch diff whitespace | Passed. |
| Offline CDK synthesis | Passed for base and head with the same built assets and fixture context. The only paths were the added `MailApexSpfE1FFFF12`, `ContactFunction1CFEEAD3.Properties.Description` and `SiteHeadersPolicy3220F567.Properties.ResponseHeadersPolicyConfig.Comment`. |
| Offline toolkit template comparison | Confirmed two token parameters, one rule and changes to the execution role's inline policy and mail-domain managed policy. Compact head template measured 46,180 bytes. |
| Pinned `pnpm check` | The pinned pnpm 11.23.0 could not be verified because registry access failed. The independent checks above ran locally. |

The policy tests cover singleton name/type cases across attached policies, token shape, unused-token rejection and policy size. They do not simulate real multi-record Route 53 requests or bind the certificate tokens to the deployed certificate. The CDK tests cover the apex value and retention policies, and the synthesis comparison shows that the distribution, execution role, SES identities and six prior mail DNS sets are structurally identical between the two application templates. The repo has change-set guard and workflow tests, but no combined recorded A, A′ or R fixture or live case-2 evidence for this branch. A live change-set review still needs to confirm the actual dependent rows, guard results, freeze, approval sequence and chained deployments. [Policy matrix test](../../infra/bootstrap/policy.test.mjs#L723), [token rule test](../../infra/bootstrap/policy.test.mjs#L890), [apex test](../../infra/test/mail-domain.test.ts#L103), [change-set guard tests](../../scripts/prepare-release.test.mjs#L76), [live gate](../superpowers/plans/2026-12-11-ses-email-followups.md#L393).

## Review scope and confidence

Focused review of 183 tracked source and configuration files by repository file type, with coverage of all 13 changed files and direct dependencies in the deployment path. Used baseline history and blame, source review, local synthesis and comparison, policy test review and production caller counts. The worktree was clean at the start. Confidence is high in the branch diff, generated templates and permission statements. Live AWS account settings, DNS answers, IAM decisions and CloudFormation change-set output remain operator evidence. The review used local fixtures and made no live AWS or DNS queries.

## Key commits

| Commit | Review relevance |
| --- | --- |
| `4273b17` | Baseline security hardening and original wildcard validation statement |
| `3ebea32` | Baseline managed policy for the SES domain and its DNS records |
| `b488b13` through `5119b55` | Rollout design, manual verification and fallback |
| `40ad5d2` | Toolkit policy changes and certificate token rule |
| `89a876a` | Apex SPF and rollback behavior |
| `8d4cb52` | Lambda and CloudFront markers for I4 case 2 |
| `a300631`, `bf80b2c` | Toolkit and SPF deployment documentation |
| `afa053a` | Latest PR 0 and PR 1 gates |
