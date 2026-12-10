# Contact live alias differential security review

## Executive summary

Review date **2026-12-09**. The `publication-cicd` worktree was on `feat/contact-live-alias`. Its merge base with the local `origin/main` was `49345d7141843e810265b7b9a9d9a9238510982b` and its tip was `2f5f65551c684a1ba223cd8fba0d4f3e6c8e4849`.

| Severity | Count |
| --- | ---: |
| Critical | 0 |
| High | 1 |
| Medium | 1 |
| Low | 0 |

**Overall risk** High for production rollout. **Recommendation** Conditional. Stage the alias URL and its permissions before moving the production origin, and establish a verified promotion path for contact hotfixes before relying on `live`.

Reviewed all seven changed files. One production distribution and one contact route are affected. Both invoke grants depend on the distribution update. Existing tests cover the steady-state authorization configuration, with two release behaviors left unverified: continuity during cutover and promotion of the intended backend revision. The local review found one migration regression and one release-response gap.

## What changed

`49345d7` (baseline) → `a5b3200` (alias, URL, permissions and tests) → `2f5f655` (rollout record). Both branch commits are dated December 9 in Toronto. The diff adds 177 lines and removes 16.

| File | Added | Removed | Review risk and production reach |
| --- | ---: | ---: | --- |
| `infra/lib/portfolio-stack.ts` | 18 | 2 | High. One distribution origin, two invoke grants and one stack output. |
| `infra/lib/constructs/contact-service.ts` | 12 | 1 | High. One published version and one alias feeding the contact origin. |
| `infra/bootstrap/portfolio-execution-policy.json` | 8 | 2 | High. Six new Lambda actions on one application execution role. |
| `infra/test/portfolio-stack.test.ts` | 34 | 0 | Low. One new synthesized-template test. |
| `infra/bootstrap/policy.test.mjs` | 50 | 2 | Low. A new action and resource assertion and a tighter size-budget assertion. |
| `README.md` | 9 | 4 | Medium. The production release instructions now describe the alias. |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 46 | 5 | Medium. Documents the first production cutover and the gap before backend CD. |

## Findings

### H1-01 · High · CloudFront can switch to the alias URL before Lambda authorizes it

**Introduced in** `a5b3200`. **Blast radius** One production distribution, both Lambda invoke grants and all requests to the one public contact route. **Confidence** High in the dependency order. The duration and edge-level impact require deployment evidence.

The stack changes the contact origin to the new IAM-authenticated `live` URL and retargets both CloudFront `AWS::Lambda::Permission` resources to the alias. Their synthesized `SourceArn` retains a `Ref` to the distribution. Their `FunctionName` changes, which requires CloudFormation to replace both permissions. CloudFormation updates a referenced resource first, so this graph permits the distribution update before the replacement alias permissions are installed. The baseline grants target the unqualified function and do not authorize requests to `live`. [Origin creation](../../infra/lib/portfolio-stack.ts#L48) · [Permission retargeting](../../infra/lib/portfolio-stack.ts#L91) · [CloudFormation dependency order](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-dependson.html) · [Permission replacement](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-permission.html#cfn-lambda-permission-functionname) · [Lambda ARN matching](https://docs.aws.amazon.com/lambda/latest/dg/lambda-api-permissions-ref.html)

When an edge begins using the alias URL before both grants are effective, Lambda can reject ordinary contact submissions with `403` before the handler runs. A successful release and a subsequent successful email can miss the interruption because the runbook waits for `UPDATE_COMPLETE` before smoke testing. The contact Lambda error and throttle alarms observe function metrics, so an origin authorization rejection can also escape those alarms. This is a deployment-triggered availability issue. [Release wait and smoke test](../../README.md#L294) · [Contact alarm dimensions](../../infra/lib/constructs/operational-alarms.ts#L57) · [CloudFront OAC authorization](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-lambda.html#oac-permission-to-access-lambda)

**Static evidence.** Fresh fixture synthesis at both commits preserved the distribution, its OAC, and both permission logical IDs. It changed the distribution's contact origin and the permission targets as shown below. Arrows point from prerequisite to dependent.

```text
ContactFunction1CFEEAD3 → ContactInitialVersion3FD99A5E → ContactLiveCA6364C0
ContactLiveCA6364C0 → ContactLiveFunctionUrl8E249A5B → SiteDistribution390DED28
ContactLiveCA6364C0 + SiteDistribution390DED28 → both replacement invoke permissions
```

**Remediation.** Stage the rollout. First create the alias URL and both alias-scoped grants for the existing distribution while retaining the original URL, permissions and origin routing. Verify the alias policy contains both actions for the exact production distribution. Then switch the origin and verify the public form through propagation. Retire the old URL and grants in a cleanup change after the cutover succeeds, so the prior route stays available for rollback. Adding a dependency from the distribution to the existing replacement permissions would create a cycle while their `SourceArn` references that distribution. [AWS OAC setup order](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-lambda.html#oac-permission-to-access-lambda)

### H1-02 · Medium · A contact hotfix can deploy successfully and leave the old version serving

**Introduced in** `a5b3200`. **Blast radius** One production alias and all contact invocations. **Confidence** High. The plan already records the gap through H3.

CloudFormation creates `live` on a fixed initial version. Later releases can update `$LATEST` code and configuration while the alias still serves that published snapshot. At the reviewed tip, the backend promotion workflow and script are both pending. The plan tells operators to avoid contact changes until H3, but the standard release path has no corresponding gate or emergency promotion procedure. Its unsigned-origin and email checks can both pass against the old version. A time-sensitive security fix could therefore remain inactive while the stack update and smoke test both report success. [Fixed initial version](../../infra/lib/constructs/contact-service.ts#L166) · [Standard release smoke checks](../../README.md#L304) · [H1 gap and pending H2–H3 work](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2131) · [Lambda version snapshots](https://docs.aws.amazon.com/lambda/latest/dg/configuration-versions.html)

**Remediation.** Gate the production origin cutover on H3 or a reviewed operator procedure that verifies the intended code and configuration, smoke-tests the candidate, promotes it and verifies the version selected by `live`. Record the previous version for rollback. Until that path exists, give the H1 freeze an explicit stop condition in the primary operator runbook.

## Baseline, security controls and blast radius

The baseline has one canonical `POST /api/contact` path through CloudFront. The viewer guard checks the path, method and SHA-256 header, WAF rate rules apply at the edge, and the OAC authenticates the origin request. The IAM-only unqualified Lambda URL then invokes the contact handler, which writes the message to a private S3 archive and sends an SES notification under a bounded role. The head uses the same visitor and data flow with the `live` alias interposed. The synthesized URL still uses `AWS_IAM`, the principal is still `cloudfront.amazonaws.com`, each grant retains the exact distribution `SourceArn`, and `lambda:InvokeFunction` retains `InvokedViaFunctionUrl: true`. [Viewer guard and WAF](../../infra/lib/constructs/static-site.ts#L93) · [Contact behavior](../../infra/lib/constructs/static-site.ts#L260) · [Workload grants](../../infra/lib/constructs/contact-service.ts#L148) · [Storage and notification](../../backend/apps/contact/src/contact.service.ts#L38)

| Changed interface | Counted production consumers | Impact |
| --- | --- | --- |
| `ContactService` construction | 1 production call in `PortfolioStack` | Centralizes the contact Lambda, archive and initial alias resources. |
| `ContactService.live` | 2 production references in `PortfolioStack` | One creates the URL and one supplies the target for both invoke grants. |
| Qualified contact origin | 1 distribution behavior for `/api/*`, admitting only `/api/contact` | A move affects the complete production contact route. |
| Execution policy JSON | 1 loader and 1 role attachment in `toolkit.mjs` | The new actions govern Lambda control-plane resources matched by the existing stack-name ARN pattern. |
| `ContactFunctionName` | 1 documented operator use and 0 production code readers in this range | Exposes the CloudFormation-managed physical function name for the qualified URL check. |

All caller counts are in the skill's low breadth band. The affected route has no second origin, so the availability impact of a failed cutover spans the whole contact API. The execution policy gains `PublishVersion`, `ListVersionsByFunction`, `CreateAlias`, `GetAlias`, `UpdateAlias` and `DeleteAlias`. Its account, region and stack-prefix scope and its role attachment are preserved. The policy diff leaves the Lambda workload, the GitHub backend role, and the operator trust policies intact. The action and policy-size tests pin template intent. The F0 handler-permission assumptions and actual execution-role behavior still need validation in AWS. [Policy scope](../../infra/bootstrap/portfolio-execution-policy.json#L125) · [Policy loader](../../infra/bootstrap/toolkit.mjs#L239) · [Role attachment](../../infra/bootstrap/toolkit.mjs#L463) · [F0 handler analysis](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1362)

## Test coverage and verification

| Check | Result | Coverage |
| --- | --- | --- |
| Infrastructure Vitest suite | 109 passed across 8 files | Stack synthesis, alias/version/URL targets, both invoke action names, the output and existing request filtering. |
| Tooling and bootstrap policy suites | 260 passed, including 78 bootstrap policy tests | IAM action set, ARN pattern, inline policy size and release tooling. |
| Fresh baseline and head fixture synthesis | Both succeeded | Confirms the deployment resource delta from identical local app build inputs. |
| Synthesized-template comparison and assertions | Passed | Confirms the two distribution references, the qualified permission targets, URL properties and absence of a distribution dependency on the grants. |
| Live cutover and alias promotion | Unverified | Tests cover the desired final shape. A validation cutover should verify both permissions before routing, contact responses during propagation, and the published version used after promotion. |

The branch's new stack test confirms the grants reference the alias. It does not assert the cutover order or exercise a transition between deployments. The live-origin check in the runbook shows unsigned requests are rejected after deployment, and the email test shows contact functionality at that point. Neither check identifies the code running behind `live`. Line-coverage instrumentation was outside this run. [Stack assertions](../../infra/test/portfolio-stack.test.ts#L391) · [IAM action assertions](../../infra/bootstrap/policy.test.mjs#L339) · [IAM size assertion](../../infra/bootstrap/policy.test.mjs#L1117) · [Smoke checks](../../README.md#L304)

## Historical context

- Baseline blame attributes the IAM URL and OAC wiring to `99acc525`. Pickaxe history traces the OAC call to the earlier remediation `4273b17`. `a5b3200` replaces the original endpoint and preserves IAM authentication, CloudFront signing and the distribution-scoped resource policy in the final template.
- Baseline blame attributes the original `ContactAndDeploymentFunctions` statement and stack-prefix ARN to `4273b17` (`fix(security): remediate differential review findings`). `a5b3200` preserves existing actions and resource scope, renames the statement after the earlier BucketDeployment removal, and adds version and alias actions.
- `2f5f655` records the relevant dependency edges and checks for unexpected distribution replacement. An in-place distribution update still changes when contact traffic starts reaching the new origin. [H1 rollout and dependency record](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2090)

## Release disposition

1. Resolve H1-01 before switching production traffic. Add an assertion for both staged templates or change sets and observe contact continuity on a validation distribution during cutover.
2. Resolve or explicitly gate H1-02 before enabling the new production origin. Verify the expected revision through an alias read-back as part of the release and rollback checks.

## Method and limits

Focused differential review of 161 tracked JavaScript and TypeScript source and test files within 236 tracked paths. All seven modified files were read in context, with one-hop tracing into the CDN behavior, contact handler, stack-role loader, alarms and operator release flow. The review used merge-base inspection, blame and pickaxe history, production caller searches, fresh fixture synthesis, and local tests. The local `origin/main` tracking ref defines the review base.

The package-manager shim failed to fetch the pinned pnpm signature in this environment. Tests and fixture synthesis ran directly with local Node 26.14.0 and installed Vitest and CDK. The full `pnpm check` and strict production synthesis were outside this verification. AWS deployment timing, organization-level controls, live role policies and the physical stack state were unverified. Confidence is high in the reviewed code and template graph and medium in the live rollout behavior.
