# CSP, access logging, and analytics differential security review

Commit IDs updated after the 2026-12 history purge; the findings are unchanged.

December 4, 2026 · `main` at `77d8e22a15863c552f7ab5644b2a59722ddeb234` → `worktree-csp-logging` at `6d77fd7397655186a2120048e600c29e84560796`

## Executive summary

**Overall risk is Medium. Recommendation is conditional approval.** Restore a stack-specific authorization boundary for log-delivery management and resolve whether production analytics can share a document with the contact form before rollout. The change preserves the existing deployment-role separation and contact-origin controls. It adds a Report-Only CSP to all four CloudFront behaviors and sends a selected set of access-log fields to a private, expiring bucket.

| Severity | Count |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 2 |
| Low | 2 |

Reviewed all 34 changed files across 17 commits, including one merge. The comparison covers 2,930 additions and 77 deletions. The new IAM policy attaches to one execution role per toolkit instance. Its delivery wildcard reaches beyond the single delivery created per stack. The contact form is the primary confidentiality concern introduced by the browser analytics integration.

## Findings

### M-01 · The execution role can delete log deliveries owned by other stacks

**Medium · High source confidence · Requires access through the CloudFormation execution boundary and another delivery in the same account and region.** `SiteAccessLogDelivery` grants `logs:DeleteDelivery` on `delivery:*` without a condition. AWS authorizes deletion against the delivery ARN, so the named source and destination ARNs in the same statement provide no restriction on that operation. `GetDelivery`, `TagResource`, and `UntagResource` also match unrelated delivery ARNs. The role can interrupt log collection for another workload even though this stack creates only one delivery. This policy attaches to the CloudFormation execution role, and the existing prepare/execute separation limits who can reach it. [Grant and ARN scope](../../infra/bootstrap/portfolio-site-edge-policy.json#L30-L62) · [Role attachment](../../infra/bootstrap/toolkit.mjs#L308-L319) · [AWS CloudWatch Logs authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_logs.html)

Commit `e651357` introduced the permission. `main` had no v2 delivery management grants and already required explicit opt-in for wildcard CloudFront and ACM IDs (`5b71a51`). The new policy test explicitly accepts the delivery wildcard and asserts the absence of conditions. It checks policy shape and therefore cannot establish resource isolation. Scope delivery reads and mutations to the deployment's physical delivery ARN after bootstrap, or use a stack-specific ownership tag with separate, tightly scoped tagging permissions. If using tags, protect the ownership tag from changes on unrelated resources and verify it is present when create, update, delete, and rollback handlers need it. Add negative IAM tests for an unrelated delivery and test the resulting policy in the validation account. [Policy assertions](../../infra/bootstrap/policy.test.mjs#L967-L1016) · [Existing ID narrowing](../../infra/bootstrap/toolkit.mjs#L131-L138)

### M-02 · The third-party beacon shares the contact form's browser trust boundary

**Medium · High confidence in the browser trust boundary · Disclosure depends on compromise of the vendor script or its delivery chain.** The production build embeds a live, unpinned Cloudflare script in the shell. Prerendering copies that shell into `/contact`, and client-side navigation can also reach the contact form while the original document remains loaded. The script executes with access to the contact document, including email and message fields before submission. The CSP allows the script origin and the beacon's outbound origin, so switching from Report-Only to enforcement preserves this trust relationship. [Beacon injection](../../frontend/vite.config.ts#L84-L125) · [Prerender shell](../../frontend/scripts/prerender.mjs#L22-L49) · [Contact fields](../../frontend/src/components/contact/ContactForm.tsx#L131-L160) · [CSP origins](../../infra/cdk.json#L20-L25)

Commit `16b21d9` adds the script. The rollout plan explicitly accepts the lack of integrity pinning because Cloudflare's manually embedded beacon is unversioned. The decision also merits explicit review of contact-data exposure. Keep the beacon out of any document that can host the contact form through initial load or SPA navigation, or disable production analytics until such isolation exists. If the owner accepts the residual risk, record that acceptance with the contact-data scope. The current tests assert tag shape and rendering, including no integrity attribute, and do not test isolation across navigation. [Recorded SRI decision](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L35-L49) · [Plugin tests](../../frontend/src/test/cloudflareAnalytics.test.ts#L19-L54) · [Cloudflare manual embed and SRI guidance](https://developers.cloudflare.com/web-analytics/faq/#how-can-i-enforce-subresource-integrity-sri-with-the-js-beacon)

### L-01 · Rollout verification shares raw access logs before screening them

**Low · High source confidence · Requires production rows containing identifiers or other sensitive path contents.** The new delivery includes `cs-uri-stem`, a viewer-controlled path that can contain identifiers even when the query string is omitted. B8 prints the first 40 rows from the newest production log object and asks for the pasted sample before checking values for email and IP patterns. Ordinary traffic can appear in that sample alongside the operator's requests. The pasted copy would sit outside the bucket's access controls and expiration rule. [Fields and retention](../../infra/lib/constructs/access-logs.ts#L22-L44) · [B8 operator procedure](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L752-L765) · [AWS request-path field definition](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/standard-logs-reference.html#standard-logs-reference-fields)

Commit `2c815f4` introduced the sample-sharing instructions, and `21244a2` added the field allowlist. Check the schema and inspect values locally. Share field names, assertion results, counts, and redacted rows from synthetic requests where a sample is needed. Keep the raw path only if the review team needs that level of incident detail. This preserves the data-minimization intent of `4273b17`, which removed IP and user agent from stored contact submissions.

### L-02 · The CSP gate accepts an unrelated outbound origin for analytics

**Low · High source confidence · Requires config drift or a policy change.** `coverageProblems` checks whether `connect-src` contains any `https://` entry when it finds an external script. A policy with an unrelated HTTPS origin can therefore clear both the build gate and the live-header check while missing `https://cloudflareinsights.com`. The checked-in configuration has the correct endpoint. The defect matters when validating a future change or deciding whether the site is ready to enforce the policy. [Coverage check](../../scripts/csp-coverage.mjs#L60-L108) · [Current configuration](../../infra/cdk.json#L20-L25) · [Release check](../../.github/workflows/deploy.yml#L64-L70) · [Cloudflare CSP requirements](https://developers.cloudflare.com/web-analytics/faq/#what-do-i-need-to-add-to-my-content-security-policy-csp)

Commit `b980eed` introduced the checker. Its tests cover a missing outbound origin and a correct origin, leaving the mismatched-origin case uncovered. Check the required endpoint for the recognized Cloudflare beacon and add a regression test for an unrelated origin. Retain the operator browser and network check because external script behavior and browser policy matching extend beyond the generated HTML. [Coverage tests](../../scripts/csp-coverage.test.mjs#L72-L118) · [B8 browser gate](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L747-L751)

## What changed

The plan started December 2. On December 4, the branch incorporated `main`, implemented CSP and analytics, added logging and its IAM grants, and documented the rollout. Each row accounts for every changed file in that area. Risk ratings in this table prioritize review depth.

| Area and files | Added | Removed | Review risk |
| --- | ---: | ---: | --- |
| Release entry points (3) · `.env.example`, `.github/workflows/deploy.yml`, `package.json` | 7 | 1 | Medium |
| Frontend behavior (6) · `index.html`, `vite.config.ts`, `PersonJsonLd.tsx`, `Carousel.tsx`, `ImageContainer.tsx`, `AboutPage.tsx` | 68 | 16 | High for external script, low for presentation |
| CDK configuration and resources (7) · `cdk.json`, `config.ts`, `csp.ts`, `portfolio-stack.ts`, `constructs/access-logs.ts`, `constructs/security-headers.ts`, `constructs/static-site.ts` | 453 | 6 | High |
| Toolkit authorization (3) · `toolkit.mjs`, `portfolio-execution-policy.json`, `portfolio-site-edge-policy.json` | 98 | 0 | High |
| CSP coverage tool (1) · `scripts/csp-coverage.mjs` | 179 | 0 | Medium |
| Tests and fixtures (10) · frontend `ImageContainer.test.tsx`, `prerender.test.tsx`, `cloudflareAnalytics.test.ts`, infra `policy.test.mjs`, `csp.test.ts`, `portfolio-app.test.ts`, `portfolio-stack.test.ts`, `support.ts`, scripts `csp-coverage.test.mjs`, `deploy-workflow.test.mjs` | 1,138 | 10 | Low |
| Documentation (4) · `README.md`, `ROADMAP.md`, `infra/bootstrap/README.md`, `docs/superpowers/plans/2026-12-02-csp-and-access-logs.md` | 987 | 44 | Medium for production runbook |

## Blast radius and baseline history

| Changed path | Direct production callers or bindings | Downstream scope |
| --- | --- | --- |
| `loadConfig` → `PortfolioStack` → `StaticSite` | One caller at each step | One distribution per production or validation stack. Both use the new CSP and logging configuration. |
| CSP extraction and `SecurityHeaders` | One call site each for `inlineScriptHashes`, `externalScriptOrigins`, `contentSecurityPolicy`, and `new SecurityHeaders` | One policy attached to four behaviors. The default behavior, `/static/*`, and `/assets/*` share a binding. `/api/*` supplies the second binding. |
| `SiteAccessLogs` | One constructor call | One retained bucket, source, destination, and delivery per stack. Access logging covers the distribution. |
| `SiteEdgeProvisioningPolicy` | One role attachment per toolkit | Named source, destination, and distribution grants. The wildcard reaches all delivery IDs in that account and region for the delivery-only actions in M-01. The number of other deliveries is unknown. |
| `cloudflareAnalytics` | One plugin registration | Five built HTML documents with a token, comprising the shell and four prerendered pages. The shell also serves SPA fallback routes. |
| `csp-coverage.mjs` | Two automated entry points | Local `check` and strict release assembly packaging. The live-header CLI is also used by the operator runbook. |
| `ImageContainer` and `Carousel` | Two UI call sites each | About portrait and carousels on the Experience and Projects pages. |

The baseline `StaticSite` attached the managed security headers at lines 191 and 236, both blamed to `acac00a`. Commit `10a2303` replaces those attachments with the custom policy. Referrer policy, HSTS max-age, and MIME-sniffing protection carry forward. Frame protection moves from `SAMEORIGIN` to `DENY`, and the legacy `X-XSS-Protection` header moves from blocking mode to `0`. The new CSP starts in Report-Only. The HTTPS controls, private S3 origin, Lambda OAC, API cache policy, request guard, and WAF rules stay on their existing paths. The API OAC and guard follow the historical security remediation in `4273b17` and legacy-origin removal in `99acc52`. [New headers](../../infra/lib/constructs/security-headers.ts#L30-L67) · [Behavior bindings](../../infra/lib/constructs/static-site.ts#L213-L269)

The logging construct adds a new data destination. The rendered bucket uses public-access blocking, SSE-S3, TLS enforcement, bucket-owner-enforced ownership, and 30-day expiration without versioning. The stack-owned policy restricts writes by the vended service to the configured account, source, and `AWSLogs/<account>/` prefix. The configured list omits request bodies, raw IP fields, cookies, user agents, referrers, and query strings. Production destination prefix, service-managed bucket-policy additions, and live delivery of the configured field set remain release checks. [Log construct and policy](../../infra/lib/constructs/access-logs.ts#L62-L148) · [CloudFront S3 delivery guide](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/standard-logging.html#standard-logging-s3)

Git history also confirmed that `4273b17` removed direct deployment from GitHub Actions. The new production token is passed as a build-job environment variable, validated as a public site token, and embedded in the HTML. The workflow still builds and fingerprints an assembly, and the reviewed runbook requires `FreezeAssets=true` and verification before executing the recorded change-set ARN. [Build workflow](../../.github/workflows/deploy.yml#L25-L76) · [Freeze and execution gate](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L720-L723)

## Tests and verification

| Check | Observed result |
| --- | --- |
| Branch diff whitespace and lint | `git diff --check main` was clean. Lint passed before the full check reached formatting. |
| Full `pnpm check` | Stopped at Prettier on `docs/superpowers/plans/2026-12-02-csp-and-access-logs.md`. |
| Tools and IAM policy tests | 117 passed. Includes deterministic IAM document assertions, CSP cases, and release workflow ordering. |
| Frontend tests and build | 116 tests passed and the local production-mode build and prerender completed. Build used no analytics token. |
| Infra tests | First standalone run hit the 10-second setup hook timeout in two suites. A rerun with a 30-second timeout and two workers passed all 107 tests. |
| Turbo tasks | The normal run passed with cached task results. A forced run was blocked by the Windows SWC native binding during the unchanged backend build. |
| Post-synth CSP | Passed against the real local frontend build and fixture assembly. |

The changed tests exercise both CSP modes, the four behavior associations, selected/excluded log fields, bucket protections, policy wiring, analytics tag generation, and release ordering. Three material test gaps are IAM isolation from unrelated deliveries, isolation of analytics from the contact document, and exact beacon endpoint matching. The operator-only privacy screening procedure adds a fourth verification gap. AWS authorization, log delivery and policy drift, actual response headers, and the live Cloudflare network path need validation during rollout. Local test counts measure executed cases. No line-coverage measurement was collected.

## Release recommendation

1. Resolve M-01 and M-02 before production rollout, and correct the formatting gate so CI can run end to end.
2. Change B8 to inspect raw logs locally and report sanitized results. Treat the first hour as an initial observation window. AWS says delivery generally becomes reliable about four hours after enablement. Compare any service-added policy with the original source-account and prefix restrictions before incorporating it into the stack. [AWS access-log delivery timing](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/standard-logs-reference.html#standard-logs-reference-timing)
3. Require the exact analytics endpoint in the CSP check before relying on it for enforcement. Verify the Report-Only header, browser behavior, log schema, and policy at rollout. When changing inline script hashes after enforcement, plan for existing cached HTML and edge propagation. The header policy and HTML deploy through separate resources, so one stack update alone does not establish an atomic cutover. [Header policy](../../infra/lib/constructs/security-headers.ts#L30-L67) · [Shell deployment](../../infra/lib/constructs/static-site.ts#L286-L297)

## Method and scope

Focused differential review of a medium-sized repository with 188 tracked files. The review used the local `main` ref, which was also the branch merge base, and the initial worktree status was clean. It traced build and synth entry points, compared changed files and their immediate dependencies, used Git history and blame for replaced controls, counted production bindings, inspected the synthesized policy and log-delivery resources, and checked AWS and Cloudflare contracts against their published documentation. Confidence is high for repository-level conclusions and conditional for service behavior until the validation or production rollout supplies evidence. The only review deliverable is this Markdown report.
