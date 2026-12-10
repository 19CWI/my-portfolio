# Backend deployment differential security review

Reviewed December 9, 2026 for `feat/backend-deploy` at `27704496415eafdc28386704571f05a823ce0b7d`. The comparison starts at `e751df96e2a4dd96b8949228621dcc1ff001d9ef`, the merge base and locally recorded `origin/main`.

## Executive summary

**Overall rollout risk is high. Recommendation is conditional approval for H2 as a standalone script.** Resolve H2-01 before running H3 against production. The staged deployment described in the plan changes the live contact endpoint before the script verifies its candidate, and the advertised alias rollback cannot recover that endpoint at the current stage. Complete the remaining production gates below before enabling backend CD or switching CloudFront to `live`.

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 1 |
| Medium | 4 |
| Low | 2 |

Reviewed all four changed files. The diff introduces two privileged CLI operations on one contact Lambda and its `live` alias. At the current revision, no checked-in production workflow invokes them. This review found release-control and recovery gaps. The production HTTP handler, origin access grants and IAM policies have no changes in this range.

## What changed

| Commit | Date | Change |
| --- | --- | --- |
| `04b8ffe` | 2026-12-09 | Add Lambda publishing, smoke testing, promotion and rollback. Add script and handler tests. |
| `2770449` | 2026-12-09 | Record H2 implementation and leave H3 and H4 pending. |

| Path | Added | Removed | Review risk | Direct reach |
| --- | ---: | ---: | --- | --- |
| `scripts/backend-deploy.mjs` | 354 | 0 | High | Deploy and rollback CLI modes, one function and one alias |
| `scripts/backend-deploy.test.mjs` | 450 | 0 | Low | 17 tests run by `test:tools` |
| `backend/apps/contact/src/contact.lambda.spec.ts` | 9 | 0 | Low | One added handler test |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 27 | 3 | Low | H2 status and implementation notes |
| **Total** | **840** | **3** | | |

## Baseline and trust boundaries

- Public contact requests reach CloudFront’s `/api/*` behavior. The viewer function checks the exact contact path, POST method and payload-hash header. WAF applies contact rate limits. The origin uses IAM-authenticated Function URLs and distribution-scoped invocation permissions. The committed `function` stage serves the unqualified URL and `$LATEST`. Both URLs and their grants exist at that stage. H4 moves the origin to `live` while retaining the original URL. See `infra/cdk.json:26`, `infra/lib/constructs/static-site.ts:92–141,228–240,260–269`, `infra/lib/portfolio-stack.ts:48–57,114–131`, and `README.md:490–505`.
- CloudFormation creates the initial version and alias. The intended steady state is that ordinary stack updates change `$LATEST` and backend CD owns `live`. The scoped `gh-backend` role can update, publish, invoke, read configuration, and move the contact alias. Its OIDC trust requires the immutable repository subject prefix, the `prod` environment and `cd-backend.yml` on main. The checked-in frontend workflow demonstrates the approval boundary, artifact checks and shared `prod-write` job queue. See `infra/lib/constructs/contact-service.ts:166–173`, `infra/bootstrap/toolkit.mjs:30–49,77–80,153–168,540–546`, and `.github/workflows/cd-frontend.yml:46–138,156–172`.
- The application rejects invalid input before the service can store or send it. Accepted submissions that pass the honeypot check go to S3 before notification by SES. The Lambda execution role can write to the private archive prefix and send to the configured recipient under the specified sender identity and configuration set. See `backend/apps/contact/src/contact.controller.ts:6–16`, `backend/apps/contact/src/contact-validation.pipe.ts:10–21`, `backend/apps/contact/src/contact.service.ts:29–55`, and `infra/lib/constructs/contact-service.ts:51–69,128–163`.
- The new script resolves the function from a stack output, hashes the ZIP, writes `$LATEST`, waits, publishes, and confirms the candidate digest and selected configuration fields before a direct qualified Invoke. Rollback validates the supplied version number and updates the alias. The planned H3 workflow owns the remaining artifact and authorization boundaries, including binding the reviewed workflow run to the ZIP, acquiring `prod` approval, and holding `prod-write` across freshness and mutation. See `scripts/backend-deploy.mjs:84–144,150–294` and the publication plan at `:1845–1860,2320–2338`.

## Findings

### H2-01 — High — The staged deployment changes served code before smoke testing

**Evidence.** In `04b8ffe`, `update-function-code` writes `$LATEST` at `scripts/backend-deploy.mjs:173–182`, before the qualified smoke at `:219`. A smoke failure prevents the alias write. It has no recovery path for `$LATEST`. The rollback at `:265–294` only moves `live`. The prior H1 review and the H3 plan explicitly describe this ordering, so the risk is a known property of the proposed rollout. The new CLI makes the rollout executable and reports an alias rollback without checking the production origin. See `infra/cdk.json:26`, `infra/lib/portfolio-stack.ts:48–57`, and the publication plan at `:2171–2184,2328–2347`. [AWS Lambda version behavior](https://docs.aws.amazon.com/lambda/latest/dg/configuration-versions.html)

**Impact and preconditions.** The first H3 production run, an equivalent authorized CLI run, or a release after an origin fallback can change the one public contact route while it still reaches `$LATEST`. A candidate that fails smoke can remain on the served route after deployment exits with an error. An operator can then move the alias successfully while the served route continues using the failed candidate. Contacts can fail or the deployed validation and storage behavior can differ from the last verified version. The current branch adds no automatic production invocation.

**Resolution.** Separate candidate validation from service exposure during bootstrap. Validate the release and the alias path in a non-serving environment, then ensure CloudFront serves a known-good immutable version before enabling general backend uploads. A bootstrap that must touch production `$LATEST` needs an explicit recovery procedure for the exact last-good artifact and verification through the served route. Treat `function` as a distinct operating mode and make the CLI or workflow enforce the applicable recovery path. The current test at `scripts/backend-deploy.test.mjs:291–299` asserts alias state only. Add rollout coverage for the origin actually serving traffic and recovery on smoke failure.

### H2-02 — Medium — Alias writes can overwrite a newer release or rollback

**Evidence.** Both paths in `04b8ffe` read only `FunctionVersion`, then call `UpdateAlias` unconditionally. Deploy’s stack status and `$LATEST` checks each sample one point in time. The later qualified invoke confirms a candidate’s response, and neither alias write binds the request to the alias state observed at the start. `PublishVersion` also lacks the service’s code and revision preconditions. See `scripts/backend-deploy.mjs:85–103,162–172,184–233,268–293`. [AWS UpdateAlias](https://docs.aws.amazon.com/lambda/latest/api/API_UpdateAlias.html) · [AWS PublishVersion](https://docs.aws.amazon.com/lambda/latest/api/API_PublishVersion.html)

**Impact and preconditions.** A separate authorized writer can complete a forward deployment or incident rollback after the first alias read. The later alias write can supersede that decision and the summary can report an outdated previous version. This can restore a version containing a previously fixed defect. The planned `prod-write` queue reduces overlap among participating GitHub jobs. An operator CLI or infrastructure release outside that queue can still overlap.

**Resolution.** Apply the observed alias `RevisionId` to both writes and fail on a mismatch so the caller reassesses current state. Bind publication to the expected code digest and the verified `$LATEST` revision. Keep the shared production queue and explicit coordination with operator releases. Add tests for an alias revision conflict in each path. The existing concurrency test covers a different ZIP on `$LATEST` immediately after publish (`scripts/backend-deploy.test.mjs:275–289`).

### H2-03 — Medium — Rollback eligibility includes versions that failed smoke

**Evidence.** Deployment publishes before smoke and retains the version when smoke fails. Rollback accepts any listed numeric version. The CLI summary’s recommendation to use the previous version is advisory, and H3 plans a manual `rollback-to` input. See `scripts/backend-deploy.mjs:184–219,265–294,322–336` (`04b8ffe`) and the publication plan at `:2320–2335`.

**Impact and preconditions.** An approved rollback can select a version that was published and rejected, or an earlier version whose code or configuration is no longer eligible. Once CloudFront serves `live`, a mistaken version choice can reintroduce broken behavior or an old security configuration across the contact route. Production approval limits who can make this change.

**Resolution.** Base routine rollback on an authoritative record of previously promoted, eligible versions. Record version, commit and verification together. Define eligibility for the initial alias version and for versions invalidated by a security or configuration change. Require explicit incident approval for an exceptional recovery target. Add coverage that a published but rejected version cannot be selected by routine rollback. Existing tests cover a backwards move, malformed input and an unknown version (`scripts/backend-deploy.test.mjs:332–354`).

### H2-04 — Medium — The smoke gate accepts any application 400

**Evidence.** `assertSmoke` accepts a numeric `statusCode` of 400. The Invoke call checks `FunctionError` and reads the payload, and does not assert the application’s validation body. The real validation pipe returns `ok: false` and field errors. The H2 backend test runs the current handler and asserts status 400 and zero S3/SES calls. Those side-effect assertions are local test assertions. See `scripts/backend-deploy.mjs:41–81,237–261` (`04b8ffe`), `backend/apps/contact/src/contact-validation.pipe.ts:10–21`, and `backend/apps/contact/src/contact.lambda.spec.ts:143–149`. [AWS Lambda Invoke](https://docs.aws.amazon.com/lambda/latest/api/API_Invoke.html)

**Impact and preconditions.** A contact bundle that rejects all valid requests with a generic 400 can satisfy the smoke gate even when the contact validation path is broken. This matters because the check is the automatic application gate in the proposed deployment. A direct Invoke cannot exercise CloudFront’s IAM permission, routing or WAF. H4’s separate edge probe and real form check cover that boundary. The H3 form check exercises `$LATEST` while the origin is still in the `function` stage. See the publication plan at `:2328–2338,2359–2366`.

**Resolution.** Assert the contact validation response shape and expected field failures as well as the status. Keep the direct probe side-effect-free, add a regression test for a generic 400 response and retain the H4 end-to-end checks. Return fixed diagnostics on malformed smoke output so response fragments stay out of CI logs.

### H2-05 — Medium — Backend freshness omits the new deploy control

**Evidence.** `04b8ffe` adds the deployment script, while `CONTROL_PATHS.backend` only names the future workflow and freshness helper. Both the backend and infra deployment freshness checks consume that list. Its baseline comment says Part H adds the backend deploy script. The H3 trigger description lists backend and shared paths, and existing workflow assertions only inspect workflows that exist. See `scripts/cd-freshness.mjs:36–73,79–109`, `scripts/cd-freshness.test.mjs:185–220`, `scripts/deploy-workflow.test.mjs:399–446`, and the publication plan at `:2320–2326`.

**Impact and preconditions.** If H3 ships with these path lists, a commit fixing only the privileged deploy helper can leave a queued or re-run workflow at its older release logic. A helper-only fix may also fail to trigger a replacement backend run. The linked infra workflow inherits the same visibility gap once Part I is wired. The exact H3 behavior is pending workflow implementation.

**Resolution.** Before H3, add the script to `CONTROL_PATHS.backend` and to the matching workflow push paths. Add a fixture proving a helper-only commit supersedes both backend and infra work and verify the H3 workflow is included in the trigger and write-queue tests.

### H2-06 — Low — A matching configuration projection can hide version drift

**Evidence.** The comparison’s eleven fields cover the version-specific settings the current contact construct explicitly sets. The projection omits other version-specific controls available through AWS, including `KMSKeyArn` and `VpcConfig`. The current CDK construct has no custom KMS key or VPC configuration. See `scripts/backend-deploy.mjs:24–39,123–143,195–215` (`04b8ffe`) and `infra/lib/constructs/contact-service.ts:128–146`. [AWS GetFunctionConfiguration](https://docs.aws.amazon.com/lambda/latest/api/API_GetFunctionConfiguration.html)

**Impact and preconditions.** If an infrastructure release later adds or changes one of these controls, a previously published version with the same ZIP and matching projected fields can be reused even though the relevant setting differs. H4’s planned preflight uses the same field list, so sharing that list also shares its omissions. Confidence in the code gap is high. Impact requires configuration outside today’s checked-in Lambda definition.

**Resolution.** Evaluate AWS’s `ConfigSha256` against `$LATEST` and a verified version in the validation account. If it has the required equality semantics and is available with the production runner’s AWS CLI, use it with the ZIP digest. Otherwise enumerate and normalize supported version-specific fields and adjust the H4 comparison whenever the infrastructure adds one. Keep comparisons in memory and report field names only.

### H2-07 — Low — The printed rollback command loses the selected stack

**Evidence.** The deploy and rollback interfaces each accept an optional stack and default to `PortfolioStack`. The successful deploy summary prints a rollback command with just the previous version. The test suite exercises argument parsing for another stack but expects the summary to omit the stack. See `scripts/backend-deploy.mjs:150–153,265–268,297–303,319–336` and `scripts/backend-deploy.test.mjs:357–367,416–418` (`04b8ffe`).

**Impact and preconditions.** An operator who deploys to a nondefault stack and copies the printed command can target the default stack. If the caller has rights to both stacks and the same version number exists on both, the default alias can move while the intended stack stays on the candidate. The scoped backend role reduces this risk. It remains relevant to the supported operator CLI.

**Resolution.** Include the chosen stack in the printed recovery command or emit structured deployment and rollback target details. Add a summary test for an alternate stack.

## Test coverage and verification

| Boundary | Evidence in committed tests | Gap relevant to findings |
| --- | --- | --- |
| Deploy and retry | Numeric candidate, independent version lookup, reused version, wrong digest or environment, publish hint and normal alias move | Conditional alias/write conflict, unsafe rollout stage, omitted version settings |
| Smoke | Direct invocation ordering, failed status and Lambda `FunctionError`, current handler’s 400 with zero S3 and SES calls | Generic 400, route actually served after a failed upload, validation response identity |
| Rollback and CLI | Valid or missing version, syntax errors, summary text and normal-path redaction of mock configuration | Rejected but published target, concurrent changes, recovery stack in the summary |
| Workflow and IAM | Repository tests cover role configuration and existing workflows | `cd-backend.yml` is absent. The backend workflow checks become active when its file exists. |

The focused Node suite passed all 17 deployment-script tests. The full tooling suite passed 277 tests with zero failures. The deployment script tests substitute a local AWS model. The review used committed source and local tests to assess cloud and workflow behavior. See `scripts/backend-deploy.test.mjs:53–112,119–450`, `backend/apps/contact/src/contact.lambda.spec.ts:143–149`, `infra/bootstrap/policy.test.mjs:1312,1595–1612`, and `scripts/deploy-workflow.test.mjs:419–427`.

The targeted contact Lambda integration spec could not start locally. The pnpm launcher could not fetch its pinned release for signature verification. Invoking the installed Vitest directly reached the backend config, where SWC rejected the Windows native cache under the sandbox account, including a fresh temporary cache. The handler result is therefore based on checked-in source and assertions for this review.

## Blast radius

Counts below are static source call sites, excluding tests, plus the production resources those paths control. A low call-site count still covers every request to the affected route after cutover.

| Boundary | Direct source callers or paths | Reach and priority |
| --- | ---: | --- |
| `deployFunction` and `rollback` | 1 each, both through `main` | One contact function and its alias. H2-01 is the first production gate. |
| `contactFunction` and `publishedVersions` | 2 and 3 | Target lookup for both operations. Two version-list reads on deploy and one on rollback. |
| `configuration` and `smokeTest` | 2 and 1 | One `$LATEST` read and one read site iterating candidates, then a single direct invocation. Response and configuration checks affect every promotion. |
| `update-alias` | 2 mutation sites | Both promotion and rollback can change the one `live` alias. The alias serves the one public contact endpoint once H4 is active. |
| Backend control paths | 2 component consumers, backend and infra | A missed path affects H3 and the planned Part I freshness checks. |

```mermaid
flowchart LR
    Public[Public contact endpoint] --> CF[CloudFront]
    CF -->|function stage| Latest[Lambda $LATEST]
    CF -->|alias stages| Alias[Lambda live alias]
    Deploy[H2 deploy CLI] --> Latest
    Latest --> Published[Published version]
    Deploy -->|verify and invoke| Published
    Deploy -->|promote| Alias
    Rollback[H2 rollback CLI] --> Alias
    Alias --> Published
```

## Historical context

- `a5b3200` introduced the fixed initial version and alias. `2caf1f5` staged the alias URL and its grants ahead of the origin switch. `76d545d` explicitly recorded the pre-cutover `$LATEST` exposure. `5807c94` extended the H4 check from code to configuration. `280e28e` reports the stage `function` deployment. The repository record is the basis for the rollout assessment.
- `ead8082` introduced the scoped GitHub deployment roles. `d9456ea` made deployment controls part of the freshness contract. `90f8e02` and `a90f1ed` made supersession handling fail closed and follow main’s first-parent history. H2-05 identifies the new control file missing from the baseline contract.
- `4273b17` added the signed origin and the contact abuse controls. `1d71e9b` repaired the Lambda proxy bridge. The changed handler spec exercises the validation boundary without changing the handler or its permissions.
- The three removed lines are unchecked H2 step markers from `33d9f779` at baseline plan lines `2266,2293–2294`. `2770449` checks those markers off. Runtime validation, IAM statements and deploy authorization checks match the baseline.

## Release gates

1. Before the first H3 production run, resolve H2-01 and demonstrate that rejecting a candidate preserves or recovers the contact endpoint actually serving traffic.
2. Before enabling routine backend CD, apply the conditional alias writes, enforce rollback eligibility, tighten the smoke response check, and include the helper in backend and infra freshness. Verify that the H3 workflow keeps build and artifact checks outside the AWS trust boundary and serializes production mutation with the other writers.
3. Before H4, confirm the origin route, alias grants and version match using the documented operator checks. Verify the release and rollback against the served route. Track H2-06 alongside infrastructure configuration changes and H2-07 for the operator CLI.

## Method and limits

Focused differential review across 171 tracked source, test, workflow and Terraform files matching `*.ts`, `*.tsx`, `*.mjs`, `*.cjs`, `*.yml` and `*.tf`. All four changed files were inspected. The high-risk paths were traced through the baseline stack, toolkit policy, workflow contracts, handler, validation and storage boundaries. The comparison used committed Git objects, blame and history, caller counts and local tests. The initial untracked root entry `json` was outside the branch comparison.

Confidence is high for the code and rollout ordering visible in this snapshot. Production settings, IAM behavior with a real token, AWS CLI retry and no-change behavior, and the H3/H4 outcomes require the planned validation and operator checks. Finding severity reflects the existing privilege requirements, active origin stage and the consequences if the proposed workflow is enabled.
