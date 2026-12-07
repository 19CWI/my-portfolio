# CSP, access logging, and analytics follow-up security review

Commit IDs updated after the 2026-12 history purge; the findings are unchanged.

December 4, 2026 · `main` at `77d8e22a15863c552f7ab5644b2a59722ddeb234` → `worktree-csp-logging` at `5268d1609b50680d1011dcd0aa2cfb8f256945d7`

## Executive summary

**Overall risk is Medium. Recommendation is conditional approval.** The new IAM policy scopes delivery management to a specific ID once the toolkit is narrowed. The CSP check now requires the correct Cloudflare endpoint. The canonical Contact page omits the beacon and normal navigation to it starts a fresh document. The browser guard still relies on mutable DOM state, so the original contact-data concern remains open under the vendor-compromise threat model.

| Severity | Open findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 1 |
| Low | 2 |

The cumulative diff against `main` is 44 files, 3,549 additions and 103 deletions. This follow-up reviewed all 19 files changed since `6d77fd7` and reused the prior review for the unchanged parts of the diff. The follow-up range contains seven commits, 692 additions and 99 deletions, including the original report. [Original security review](PORTFOLIO_CSP_LOGGING_DIFFERENTIAL_REVIEW_2026-12-04.md)

## Disposition of the original findings

| Prior finding | Status | Evidence |
| --- | --- | --- |
| M-01 · Account/region-wide delivery management | Fixed after toolkit narrowing. First-release exposure remains under L-F2. | `dc0911e` scopes read, delete, and tag actions to `LogDeliveryId` and scopes update to that ID plus the named source and destination. The only unconditional `delivery:*` statement is for create, which also requires the named source and destination. Negative tests exercise an unrelated delivery against the rendered policy with a physical ID. [Policy](../../infra/bootstrap/portfolio-site-edge-policy.json#L56-L103) · [Tests](../../infra/bootstrap/policy.test.mjs#L1180-L1211) · [AWS Logs authorization](https://docs.aws.amazon.com/service-authorization/latest/reference/list_logs.html) |
| M-02 · Beacon has access to the contact document | Partially mitigated and remains open. | `0e10eb6` strips the canonical tag at prerender, makes both Contact navigation links reload the document, and adds a client-side guard. The guard uses the live script element as evidence of the code that ran. See M-02 below. [Prerender](../../frontend/src/entry-server.tsx#L62-L80) · [Navigation](../../frontend/src/components/navigation/Navigation.tsx#L51-L58) |
| L-01 · Raw log rows shared before screening | Sharing procedure corrected. New runbook defect under L-F1. | `5268d16` directs the operator to keep raw rows on their machine and share screening counts, redacted key prefixes, and bucket-policy evidence. The screening helper is specified for rollout and remains to be implemented and tested. [B8 screening procedure](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L767-L795) |
| L-02 · Unrelated outbound origin accepted by gate | Fixed for the configured beacon. | `3562d8b` recognizes the beacon's origin and path and requires `https://cloudflareinsights.com`. Tests reject an unrelated origin through both the checker and the live-header CLI. [Checker](../../scripts/csp-coverage.mjs#L66-L110) · [Tests](../../scripts/csp-coverage.test.mjs#L112-L140) |

## Open findings

### M-02 · Contact isolation relies on the continued presence of the beacon's script tag

**Medium · High source confidence · The confidentiality impact depends on compromise of the vendor script or its delivery chain.** `ContactPage` renders the form whenever `documentHasAnalyticsBeacon` finds no matching element. A script element is mutable and its presence says nothing about whether its JavaScript has already executed. The analytics-bearing SPA shell still includes the Contact route. If the originally loaded tag is absent at render time, the guard can render contact fields in a document where third-party code has already run. The canonical prerender and full-document navigation reduce routine exposure. Both documents still share the same web origin, so the path split itself provides no browser-enforced boundary between related documents. [Live DOM check](../../frontend/src/lib/analyticsIsolation.ts#L30-L33) · [Contact render decision](../../frontend/src/pages/ContactPage.tsx#L10-L32) · [Client routes](../../frontend/src/router.tsx#L15-L25) · [CloudFront shell fallback](../../infra/lib/constructs/static-site.ts#L73-L90) · [HTML Standard on origins](https://html.spec.whatwg.org/multipage/browsers.html#origins)

The new tests verify that the canonical HTML omits the tag, both nav layouts perform a document load, and the route blocks the form when the test explicitly inserts a matching script tag. They do not establish a trust boundary against code that already ran in the page. If vendor compromise is in scope, keep the vendor code outside the site's privileged JavaScript context through genuine origin or sandbox isolation, or disable browser analytics. A separate entry point that excludes the Contact component from tracked documents can also remove the current route-level failure. Record any residual same-origin risk that the owner explicitly accepts. [Route tests](../../frontend/src/components/navigation/contactIsolation.test.tsx#L31-L76) · [Prerender tests](../../frontend/src/prerender.test.tsx#L229-L259)

### L-F1 · B8's distribution lookup passes an extra argument before local log screening

**Low · High confidence.** The `dist=…` line contains the literal characters `\n` where a shell line continuation should be. Git Bash interprets that as a standalone `n` argument. The lookup can fail while the following commands still download and screen production objects. The distribution ID is needed to redact and validate reported key prefixes. This is an operational defect in the revised privacy check. The preceding rollout instructions contain a properly continued distribution lookup. [B8 lookup and scan](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L779-L795) · [Earlier lookup](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L195-L196)

Replace the literal escape with a real continuation. Require successful lookups and nonempty account and distribution IDs before downloading or screening. Keep the raw rows local and have the screening helper validate redaction before it prints its summary. The argument parsing was confirmed in Git Bash with a harmless argument printer. AWS and the planned helper were outside that check.

### L-F2 · First-release get, delete, and tag access stays broad through unrelated verification

**Low · High source confidence · Requires use of the CloudFormation execution boundary during the approved bootstrap window.** B2 sets `LogDeliveryId=*`, which expands the ID-based statement to all deliveries in the account and region. B9 narrows the role only after B8. B8 includes potentially hours of log-delivery observation and a cost check a day later, and the prescribed order gives no closeout for a stalled rollout. These checks do not require the execution role's wide permissions. The original cross-stack deletion permission therefore remains available for longer than needed during the first rollout. [ID-based policy](../../infra/bootstrap/portfolio-site-edge-policy.json#L88-L103) · [B2 parameter override](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L670) · [B8 and B9 ordering](../superpowers/plans/2026-12-02-csp-and-access-logs.md#L777-L821)

Once the application stack completes and the operator verifies the newly created policy and delivery IDs, narrow both IDs and set `AllowWildcardIds=false` before the extended smoke and cost checks. Document how to restore the preceding toolkit policy after a failed first rollout while preserving any permissions needed for an active CloudFormation rollback. The tests establish the steady-state scope through a physical ID. The release timing is controlled by the runbook.

## Verification

| Check | Observed result |
| --- | --- |
| `pnpm check` | Passed, including lint, formatting, 124 fresh tool tests, and fixture CSP coverage. Turbo reused cached results for its 10 tasks. |
| Focused frontend suites | Fresh run passed all 38 tests across navigation isolation, analytics helpers, and prerendering. |
| Production-like build with a synthetic analytics token | Fresh build emitted five HTML documents. The shell, About, Experience, and Projects contained the beacon. Contact omitted it. A fresh CDK fixture synth and CSP check passed for that build. |
| Git whitespace | `git diff --check main` passed. |

The prior formatting and infra hook issues are addressed by `8487aed` and `20fc351`. The full gate reused the existing backend build cache. Live CloudFront routing, vended-log handler permissions, the real bucket policy and field set, and browser behavior with the actual vendor script remain rollout checks.

## Blast radius and methodology

The new analytics isolation code runs at one prerender call site and one Contact-route guard. Two nav link renderers and the prerender helper consume the shared route allowlist. The change affects five generated documents, with one route handling form contents. The toolkit policy still attaches to one CloudFormation execution role per toolkit and manages one delivery per application stack. First-release wildcard scope reaches the account/region delivery set until the operator supplies the physical ID. The CSP gate runs at two automated entry points and through the operator's live-header check.

The follow-up compared the worktree to local `main` and to the exact prior reviewed commit. It traced changed callers, checked the commits introducing each remediation, compared IAM grants with AWS resource authorization, and checked build output and the existing tests. No line-coverage percentage was measured. Confidence is high for the code and runbook findings and conditional for service behavior. Release approval remains conditional on resolving M-02 and correcting the B8 command and wildcard closeout before production rollout.
