# Content-Security-Policy, Access Logs and Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve a Content-Security-Policy tuned for the site (roadmap #14), store privacy-minimal CloudFront access logs in S3 with a lifecycle, and add cookie-free analytics (roadmap #18). The CSP rolls out in Report-Only first and is enforced only after a stop/go gate.

**Architecture:** The CSP is derived from the build at synth time, the same way the routing function already reads its route list from `frontend/dist`. `infra/lib/csp.ts` hashes every inline executable `<script>` in `frontend/dist/**/*.html` (today only the theme bootstrap). It then builds a CSP that allows `'self'`, those hashes and, only when the build contains the analytics tag, the explicit script and connect allowlists from `cdk.json` (two lists, because Cloudflare's beacon script and its beacon endpoint use different origins). A new `SecurityHeaders` construct replaces the managed `SecurityHeadersPolicy` on all four behaviors with a custom response headers policy. That policy keeps the managed headers and adds the CSP, as `Content-Security-Policy-Report-Only` or `Content-Security-Policy` depending on `portfolio.csp.mode`. A new `SiteAccessLogs` construct enables CloudFront standard logging **v2** (CloudWatch vended log delivery, no ACLs). Logs go to a private, unversioned, expiring S3 bucket, with an explicit field list that leaves out IP addresses, cookies, query strings, user agents and referrers. An independent post-synth check (`scripts/csp-coverage.mjs`) re-hashes the built HTML and fails `pnpm check` if any inline script hash, external script origin or inline style is not allowed by the synthesized header. Analytics is Cloudflare Web Analytics (Decision 1): one external `<script type="module">` beacon tag injected into production builds from a repository variable holding the public site token. New execution-role grants live in a new managed toolkit policy, and the new response headers policy ID follows toolkit-hardening's R2 narrowing pattern.

**Tech Stack:** AWS CDK `aws-cdk-lib` 2.278 (`aws-cloudfront` `ResponseHeadersPolicy`, `aws-logs` `CfnDeliverySource`/`CfnDeliveryDestination`/`CfnDelivery`, `aws-s3`), Vite 8 (`transformIndexHtml`, `preview.headers`), React 19, Vitest, `node:test`, and hand-written CloudFormation for the toolkit.

**Spec:** [ROADMAP.md › P3 #14 and #18](../../../ROADMAP.md) plus the decisions in "Open questions" and "Design decisions" below. Background: [L-01](../../security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md) (IP and user agent are no longer stored with contact messages; access logs must not quietly bring them back).

## Open questions (operator decides; recommendation first)

All answered on 2026-12-04; see Decisions below. Q1 and Q7 are resolved by Decisions 1 and 2 (the rows keep the original analysis for the record); the others took the recommendation.

| #   | Question                          | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Alternatives                                                                                                                                                                                                                                                                                                                                                     |
| --- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Analytics provider                | **Resolved: Cloudflare Web Analytics (Decision 1).** Original recommendation: **Umami Cloud, Hobby plan.** $0/month, 100K events/month, 6-month retention, 1 website (umami.is/pricing, checked 2026-12-02). Cookie-free. The tracker is **one** external `<script defer src … data-website-id>` with no inline init, so the CSP needs only its origin. By default it sends to the host it was loaded from (docs.umami.is › Tracker configuration). Supports `data-domains` and `data-do-not-track`. | **Plausible Cloud Starter:** $9/month for 10k pageviews, 30-day trial, EU-hosted, cookie-free. Its current snippet must be read from the dashboard: if it includes an inline init script, that script needs a hash too, and Task 2's attributes change. **Self-hosted Umami:** a server and Postgres to run and patch, which costs more than the site. Rejected. |
| Q2  | Access log retention              | **30 days**, current objects only (the bucket is unversioned, so expiry is final). That's enough to investigate an incident or a 5xx spike. Trends come from analytics, not logs.                                                                                                                                                                                                                                                                                                                    | 90 days (a quarter of history), or 7 days (minimum useful).                                                                                                                                                                                                                                                                                                      |
| Q3  | Log fields: IP addresses          | **No IP fields at all** (`c-ip`, `x-forwarded-for`, `c-port`, `asn` excluded). Also excluded: `cs(Cookie)`, `cs(User-Agent)`, `cs(Referer)`, `cs-uri-query`, `cs(Host)`, `viewer-*-log-data`. This matches L-01's posture (no IP or user agent stored). WAF rate limiting doesn't need logs. Keep `c-country` (coarse, derived at the edge).                                                                                                                                                         | Keep `c-ip` with 14-day retention for abuse investigation. Since IPs are personal data, that needs a privacy-notice line and a shorter Q2.                                                                                                                                                                                                                       |
| Q4  | CSP violation reporting endpoint  | **None.** In Report-Only, browsers still log every violation to the console. The site is small and static, and the gate (Part C) uses operator browser checks on every route. A `report-uri`/`report-to` endpoint would mean a new public, unauthenticated write endpoint (Lambda + WAF + storage of visitor-supplied data), which adds the kind of data L-01 removed.                                                                                                                               | A `/api/csp-report` Lambda behind the existing WAF limits, or a hosted collector (report-uri.com, Sentry). Either is a separate plan.                                                                                                                                                                                                                            |
| Q5  | Report-Only soak before enforcing | **7 days** in Report-Only, plus the Part B browser checks with zero violations.                                                                                                                                                                                                                                                                                                                                                                                                                      | Enforce straight after the browser checks (the site has no third-party content besides analytics).                                                                                                                                                                                                                                                               |
| Q6  | Privacy notice                    | Add one sentence to the site later (footer or Contact page): "Server logs keep no IP addresses and expire after 30 days", plus an analytics line worded no further than the Cloudflare docs go (Decision 4, Q6). Out of scope here; track it with #19-#21 content work.                                                                                                                                                                                                                              | None, since nothing identifying is stored.                                                                                                                                                                                                                                                                                                                       |
| Q7  | Umami Cloud data region           | **Resolved: moot (Decision 2).** Original: EU if the signup offers a choice (umami.is: "servers are located in the US and EU"). The region decides the script origin, so paste the exact snippet in Task 0 Step 6.                                                                                                                                                                                                                                                                                   | US.                                                                                                                                                                                                                                                                                                                                                              |

### Decisions (2026-12-04, owner; recorded by the orchestrator)

1. **Q1: Cloudflare Web Analytics (free), not Umami.** No database or server on our side. It works
   without proxying through Cloudflare ("free, privacy-first analytics for your website without
   changing your DNS or using Cloudflare's proxy", developers.cloudflare.com/web-analytics/about), set up
   as a "site not proxied through Cloudflare" with a manually embedded snippet (automatic injection
   needs the orange-clouded proxy). Facts from the current docs (read 2026-12-04;
   developers.cloudflare.com/web-analytics/ get-started, faq, limits, get-started/web-analytics-spa,
   data-metrics/data-origin-and-collection) that change the plan:
   - **Snippet:** one external module script, no inline code:
     `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "<site token>"}'></script>`.
     The token is public (it ships in every page), so it can live in a repository variable.
   - **CSP:** the script and the beacon use **different origins**. `script-src` needs
     `https://static.cloudflareinsights.com` (the FAQ shows the full `/beacon.min.js` path; a query
     string would have to be included too, so use the `data-cf-beacon` form, not `?token=`), and
     `connect-src` needs `https://cloudflareinsights.com` (beacons `POST` to `/cdn-cgi/rum` for sites
     not proxied). The plan's single `analyticsOrigins` list becomes separate script and connect
     allowlists.
   - **No SRI:** "there is no current way to safely apply an `integrity` attribute because we do not
     support version-pinning our beacon script". Accepted: the CSP pins the origin, not the bytes.
   - **SPA:** route changes are tracked automatically (Soft Navigations, Navigation API or patched
     `pushState`/`popstate`); keep the default.
   - **Referrer:** the beacon needs the `Referer` (moving to `Origin`) header; the site's
     `strict-origin-when-cross-origin` sends the origin cross-site, which is enough.
   - **Limits:** 10 non-proxied sites per account (soft), no custom events, unsampled for 7 days then
     about 10%, 6 months of dashboard history, query strings never logged. Rules are proxied-only.
   - **Privacy:** "does not collect or use your visitors' personal data"; the docs are silent on
     cookies, storage, IP handling and Do Not Track. There's no `data-do-not-track` option, so that
     attribute is dropped, and the Q6 notice must not claim more than the docs say.
2. **Q7 (data region): moot.** Cloudflare offers no region choice for Web Analytics.
3. **D3 (hosts counted): moot.** Cloudflare accepts beacons by hostname postfix ("if you set up
   analytics for `example.com`, we will allow analytics from `www.example.com` …"), so one site for
   `iwamototech.ca` counts the apex and `www`; `*.cloudfront.net` and local previews don't match and
   aren't counted. There's no `data-domains` equivalent, so that attribute is dropped. (The postfix
   match also accepts look-alike hosts such as `fooiwamototech.ca`; noise only, accepted.)

4. **The remaining questions take the recommendations** (owner: "defaults", 2026-12-04):
   - **Q2:** access logs expire after **30 days** (current objects; the bucket is unversioned).
   - **Q3:** **no IP fields** and none of `cs(Cookie)`, `cs(User-Agent)`, `cs(Referer)`, `cs-uri-query`,
     `cs(Host)`, `viewer-*-log-data`; keep `c-country`.
   - **Q4:** **no** CSP violation reporting endpoint.
   - **Q5:** **7 days** in Report-Only, plus the Part B browser checks with zero violations, before
     Part C.
     **Amended 2026-12-08 (operator):** the soak ended after 4 days. Under Q4 no violation reaches
     us from visitors, so more days add no evidence. The evidence is two full operator browser
     checks with no console output (after the Zod fix and after the Node 26 release) and the
     coverage checks. G3 condition 1 is waived on that basis.
   - **Q6:** the privacy sentence comes later with the content work, worded no further than the
     Cloudflare docs go (Decision 1).
   - **D1:** `ResponseHeadersPolicyId` follows toolkit-hardening's R2 pattern: no default, in
     `scopedResourceIds`/`NarrowResourceIds`; the first toolkit update allows `*` with
     `AllowWildcardIds=true`, and a narrowing toolkit update after the release sets the real ID and
     returns `AllowWildcardIds` to `false`.
   - **D2:** the log bucket's ARN joins the inline `ApplicationBuckets` statement (about 50 characters);
     every other new execution-role grant goes in a new managed policy.
   - **D4:** the bucket policy keeps the log service's `s3:GetBucketAcl`/`s3:ListBucket` statement,
     scoped to the exact delivery-source ARN, alongside `s3:PutObject`.
   - **D5:** whether CloudFront accepts `Content-Security-Policy-Report-Only` as a custom header is
     found at release time; the plan's stop-and-decide point stays (rollback is safe).
5. **Review M-02 residual risk: accepted** (owner, 2026-12-04). The Cloudflare beacon runs on the
   same origin as the contact form, so a compromised beacon could read or alter what a visitor types
   there, before it's submitted. Mitigations kept: the `/contact` document never loads the beacon,
   every in-app link to Contact is a full document load, and the guard decides from the document as
   it booted. These reduce routine exposure; they are not a browser security boundary. Options
   declined: dropping the beacon (counts would come only from IP-less access logs), and moving the
   form to a separate origin (a sizable infra change). Rationale: Cloudflare will be trusted further
   once its reverse proxy (ROADMAP #22) terminates TLS for every request, including contact
   submissions. Revisit if the proxy plan is dropped or the form starts collecting more than a name,
   an email address and a message.

## Design decisions

| Decision                | Choice                                                                                                                                                                                                                                                                                                                                                                                              | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inline theme script     | SHA-256 hash, computed from `frontend/dist` at synth                                                                                                                                                                                                                                                                                                                                                | Static S3 hosting can't mint per-response nonces. Today's value is `'sha256-Hr/9KBqLZ1OnEiB8VibKTTu0VJ4uDP3kl53QcyXfs3w='` (all five built pages share it; rechecked 2026-12-04 after merging main). Never hard-code it: it changes whenever `frontend/index.html`'s script changes.                                                                                                                                                                                                   |
| Hash input              | The script element's text with `\r\n` and `\r` normalized to `\n`, UTF-8                                                                                                                                                                                                                                                                                                                            | Browsers hash the parsed text, and the HTML parser normalizes newlines. `.gitattributes` forces LF, but a CRLF build would otherwise produce a hash the browser never matches.                                                                                                                                                                                                                                                                                                         |
| JSON-LD                 | Not hashed and not allowed                                                                                                                                                                                                                                                                                                                                                                          | `<script type="application/ld+json">` is a data block, never executed, so `script-src` doesn't apply (as `PersonJsonLd.tsx` already notes). Hashing it would only allow it to run if its type were changed.                                                                                                                                                                                                                                                                            |
| Inline styles           | `style-src 'self'` with **no** `'unsafe-inline'`. `ImageContainer` drops its `style={{ aspectRatio }}`                                                                                                                                                                                                                                                                                              | The only inline style in the build is `style="aspect-ratio:1"` on `/about` (`ImageContainer.tsx:35`). React sets styles through CSSOM after hydration (which CSP allows, as does the theme script's `root.style.colorScheme`), but the prerendered attribute would be blocked, so the headshot would lose its square frame until hydration. Tailwind's `aspect-square`/`aspect-video` classes remove it.                                                                               |
| Policy (enforcing form) | `default-src 'none'; script-src 'self' <hashes> <scriptOrigins>; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' <connectOrigins>; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests`                                                                                                                                 | From the built output: one module script and one stylesheet under `/static/`; seven self-hosted Inter `woff2` files referenced from that CSS; images, the AVIF headshot preload and the favicon from `/`, `/assets/`; same-origin `fetch('/api/contact')`; no `data:` URLs in CSS; no iframes, workers or blob URLs. `form-action 'self'` keeps the `<form method="post">` (no action) working before hydration.                                                                       |
| Report-Only form        | Same, minus `upgrade-insecure-requests`, sent as custom header `Content-Security-Policy-Report-Only`                                                                                                                                                                                                                                                                                                | Browsers ignore `upgrade-insecure-requests` in Report-Only and print a console warning. Dropping it keeps the gate at "zero console messages". CloudFront's security-headers block only emits the enforcing header, so Report-Only goes in `customHeadersBehavior`. Whether CloudFront accepts that custom header name is found at release time (D5).                                                                                                                                  |
| Other security headers  | Keep the managed policy's values with `override: true`: `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000`, `X-Content-Type-Options: nosniff`. Change two: `X-Frame-Options: DENY` (was `SAMEORIGIN`; matches `frame-ancestors 'none'`) and `X-XSS-Protection: 0` (was `1; mode=block`; current guidance with a CSP)                                 | One behavior takes one response headers policy, so the custom policy must carry everything the managed one did (AWS docs › managed response headers policies). HSTS stays without `includeSubDomains`/`preload`, which would bind other subdomains. The referrer policy sends the origin cross-site, which is what the Cloudflare beacon needs (Decision 1).                                                                                                                           |
| Where the CSP applies   | All four behaviors (`/*`, `/static/*`, `/assets/*`, `/api/*`)                                                                                                                                                                                                                                                                                                                                       | Same as today's managed policy. Harmless on non-HTML responses.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Size limit              | Synth throws if the CSP exceeds **1,783** characters                                                                                                                                                                                                                                                                                                                                                | CloudFront's limit for the CSP value and for a custom header value (CloudFront quotas › headers, checked 2026-12-04).                                                                                                                                                                                                                                                                                                                                                                  |
| Mode switch             | `cdk.json` › `context.portfolio.csp.mode`: `"report-only"` \| `"enforce"`, no env override                                                                                                                                                                                                                                                                                                          | Enforcing is a reviewed one-line PR plus a release (Part C). No workflow input to flip by mistake.                                                                                                                                                                                                                                                                                                                                                                                     |
| Analytics allowlists    | `cdk.json` › `context.portfolio.csp.scriptOrigins` = `["https://static.cloudflareinsights.com"]` and `connectOrigins` = `["https://cloudflareinsights.com"]` (each entry `^https://[a-z0-9.-]+(:\d+)?$`). Both lists are emitted **only when the build contains an external script**; every external script origin must be in `scriptOrigins` or synth fails                                        | Decision 1: the beacon script and the beacon endpoint (`/cdn-cgi/rum`, manual embed) are different origins. Emitting the lists only for an analytics build keeps the CI, validation and check-only CSPs to `'self'` and hashes. The build can't widen the CSP on its own, and a mismatch fails before any AWS step.                                                                                                                                                                    |
| Analytics injection     | Vite build-only plugin `cloudflareAnalytics()` adds `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"<token>"}'>` before `</body>` of `index.html` (Cloudflare's placement) when `VITE_CF_ANALYTICS_TOKEN` is set. Production releases only. No `defer` (module scripts are deferred), no `integrity` (Decision 1), no `?token=` URL form | Prerender copies the whole template and replaces only the root and the shell title/description, so every page gets it. The dev server, CI and the validation target stay analytics-free. Cloudflare counts only hostnames under the site (`iwamototech.ca`, `www.`), so preview and `cloudfront.net` traffic isn't counted (Decision 3). The plugin runs in Vite's normal `transformIndexHtml` order, which is applied after bundling, so Vite never tries to bundle the external tag. |
| Log delivery            | Standard logging **v2** to S3: `AWS::Logs::DeliverySource` (`ACCESS_LOGS`) → `DeliveryDestination` (bucket, `json`) → `Delivery` (explicit `RecordFields`)                                                                                                                                                                                                                                          | v1 (legacy) needs bucket ACLs (`awslogsdelivery` grant), so the bucket can't use `BucketOwnerEnforced`, and v1 has no field selection, so it always logs `c-ip`. v2 has no extra CloudFront charge for S3 delivery (CloudFront › standard logging v2 › Pricing). The CloudWatch Logs guide mentions vended-log egress charges, so B8 checks the bill line.                                                                                                                             |
| Log bucket              | Private, SSE-S3, SSL-only, `BucketOwnerEnforced`, **unversioned**, `RETAIN`, lifecycle: expire after 30 days (Q2), abort incomplete multipart uploads after 1 day. Construct path `Site/Logs/Bucket` (logical ID `SiteLogsBucket<hash>`, generated name `<stack lowercased>-sitelogsbucket…`)                                                                                                       | Expiry must be final, so no noncurrent copies. SSE-KMS would need a customer-managed key (AWS-managed keys make the logs unreadable, per the vended logs S3 guide). CloudFront requires the bucket name to match `[\w-]`, which generated names do.                                                                                                                                                                                                                                    |
| Bucket policy           | Stack-owned statements for `delivery.logs.amazonaws.com`: `s3:PutObject` on `AWSLogs/<account>/*` and `s3:GetBucketAcl` + `s3:ListBucket` on the bucket (D4), conditioned on `aws:SourceAccount` and `aws:SourceArn` = the delivery source ARN, with `s3:x-amz-acl = bucket-owner-full-control` on the put                                                                                          | The log service creates or appends its own statement when the caller (the execution role) has `s3:GetBucketPolicy`/`s3:PutBucketPolicy` and the policy lacks one; the next stack update would overwrite it (drift). The CloudWatch Logs guide recommends the `GetBucketAcl`/`ListBucket` grant to avoid AccessDenied entries in CloudTrail. B8 compares the live policy with the template.                                                                                             |
| Log path                | No destination prefix; `S3SuffixPath: '{DistributionId}/{yyyy}/{MM}/{dd}/{HH}'`                                                                                                                                                                                                                                                                                                                     | Without a prefix CloudFront prepends `AWSLogs/<account>/CloudFront/` (CloudFront › standard logging › Send logs to Amazon S3), which the `PutObject` statement covers.                                                                                                                                                                                                                                                                                                                 |
| Request bodies          | Never logged                                                                                                                                                                                                                                                                                                                                                                                        | No standard-log or v2 field holds a request or response body (CloudFront standard logging reference; the v2 field list). `cs-bytes` records only the size. B8 checks a real sample.                                                                                                                                                                                                                                                                                                    |
| Toolkit grants          | New managed policy `infra/bootstrap/portfolio-site-edge-policy.json` (resource `SiteEdgeProvisioningPolicy`, name `portfolio-${Qualifier}-site-edge-${AWS::Region}`) for every new grant, except the log bucket ARN, which joins the inline `ApplicationBuckets` statement (D2)                                                                                                                     | The inline `ApplicationResources` policy resolves to 9,021 of IAM's 10,240 characters (validation-stack values, measured 2026-12-04), and the new grants need about 1,300. Same pattern as `portfolio-alarms-policy.json` and `portfolio-mail-domain-policy.json`.                                                                                                                                                                                                                     |
| Headers policy ID       | `ResponseHeadersPolicyId` follows R2 (D1): `idPattern`, no default, in `scopedResourceIds`/`NarrowResourceIds`. B2 passes `AllowWildcardIds=true ResponseHeadersPolicyId=* LogDeliveryId=*`; B6a narrows both right after the stack update and sets `AllowWildcardIds=false`. `LogDeliveryId` (review M-01) scopes every delivery action except `CreateDelivery`                                    | The policy's ARN carries only its generated ID, so the ID is the only scope. `policy.test.mjs` already requires ID parameters to have no default.                                                                                                                                                                                                                                                                                                                                      |

## Global Constraints

- New physical names start with `${Stack.of(this).stackName}-`: response headers policy `<stack>-site-headers`, delivery source `<stack>-site-access`, delivery destination `<stack>-site-access-s3`. The log bucket is `new SiteAccessLogs(this, 'Logs', …)` inside `Site` with bucket id `Bucket`, so its generated name matches `<stack lowercased>-sitelogsbucket*`.
- The log field list is exactly `ACCESS_LOG_FIELDS` (Task 6). None of `c-ip`, `x-forwarded-for`, `c-port`, `asn`, `cs(Cookie)`, `cs(User-Agent)`, `cs(Referer)`, `cs-uri-query`, `cs(Host)`, `viewer-request-log-data`, `viewer-response-log-data` ever appears.
- The CSP never contains `'unsafe-inline'`, `'unsafe-eval'`, `'unsafe-hashes'`, `'strict-dynamic'`, `*`, `data:`, `blob:` or `http:`.
- The workload permissions boundary doesn't change. No new resource creates an IAM role.
- Toolkit: no `*` action. `Resource: "*"` only for create/describe calls that IAM can't scope, each in its own Sid with a test (existing pattern: `CreateCloudFrontResources`, `FindLogGroups`).
- New toolkit parameters follow the R2 pattern. `ResponseHeadersPolicyId` uses `idPattern`, has no default and joins `scopedResourceIds`, so `NarrowResourceIds` rejects `*` unless `AllowWildcardIds=true`. `LogsBucketPattern` (`[a-z0-9][a-z0-9-]+-sitelogsbucket[a-z0-9*-]+`) has no default, like `SiteBucketPattern`. `LogDeliveryId` (review M-01) follows the same pattern and is the last entry of `scopedResourceIds`. The first toolkit update (B2) passes `AllowWildcardIds=true ResponseHeadersPolicyId=* LogDeliveryId=* LogsBucketPattern=portfoliostack-sitelogsbucket*`. Right after the stack update completes, a narrowing toolkit update (B6a) sets both physical IDs and returns `AllowWildcardIds` to `false`.
- New execution-role grants go in `infra/bootstrap/portfolio-site-edge-policy.json`, tested ≤ 6,144 characters resolved. The inline `ApplicationResources` policy gains only the log bucket ARN in `ApplicationBuckets`, and a new test bounds its resolved size at ≤ 10,240.
- Toolkit updates use the reviewed path only: `write_inline_toolkit`, `fetch_toolkit_template`, `aws cloudformation deploy --no-execute-changeset`, `review_toolkit_change_set`, execute the reviewed ARN ([infra/bootstrap/README › Update the toolkit](../../../infra/bootstrap/README.md#update-the-toolkit); helpers in [toolkit-hardening Step 2](2026-12-02-toolkit-hardening.md#step-2-operator-read-only-infrastructure-preflight-physical-ids-toolkit-state-standard-template)). The toolkit update (B2) lands **before** the stack release. The analytics token repository variable is set **before** the release build.
- Feature flags in `infra/test/flag-decisions.ts` don't change.
- Gate: `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` before every commit (check-only synth into `infra/cdk.check.out`). Baselines after merging `main` (a86ef55, 2026-12-04): tools 89, infra 82, frontend 107, backend 21.

## Review Focus

1. **The browser computes a different hash than synth** (CRLF checkout, BOM, a formatter rewriting the inline script, or `vite build` someday minifying it). The theme script is blocked, so a dark-mode visitor gets a light flash. Covered: newline normalization test (Task 3), the independent post-synth check over the real build (Task 5, in `pnpm check` and after the release workflow's strict synth), the local enforcing preview (B4) and the live console check (B8).
2. **Analytics is configured on one side only**: the beacon tag is injected but its origin isn't in `scriptOrigins` (blocked), or the beacon posts to an origin missing from `connectOrigins`. The script and the beacon endpoint are different origins (Decision 1). Covered: synth guard (Task 4), coverage check (Task 5), and B8's Network-tab check of the `POST https://cloudflareinsights.com/cdn-cgi/rum`.
3. **A delivery source already exists for the distribution, or the stack's source gets replaced.** v2 allows one source per distribution, and create fails with "This ResourceId has already been used in another Delivery Source". That happens if logging was once enabled in the console (Task 0 Step 4), and also on any replacement of `AWS::Logs::DeliverySource`: CloudFormation creates the replacement before deleting the old one. A rename of the source or a replacement of the distribution therefore needs two releases (remove the logging resources, then add them back). Task 0 Step 1 prints the create-only properties; Task 6 pins the name.
4. **The log delivery service rewrites the bucket policy, or v2 writes under a different prefix** than `AWSLogs/<account>/`. Logs silently never arrive, or the next release removes the appended statement. Covered: B8 lists objects and diffs the live policy against the template.
5. **Someone later adds an inline `style=` attribute or a new inline script** (a component, a React feature or an SEO tag). Covered: `prerender.test.tsx` asserts no `style` attributes in any prerendered route (Task 1), and the coverage check fails on inline styles and on unhashed inline scripts (Task 5).
6. **The new toolkit grants are wider than intended, or the wildcard window stays open.** Covered: Task 7's exact-statement tests, the B2 landing guard (only the new policy, the two parameters, one rule assertion and one bucket ARN may differ), and B6a, which narrows `ResponseHeadersPolicyId` and `LogDeliveryId` and returns `AllowWildcardIds` to `false` as soon as the stack update completes, or restores the pre-B2 toolkit after a failed or stalled first rollout.

---

## Error-resolution protocol (applies to every operator step)

1. **Stop.** Don't retry, don't edit anything in the console, and don't run the next step.
2. **Paste the full output**: the command, its complete stdout/stderr, and for stack failures the README › Releasing failed-events query output. For browser issues, paste the full console text and the URL, theme and action.
3. **The agent classifies it** into one of the classes below and runs superpowers:systematic-debugging (reproduce from evidence, state one hypothesis, find the smallest check that confirms it) **before** proposing any fix. Never blindly retry. A retry is valid only once the cause is known not to persist (for example, IAM propagation after a toolkit update).
4. **Fixes go through code** (test first) and the normal path. Out-of-band console changes are allowed only as the emergency CSP rollback below, and are recorded.

| Class                            | Recognize it by                                                                                                                                                                | Typical cause → fix path                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Toolkit permission               | `cdk-portfolio-cfn-exec-role-… is not authorized to perform: <action> on resource: <arn>`                                                                                      | Task 7 missed an action or scoped the ARN wrongly. Compare `<arn>` with the statement's `Fn::Sub` in `portfolio-site-edge-policy.json` (or `ApplicationBuckets` for the log bucket). Add the action/resource with a test, repeat B2 on the reviewed path, and prepare a **new** change set. The failed one is spent.                                                    |
| Toolkit update rejected          | The B2 guard prints `STOP`, the deploy prints no change-set ARN, or a rule fails (`ResponseHeadersPolicyId must be the physical ID …`)                                         | Guard: a difference beyond this plan's toolkit change (drift or another merged change) needs its own reviewed rollout first. Rule failure: `AllowWildcardIds=true` was not passed with `ResponseHeadersPolicyId=*` and `LogDeliveryId=*`. Never deploy without the guard passing.                                                                                       |
| Change-set creation failure      | `release:prepare` exits nonzero, or the change set status is `FAILED` with a `StatusReason`                                                                                    | Read `StatusReason`. Template validation errors (for example an invalid `RecordFields` name) are a code fix. "No updates" means the build has no change.                                                                                                                                                                                                                |
| Execute failure / rollback       | `wait stack-update-complete` fails; stack `UPDATE_ROLLBACK_COMPLETE`                                                                                                           | The first `FAILED` event that isn't a cancellation is the cause. The site keeps serving the previous configuration. `UPDATE_ROLLBACK_FAILED`: follow infra/bootstrap/README › Prepare, freeze and execute.                                                                                                                                                              |
| Log bucket ACL / ownership       | `The S3 bucket that you specified for CloudFront logs does not enable ACL access`, `InvalidArgument … ACL`, or `AccessDenied` from `logs:CreateDelivery` mentioning the bucket | Something used **v1** logging (`Distribution.enableLogging`/`logBucket`), which needs ACLs. This plan never sets those. Remove them, don't relax `BucketOwnerEnforced`. For v2: the bucket policy statement or its `aws:SourceArn` doesn't match the delivery source ARN. Compare with the B8 policy dump.                                                              |
| Delivery source conflict         | `This ResourceId has already been used in another Delivery Source in this account`                                                                                             | Either a console-created v2 source exists (Task 0 Step 4): the operator deletes it (`aws logs delete-delivery-source --name <name>`) after confirming it isn't needed, then prepares again. Or the change set replaces the stack's own source (Review Focus 3): split the change into a removal release and a re-add release.                                           |
| Response headers policy rejected | `InvalidArgument`/`TooLongCSPInResponseHeadersPolicy`/custom header rejected while creating `AWS::CloudFront::ResponseHeadersPolicy`                                           | Value too long (synth guard should have caught it), or CloudFront refuses `Content-Security-Policy-Report-Only` as a custom header name (D5). If the latter: there is no Report-Only path through CloudFront policies, so stop and decide between a viewer-response CloudFront Function adding the header, and enforcing directly after the B4 local enforcing preview. |
| CSP violation (console)          | `Refused to execute inline script …`, `Refused to load the script …`, `Refused to connect to …`, `Refused to apply inline style …` (Report-Only prints `[Report Only]`)        | Map the blocked resource to its directive. Theme script → hash mismatch (Review Focus 1). `static.cloudflareinsights.com` → `scriptOrigins`; `cloudflareinsights.com` → `connectOrigins` (Review Focus 2). Inline style → a new `style=` (Review Focus 5). Fix in code, never by adding `'unsafe-inline'`.                                                              |
| Analytics not recording          | No visit in the Cloudflare Web Analytics dashboard; no `beacon.min.js` or `/cdn-cgi/rum` request in the Network tab                                                            | Token unset at build (check for `data-cf-beacon` in the live HTML), an ad or tracker blocker, the beacon not yet sent (it reports when the page is first hidden: switch tabs), or a hostname outside `iwamototech.ca` (not counted, Decision 3). Dashboard data can lag a few minutes.                                                                                  |

**CSP rollback.** CSP problems degrade the site rather than take it down: the prerendered HTML still renders, and the theme fixes itself after hydration. So the normal rollback is a revert PR (Report-Only, or the previous policy), then a release. **Emergency only** (the site is unusable and a release would take too long): the operator, with the admin profile, sets the policy's CSP to Report-Only in the CloudFront console. That's stack drift. Record it and release the revert, which writes the template's value back.

---

## Task 0 (operator and agent, read-only): facts the code depends on

Region `us-east-1`, profile `admin` for every AWS command. Paste each output back.

- [ ] **Step 1 (operator): CloudFormation handler permissions and create-only properties** for the new resource types, and the distribution (whose update now references a custom policy and enables vended log delivery):

```sh
for t in AWS::CloudFront::ResponseHeadersPolicy AWS::Logs::DeliverySource \
         AWS::Logs::DeliveryDestination AWS::Logs::Delivery AWS::CloudFront::Distribution; do
  echo "== $t"
  aws cloudformation describe-type --type RESOURCE --type-name "$t" --region us-east-1 \
    --profile admin --query Schema --output text \
    | node.exe -e "const s=JSON.parse(require('fs').readFileSync(0));for(const h of ['create','read','update','delete'])console.log(h, JSON.stringify(s.handlers[h]?.permissions));console.log('createOnly', JSON.stringify(s.createOnlyProperties))"
done
```

This is authoritative for Task 7. Leave out `list` handlers, as the SES plan did. Expect `cloudfront:*ResponseHeadersPolicy*` for the first type and `logs:*Delivery*` plus logs tagging actions (the app tags every resource with `project`) for the delivery types. They may also include `cloudfront:AllowVendedLogDeliveryForResource` and `s3:GetBucketPolicy`/`s3:PutBucketPolicy`. The agent compares the distribution's list with the existing `Distribution` Sid and records the delivery source's create-only properties for Review Focus 3.

- [ ] **Step 2 (operator): Allowed log fields and formats for CloudFront v2:**

```sh
aws logs describe-configuration-templates --service cloudfront --delivery-destination-types S3 \
  --region us-east-1 --profile admin --output json
```

The agent checks that every name in `ACCESS_LOG_FIELDS` (Task 6) is in `allowedFields`, that `json` is in `allowedOutputFormats`, and that `{DistributionId}`, `{yyyy}`, `{MM}`, `{dd}` and `{HH}` are in `allowedSuffixPathFields`. If the CLI rejects a flag, paste the error and the output of `aws logs describe-configuration-templates help`. Don't guess flags.

- [ ] **Step 3 (operator): The managed policy being replaced, and the current toolkit state:**

```sh
aws cloudfront get-response-headers-policy --id 67f7725c-6f97-4210-82d7-5512b31e9d03 --profile admin \
  --query 'ResponseHeadersPolicy.ResponseHeadersPolicyConfig.SecurityHeadersConfig'
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query "Stacks[0].{Status:StackStatus,Version:Outputs[?OutputKey=='BootstrapVersion']|[0].OutputValue,Params:Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']}" --output json
```

The agent checks the first output against the "Other security headers" decision. Toolkit: `UPDATE_COMPLETE`, version `34`, `FreezeAssets=false`, `AllowWildcardIds=false`, none of the five IDs `*`, no `ResponseHeadersPolicyId` or `LogsBucketPattern` yet. Anything else: stop and ask the owner.

- [ ] **Step 4 (operator): Existing logging on the distribution** (Review Focus 3):

```sh
dist=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='DistributionId'].OutputValue" --output text)
echo "$dist"
aws cloudfront get-distribution-config --id "$dist" --profile admin --query 'DistributionConfig.Logging'
aws logs describe-delivery-sources --region us-east-1 --profile admin \
  --query "deliverySources[?contains(join(',', resourceArns), '$dist')]"
aws cloudfront list-response-headers-policies --type custom --profile admin \
  --query 'ResponseHeadersPolicyList.Items[].ResponseHeadersPolicy.ResponseHeadersPolicyConfig.Name'
```

Expected: `Logging.Enabled` is `false`, the source list is `[]`, and no custom policy is named `PortfolioStack-site-headers`.

- [ ] **Step 5 (agent, no credentials): Live headers today:**

```sh
curl -sI https://iwamototech.ca/about | grep -iE '^(content-security-policy|referrer-policy|strict-transport-security|x-content-type-options|x-frame-options|x-xss-protection)'
```

Expected: the five managed headers and no `content-security-policy*` line. Record them for the B8 comparison.

- [ ] **Step 6 (operator, outside AWS): Cloudflare Web Analytics site and token (Decision 1).**
  1. Sign in to the Cloudflare dashboard (create a free account if there is none). Don't add `iwamototech.ca` as a zone and don't change nameservers: the site stays on Route 53 and CloudFront.
  2. Go to the account's **Web Analytics** page (Account Home › Analytics & Logs › Web Analytics), select **Add a site**, enter `iwamototech.ca` in **Set up hostname**, select the hostname in the message box that appears, then **Done**. Don't use automatic setup (it needs the Cloudflare proxy). Don't add the snippet anywhere by hand: Task 2 injects it.
  3. Copy the JS snippet from the site's **Manage site** page and paste it into the session.
  4. The agent checks the snippet is exactly `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "<token>"}'></script>` (any other src, attribute or inline code: stop, Task 2 and the allowlists need a review), records the token, and checks it against Task 2's token pattern (`^[0-9a-f]{32}$`; if the real token has another shape, the pattern changes in Task 2 before coding). The token is public: it ships in every page.
  5. Set the repository variable (not secret) and confirm:

```sh
gh variable set VITE_CF_ANALYTICS_TOKEN --body '<token from the snippet>'
gh variable list
```

### Task 0 results (2026-12-04, recorded by the orchestrator)

- **Step 1 (handler permissions), authoritative for Task 7:**
  - `ResponseHeadersPolicy`: create `CreateResponseHeadersPolicy`; read `Get…`; update `Update…` + `Get…`; delete `Delete…` + `Get…`. No tagging actions and no create-only properties. `SiteHeadersPolicy` = Get/Update/Delete; `CreateSiteHeadersPolicy` = Create on `*`, as planned.
  - `DeliverySource`: create `PutDeliverySource`, `GetDeliverySource`, `ListTagsForResource`, `TagResource`, `logs:AllowVendedLogDeliveryForResource` (plus `codewhisperer:`/`autoloop:`/`workmail:AllowVendedLogDeliveryForResource`, which belong to other services' sources: don't grant them). Update adds `UntagResource`; delete is `DeleteDeliverySource`. Create-only: `Name` only.
  - The handler does **not** list `cloudfront:AllowVendedLogDeliveryForResource`, but Step 2's template names it as CloudFront's `allowedActionForAllowVendedLogsDeliveryForResource`. Grant both: `cloudfront:AllowVendedLogDeliveryForResource` on `distribution/${DistributionId}` (`AllowDistributionLogDelivery`), and `logs:AllowVendedLogDeliveryForResource` in `SiteAccessLogDelivery`, with its resource scope taken from the Service Authorization Reference (if it has no resource type, it goes in the `*` Sid and the `*`-Sid test lists it).
  - `DeliveryDestination`: create `PutDeliveryDestination`, `GetDeliveryDestination`, `ListTagsForResource`, `TagResource`, `UntagResource`, `PutDeliveryDestinationPolicy`, `GetDeliveryDestinationPolicy`; update adds `DeleteDeliveryDestinationPolicy`; delete `DeleteDeliveryDestination`, `DeleteDeliveryDestinationPolicy`. Create-only: `Name`, `OutputFormat`, `DestinationResourceArn`, `DeliveryDestinationType`.
  - `Delivery`: create `CreateDelivery`, `GetDelivery`, `DescribeDeliveries`, `ListTagsForResource`, `TagResource`, `GetDeliverySource`, `GetDeliveryDestination`; update `GetDelivery`, `ListTagsForResource`, `TagResource`, `UntagResource`, `UpdateDeliveryConfiguration`; delete `DeleteDelivery`, `ListTagsForResource`, `UntagResource`. Create-only: `DeliverySourceName`, `DeliveryDestinationArn`. `DescribeDeliveries` is the `DescribeLogDeliveries` candidate for `*`.
  - No delivery handler needs `s3:GetBucketPolicy`/`s3:PutBucketPolicy`, so the site-edge policy doesn't grant them. The execution role still holds them on the log bucket through `ApplicationBuckets` (D2, needed for the stack's bucket policy), so the safeguard against a service-appended statement is the stack-owned statement itself; B8 checks the live policy (Review Focus 4). (Corrected after implementation.)
  - `Distribution`: the handler also lists `CreateConnectionGroup`, `GetConnectionGroup`, `GetVpcOrigin`, `UpdateDistributionWithStagingConfig` and `CreateDistributionWithTags`, which the existing `Distribution` Sid lacks. Every release so far has updated the distribution without them (connection groups, VPC origins and staging aren't used), so the Sid is unchanged.
  - **Review Focus 3 addition:** the source and destination have fixed names, so changing the destination's `OutputFormat` or bucket (create-only) forces a replacement that CloudFormation refuses for a named resource. Such a change also needs a new destination name. A comment on the destination says so.
- **Step 2 (log template):** every `ACCESS_LOG_FIELDS` name is in `allowedFields` (all optional); `json` is allowed; `DistributionId`, `yyyy`, `MM`, `dd` and `HH` are allowed suffix fields. The default field set includes `c-ip`, `cs(User-Agent)`, `cs(Cookie)` and others, so the explicit `RecordFields` list is required.
- **Step 3:** the managed policy sends `X-XSS-Protection: 1; mode=block`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff` and HSTS `max-age=31536000`, with no CSP. That matches the "Other security headers" decision. Toolkit: `UPDATE_COMPLETE`, version `34`, `FreezeAssets=false`, `AllowWildcardIds=false`, none of the five IDs is `*`, no `ResponseHeadersPolicyId` or `LogsBucketPattern`.
- **Step 4:** `Logging.Enabled` is `false` (no bucket), no delivery source for the distribution, and no custom response headers policies in the account (`null`).
- **Step 5 (run by the operator; the agent's `curl` was blocked):** `X-XSS-Protection: 1; mode=block`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security: max-age=31536000`, and no `content-security-policy*` line. This is the B8 baseline.
- **Step 6:** site `iwamototech.ca` added without the proxy. The snippet is `<script type='module' src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "…"}'></script>`, wrapped in two HTML comments (`Cloudflare Web Analytics` / `End Cloudflare Web Analytics`). It differs from the documented form only in quote style on `type`/`src` and the comments: same element, attributes, src and JSON shape, no inline code. Task 2 keeps its own canonical tag (no comments). Token `fffcdfb91cf1414ea7cbed829884bb90` (public; it ships in every page) matches `^[0-9a-f]{32}$`, so the pattern stays. The owner set the repository variable `VITE_CF_ANALYTICS_TOKEN` on 2026-12-04.
- **Proxy (owner, 2026-12-04):** analytics ships script-only now; the Cloudflare reverse proxy with Terraform is roadmap #22 and out of scope here. Nothing in this plan may assume the proxy.

### Implementation notes (2026-12-04, recorded by the orchestrator)

Tasks 1–8 are `371e970`…`f9eabce`. The orchestrator re-ran the gate: tools 117, infra 107, frontend 116, backend 21, csp-coverage green. Sizes: inline `ApplicationResources` 9,126 of 10,240 resolved; `SiteEdgeProvisioningPolicy` 1,620 of 6,144; compact toolkit render 30,117 of 51,200 bytes.

- **Service Authorization Reference:** `logs:AllowVendedLogDeliveryForResource` has no resource type, so it has its own `*` Sid `AllowVendedLogDelivery`. `logs:DescribeDeliveries` is `*` (`DescribeLogDeliveries`). `CreateDelivery` and `UpdateDeliveryConfiguration` need all three delivery resource types, which `SiteAccessLogDelivery` covers. The site-edge `*` Sids are `AllowVendedLogDelivery`, `CreateSiteHeadersPolicy` and `DescribeLogDeliveries`.
- **Accepted deviations:**
  - The delivery source's `ResourceArn` is a literal `arn:aws:cloudfront::<account>:distribution/<Ref>`. `distributionArn` would add an `${AWS::Partition}` path to the reviewed partition-literal set and change `flag-decisions.ts`; the us-east-1 guard pins the partition.
  - The `WorkloadBoundary` pin is a SHA-256 of its JSON.
  - The per-Sid uniqueness test exempts the logs tag actions, because `ContactLogs` also grants them.
- **Deferred minor findings:**
  - Nothing fails a production build when `VITE_CF_ANALYTICS_TOKEN` is unset. B8's dashboard check catches it.
  - The inline-style detector is a whole-page regex (fails safe).
  - `csp.ts` and `csp-coverage.mjs` disagree on a valueless `src` attribute, which nothing produces.
  - The infra vitest `hookTimeout` (10 s) flakes under turbo load.
- **For Part B:**
  - B8's header check now includes `/assets/resume.pdf`.
  - Refresh the README's access-log claims after B8.
  - The validation toolkit (`portval`) needs `LogsBucketPattern` and `ResponseHeadersPolicyId` on its next update, since neither has a default.

### Differential review (2026-12-04, recorded by the orchestrator)

[Report](../../security-audits/PORTFOLIO_CSP_LOGGING_DIFFERENTIAL_REVIEW_2026-12-04.md): conditional approval; Medium 2, Low 2.

- **M-01, fixed (`dc0911e`):** new parameter `LogDeliveryId` (`idPattern`, no default, last in `scopedResourceIds`; `NarrowResourceIds` has 7 assertions). `logs:CreateDelivery` is the only action on `delivery:*` (`CreateSiteAccessLogDelivery`), and still requires the named source and destination. `UpdateSiteAccessLogDelivery` and `SiteAccessLogDeliveryById` are on `delivery:${LogDeliveryId}`. A negative test denies Get/Delete/Tag/Untag/ListTags/UpdateDeliveryConfiguration on an unrelated delivery. B2 passes `LogDeliveryId=*` inside the existing wildcard window, and B6a narrows it. Replacing the delivery later needs the window again (its create-only inputs are fixed names, so that's unlikely). Resolved managed policy 2,462 of 6,144; compact toolkit 31,403 of 51,200 bytes.
- **M-02, fixed (`0e10eb6`):** no document that can host the contact form loads the beacon. Prerender strips the canonical tag from `/contact` and fails if `cloudflareinsights` remains. Every in-app link to `/contact` is a full document load (`reloadDocument`), with a test over every rendered link. `ContactPage` renders no form, and loads `/contact` as a document, if the beacon is present. Accepted trade-off: Contact visits and the pages after it in the same document aren't counted, and opening Contact is a full page load. B8 checks the live contact page has no beacon.
- **L-01, fixed in this plan:** B8 screens the logs locally with `log-screen.mjs` and shares only counts, the key prefixes and the bucket policy. The 4-hour delivery note is added.
- **L-02, fixed (`3562d8b`):** when the Cloudflare beacon is present, `connect-src` must contain exactly `https://cloudflareinsights.com`. Regression tests cover an unrelated `https://` origin, in the build check and the live-header path.
- **Gate:** the Prettier failure was the orchestrator's plan edit (`8487aed`). Infra hook timeout raised to 30 s (`20fc351`). The forced-rebuild SWC native-binding error is a local Windows toolchain issue in the unchanged backend build. CI builds on Linux, and the normal gate passes.
- **Report's other recommendations:** B8's browser checks, schema and policy comparison stay. Part C changes only the mode, not the hashes. After enforcement, a change to the inline theme script isn't atomic: the headers policy and the HTML deploy as separate resources, and cached HTML lingers. During that window the old or new script can be refused, which degrades gracefully (a theme flash until hydration; see CSP rollback). A follow-up can make such a release allow both hashes for one release. That's noted for the README's known-coupling line, not needed for this plan.
- Orchestrator re-ran the gate after the fixes: tools 124, infra 107, frontend 129, backend 21, csp-coverage green.

### Follow-up review (2026-12-04, recorded by the orchestrator)

[Report](../../security-audits/PORTFOLIO_CSP_LOGGING_FOLLOW_UP_2026-12-04.md): conditional approval; Medium 1, Low 2. M-01, L-01 and L-02 are confirmed fixed.

- **L-F1, fixed:** B8's distribution lookup had a literal `\n` instead of a line continuation. It's corrected, and the download and screening run only when the account, distribution and bucket lookups all return well-formed values. `log-screen.mjs` refuses bad arguments and checks its own summary for the account ID, the distribution ID and IP/email patterns before printing.
- **L-F2, fixed:** narrowing moved from after B8 to B6a, as soon as the stack update completes, so the wildcard window covers only the B6 execute and its possible rollback. B6a also says what to do after a failed or stalled first rollout: wait out the rollback, then restore the pre-B2 toolkit. After `UPDATE_ROLLBACK_FAILED`, stop and leave the window open.
- **M-02, partly fixed (`80ff89e`):** the guard now uses the beacon flag captured when the app's module evaluates, which happens before the later beacon module can run (document order). Removing the tag afterwards no longer changes the decision. The build fails if the shell (and so every tracked page) puts the beacon before the app module or marks either `async`, and `ContactPage` must stay a static import (a lazy route would break the ordering). The infra README matches B6a (`3dae7dc`). The owner accepted the residual same-origin risk (Decision 5).

---

## Part A — Code changes (branch `worktree-csp-logging`)

### Task 1: No inline styles in prerendered pages

**Files:**

- Modify: `frontend/src/components/ui/ImageContainer.tsx:10-11,25,35`
- Modify: `frontend/src/components/ui/Carousel.tsx:16,113,182`
- Modify: `frontend/src/pages/AboutPage.tsx:25`
- Test: `frontend/src/prerender.test.tsx`, `frontend/src/components/ui/Carousel.test.tsx`

**Interfaces:**

- Produces: `ImageContainerProps.aspect?: 'square' | 'video'` (default `'video'`), which replaces `aspectRatio?: string`. `CarouselProps.aspect?: 'square' | 'video'` (default `'video'`).

- [ ] **Step 1: Write failing tests**
  - `prerender.test.tsx`: `it.each(prerenderPaths)('%s has no inline style attributes', …)`: after `prerenderInto(path)`, `container.querySelectorAll('[style]')` has length 0.
  - `Carousel.test.tsx` (or a new `ImageContainer.test.tsx` beside it): `it('frames images with aspect classes, not inline styles')`. Render `<ImageContainer src="a.jpg" alt="A" aspect="square" />`. The frame div has class `aspect-square` and no `style` attribute. The default render has `aspect-video`.
- [ ] **Step 2: Run them and see them fail.** Run `pnpm --filter @portfolio/frontend test`. Expected: `/about` fails with one `[style]` node, and the aspect test fails.
- [ ] **Step 3: Implement.** Map `aspect` to `aspect-square`/`aspect-video` on the frame div and remove `style`. `AboutPage` passes `aspect="square"`. `Carousel` renames its prop and forwards it.
- [ ] **Step 4: Run them and see them pass.** Run `pnpm --filter @portfolio/frontend test`, then `pnpm --filter @portfolio/frontend build && grep -rc 'style="' frontend/dist --include=*.html`. Expected: all tests pass, and every count is `0`.
- [ ] **Step 5: Commit** `refactor(frontend): frame images with aspect classes instead of inline styles`.

### Task 2: Build-time Cloudflare Web Analytics tag

**Files:**

- Modify: `frontend/vite.config.ts` (export `cloudflareAnalytics`; switch to `defineConfig(({ mode }) => …)` with `loadEnv(mode, envDir, 'VITE_')`; add `preview.headers` from `PREVIEW_CSP`)
- Create: `frontend/src/test/cloudflareAnalytics.test.ts` (style of `localMedia.test.ts`)
- Modify: `.github/workflows/deploy.yml:36` (one job env line, production only)
- Modify: `scripts/deploy-workflow.test.mjs`
- Modify: `.env.example` (Frontend section)

**Interfaces:**

- Produces: `CLOUDFLARE_BEACON_SRC = 'https://static.cloudflareinsights.com/beacon.min.js'` and `cloudflareAnalytics(options: { token?: string }): Plugin`, with `apply: 'build'` and default (normal) `transformIndexHtml` order. The hook returns `[]` when the token is empty. Otherwise it returns one tag: `{ tag: 'script', attrs: { type: 'module', src: CLOUDFLARE_BEACON_SRC, 'data-cf-beacon': JSON.stringify({ token }) }, injectTo: 'body' }`. Env var: `VITE_CF_ANALYTICS_TOKEN`. Task 4 consumes the origin of the src; `cdk.json` lists it.

- [ ] **Step 1: Write failing tests** in `cloudflareAnalytics.test.ts`:
  - `it('injects nothing without a token')`: the hook returns `[]` for `undefined` and `''`.
  - `it('injects one module beacon tag carrying only the token')`: token `'0123456789abcdef0123456789abcdef'`. Expect exactly one tag; `attrs.type === 'module'`; `attrs.src === 'https://static.cloudflareinsights.com/beacon.min.js'` (no query string); `JSON.parse(attrs['data-cf-beacon'])` deep-equals `{ token }` (no `spa` or other keys); no `defer`, `async`, `integrity` or `crossorigin` attribute; `injectTo === 'body'`.
  - `it('rejects malformed tokens')`: throws `/VITE_CF_ANALYTICS_TOKEN/` for a token with quotes, spaces, `<`, uppercase or a length other than 32.
  - `it('runs only for builds')`: `plugin.apply === 'build'`.
  - `deploy-workflow.test.mjs`: `test('the analytics token reaches production builds only')`. The build job env has `VITE_CF_ANALYTICS_TOKEN: ${{ inputs.target == 'production' && vars.VITE_CF_ANALYTICS_TOKEN || '' }}`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/frontend test src/test/cloudflareAnalytics.test.ts && pnpm test:tools`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the plugin, register it with the loaded env, add `preview: { headers: process.env.PREVIEW_CSP ? { 'Content-Security-Policy': process.env.PREVIEW_CSP } : {} }` (used only by B4), and add the workflow and `.env.example` lines. Comment in the plugin: the script origin must be in `cdk.json` › `portfolio.csp.scriptOrigins` (or synth fails) and the beacon endpoint `https://cloudflareinsights.com` in `connectOrigins`; there's no SRI because Cloudflare doesn't version-pin the beacon (Decision 1).
- [ ] **Step 4: Run and see them pass**, then a production-like build: `VITE_SITE_URL=https://iwamototech.ca VITE_CF_ANALYTICS_TOKEN=0123456789abcdef0123456789abcdef pnpm --filter @portfolio/frontend build && grep -c 'static.cloudflareinsights.com/beacon.min.js' frontend/dist/index.html frontend/dist/about/index.html && grep -o '<script type="module" src="https://static.cloudflareinsights.com[^>]*>' frontend/dist/about/index.html`. Expected: `1` for each file, the tag sits just before `</body>`, and it reads `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}">` (Vite HTML-escapes attribute values; browsers decode it). Rebuild without the variable afterwards.
- [ ] **Step 5: Commit** `feat(frontend): inject the Cloudflare Web Analytics beacon at build time`.

### Task 3: `infra/lib/csp.ts` — derive the policy from the build

**Files:**

- Create: `infra/lib/csp.ts`
- Create: `infra/test/csp.test.ts`

**Interfaces:**

- Produces:

```ts
export type CspMode = 'report-only' | 'enforce';
export const CSP_MAX_LENGTH = 1783;
/** `'sha256-…'` for every inline executable <script> in dist/**/*.html (not under static/), deduped and sorted. */
export function inlineScriptHashes(distPath: string): string[];
/** Origins (`https://host[:port]`) of every external <script src> that isn't same-origin, deduped and sorted. */
export function externalScriptOrigins(distPath: string): string[];
export function contentSecurityPolicy(opts: {
  scriptHashes: string[];
  scriptOrigins: string[];
  connectOrigins: string[];
  mode: CspMode;
}): string;
```

- [ ] **Step 1: Write failing tests** (temporary dist fixtures, as in `fakeBuilds()` in `infra/test/support.ts`):
  - `it('hashes inline scripts exactly as browsers do')`: a fixture with `<script>\r\n  a();\r\n</script>` and the same script with `\n` give one identical hash, equal to `'sha256-' + base64(sha256('\n  a();\n'))`.
  - `it('ignores external scripts and JSON-LD data blocks')`: `<script type="module" crossorigin src="/static/x.js"></script>`, the Cloudflare beacon tag (with an HTML-escaped `data-cf-beacon`) and `<script type="application/ld+json">{…}</script>` produce no hash. An inline `<script type="module">b()</script>` is hashed.
  - `it('hashes the real theme bootstrap')`: copy the repo's `frontend/index.html` (read via `join(__dirname, '../../frontend/index.html')`; it's source, so no build is needed) into a fixture. Expect exactly one hash, equal to the hash of the text between its `<script>` and `</script>`, normalized.
  - `it('collects pages recursively and skips static/')`: scripts in `about/index.html` count; `static/nested/index.html` doesn't.
  - `it('finds external script origins')`: `https://static.cloudflareinsights.com/beacon.min.js` gives `['https://static.cloudflareinsights.com']`, and `/static/x.js` gives `[]`.
  - `it('builds the enforcing policy')`: `toBe` the exact string from "Design decisions" with hash `'sha256-AAA='`, script origin `https://static.cloudflareinsights.com` and connect origin `https://cloudflareinsights.com`.
  - `it('leaves out empty allowlists')`: with both lists empty, `script-src 'self' 'sha256-AAA='` and `connect-src 'self'` have nothing after them.
  - `it('drops upgrade-insecure-requests in report-only')`.
  - `it('never allows unsafe sources')`: no `unsafe-`, `strict-dynamic`, `*`, `data:`, `blob:` or `http:` in either mode. Throws for any list entry that isn't `^https://[a-z0-9.-]+(:\d+)?$`.
  - `it('refuses a policy CloudFront cannot carry')`: 40 fake hashes make it throw `/1783/`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/infra test`. Expected: `csp.test.ts` fails (no module); the 82 existing tests pass.
- [ ] **Step 3: Implement.** Use `readdirSync` recursion like `findPrerenderedRoutes`, a regex `/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi`, skip tags whose attributes contain `src=`, and skip `type` values `application/ld+json` and `application/json` (case-insensitive). Every other type counts as executable, which is conservative. Hash with `createHash('sha256').update(text.replace(/\r\n?/g, '\n'), 'utf8').digest('base64')`. Comment that `scripts/csp-coverage.mjs` re-implements this on purpose, as an independent cross-check.
- [ ] **Step 4: Run and see them pass.** Expected: 82 + 10 pass.
- [ ] **Step 5: Commit** `feat(infra): derive the content security policy from the built pages`.

### Task 4: `SecurityHeaders` construct, config and wiring

**Files:**

- Create: `infra/lib/constructs/security-headers.ts`
- Modify: `infra/lib/config.ts` (`PortfolioConfig`, `loadConfig`)
- Modify: `infra/lib/constructs/static-site.ts` (new props; replace both `ResponseHeadersPolicy.SECURITY_HEADERS` uses at lines 191 and 236; update the class doc comment at line 142, "managed security headers")
- Modify: `infra/lib/portfolio-stack.ts` (pass config through)
- Modify: `infra/cdk.json` (`context.portfolio.csp = { "mode": "report-only", "scriptOrigins": ["https://static.cloudflareinsights.com"], "connectOrigins": ["https://cloudflareinsights.com"] }`)
- Modify: `infra/test/support.ts` (`config` gains `csp`; `fakeBuilds()` gains the inline script)
- Test: `infra/test/portfolio-stack.test.ts`, `infra/test/portfolio-app.test.ts` (real `cdk.json` context)

**Interfaces:**

- Consumes: Task 3's functions.
- Produces: `PortfolioConfig.csp: { mode: CspMode; scriptOrigins: string[]; connectOrigins: string[] }` (default `{ mode: 'report-only', scriptOrigins: [], connectOrigins: [] }`). `new SecurityHeaders(scope, id, { contentSecurityPolicy: string; mode: CspMode })` with `readonly policy: ResponseHeadersPolicy`. `StaticSiteProps.csp: PortfolioConfig['csp']`.

- [ ] **Step 1: Write failing tests**
  - `fakeBuilds()` gains an inline `<script>t()</script>` in `index.html` and `about/index.html`. Existing tests must still pass.
  - `it('sends the CSP in report-only mode with the managed security headers kept')`: one `AWS::CloudFront::ResponseHeadersPolicy` named `TestStack-site-headers`. `CustomHeadersConfig.Items` = `[{ Header: 'Content-Security-Policy-Report-Only', Value: <contentSecurityPolicy({ scriptHashes: [hash of 't()'], scriptOrigins: [], connectOrigins: [], mode: 'report-only' })>, Override: true }]`. `SecurityHeadersConfig` has no `ContentSecurityPolicy` and has `ReferrerPolicy` `strict-origin-when-cross-origin`, HSTS `AccessControlMaxAgeSec: 31536000` without subdomains or preload, `ContentTypeOptions`, `FrameOptions: DENY`, `XSSProtection: { Protection: false }`, all `Override: true`.
  - `it('enforces the CSP when configured')`: with `csp.mode: 'enforce'`, `SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy` holds the enforcing string and there are no custom headers.
  - `it('attaches the site headers policy to every behavior')`: the default and all three additional behaviors reference the new policy (`Ref`), and none uses `67f7725c-6f97-4210-82d7-5512b31e9d03`.
  - `it('refuses external scripts that are not allowlisted')`: a fixture with the Cloudflare beacon tag and empty `scriptOrigins` makes synth throw `/https:\/\/static\.cloudflareinsights\.com.*scriptOrigins/`.
  - `it('allows the analytics origins only when the build has the beacon')`: with both lists configured, the beacon fixture puts `https://static.cloudflareinsights.com` in `script-src` and `https://cloudflareinsights.com` in `connect-src`; the default fixture (no external script) puts neither in the CSP.
  - `describe('loadConfig')`, `it('reads the CSP mode and analytics allowlists from context')`: defaults; reads `{ mode: 'enforce', scriptOrigins: ['https://static.cloudflareinsights.com'], connectOrigins: ['https://cloudflareinsights.com'] }`; throws on mode `'off'`, on origin `'http://x'` and on a non-array list.
  - In `portfolio-app.test.ts`: the real `cdk.json` context yields `mode: 'report-only'` and the two Cloudflare lists (Part C flips the mode).
  - In `'names CloudFront functions and the web ACL within the execution policy pattern'`: `named.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', { ResponseHeadersPolicyConfig: { Name: stackName + '-site-headers' } })`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/infra test`.
- [ ] **Step 3: Implement.** In `StaticSite`, compute `inlineScriptHashes(props.siteDistPath)` and `externalScriptOrigins(…)`. Throw on any origin not in `props.csp.scriptOrigins`. Pass the configured lists to `contentSecurityPolicy` only when the build has an external script, otherwise empty lists. Create `SecurityHeaders`, replace the managed policy in `s3Behavior` and in `/api/*`, and update the class doc comment. `loadConfig` reads only context, with no env variable (Design decisions › Mode switch).
- [ ] **Step 4: Run and see them pass**, then the gate `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`. Expected: it passes, and `grep -o "sha256-[A-Za-z0-9+/=]*" infra/cdk.check.out/PortfolioStack.template.json | sort -u` prints today's theme hash, with no `cloudflareinsights` in that template (the gate's build has no token).
- [ ] **Step 5: Commit** `feat(infra): serve a build-derived CSP in report-only mode with the existing security headers`.

### Task 5: Independent post-synth CSP coverage check

**Files:**

- Create: `scripts/csp-coverage.mjs`
- Create: `scripts/csp-coverage.test.mjs` (runs in `test:tools`)
- Modify: `package.json` (`check` ends with `&& pnpm test:csp`; new `"test:csp": "node scripts/csp-coverage.mjs frontend/dist infra/cdk.check.out"`)
- Modify: `.github/workflows/deploy.yml` (after `- run: pnpm synth`: `- run: node scripts/csp-coverage.mjs frontend/dist infra/cdk.out`), `scripts/deploy-workflow.test.mjs`

**Interfaces:**

- Produces: `export function coverageProblems(distDir: string, csp: string): string[]` (empty means covered), `export function cspFromTemplate(template: object): string`, `export function cspFromHeaders(text: string): string`, and `export function stackTemplatePath(assemblyDir: string): string`. CLI: `node scripts/csp-coverage.mjs <dist-dir> <cloud-assembly-dir>` reads `manifest.json`, requires exactly one artifact of type `aws:cloudformation:stack`, and reads its `properties.templateFile` (the directory can hold stale templates from earlier synths, such as a validation stack). `node scripts/csp-coverage.mjs <dist-dir> -` reads raw response headers (`curl -sI`) from stdin. `--print` prints the CSP value. Exit codes: 0 when covered, 1 with one line per problem.

`coverageProblems` reports:

- an inline executable script whose normalized hash isn't in `script-src`;
- an external script whose origin isn't in `script-src`;
- an external script present while `connect-src` has no `https://` origin (the beacon endpoint);
- no external script while `script-src` or `connect-src` lists any `https://` origin (the allowlists must only appear for an analytics build);
- any `style="` attribute or `<style>` element (`style-src` has no `'unsafe-inline'`);
- `'unsafe-inline'`, `'unsafe-eval'`, `'unsafe-hashes'` or `'strict-dynamic'` anywhere.

- [ ] **Step 1: Write failing tests:** one covered fixture without analytics and one with the beacon tag and both Cloudflare origins (exit-0 paths); one test per problem kind above; `cspFromTemplate` picks the Report-Only custom header or the enforcing security header from a template fragment; `cspFromHeaders` is case-insensitive and accepts either header name; `stackTemplatePath` ignores a stray `*.template.json` not in the manifest and throws when the manifest has zero or two stacks; `deploy-workflow.test.mjs` asserts the strict-synth coverage step follows `pnpm synth`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm test:tools`.
- [ ] **Step 3: Implement.** Re-implement the extraction independently of `infra/lib/csp.ts`. Don't import across packages: two implementations cross-check each other.
- [ ] **Step 4: Run the full gate.** Run `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`. Expected: everything passes, ending with the coverage line for `frontend/dist`. Then prove the gate bites: temporarily edit one character inside the `frontend/index.html` theme script, run `pnpm --filter @portfolio/frontend build && node scripts/csp-coverage.mjs frontend/dist infra/cdk.check.out` **without** re-synthesizing, and expect exit 1 naming the new hash. Revert, rebuild and re-run the gate.
- [ ] **Step 5: Commit** `test(tools): fail the check when the built pages need sources the CSP does not allow`.

### Task 6: `SiteAccessLogs` — standard logging v2 to an expiring bucket

**Files:**

- Create: `infra/lib/constructs/access-logs.ts`
- Modify: `infra/lib/constructs/static-site.ts` (`new SiteAccessLogs(this, 'Logs', …)` after the distribution; expose `readonly accessLogs: SiteAccessLogs`)
- Modify: `infra/lib/config.ts` (`accessLogs`), `infra/cdk.json` (`context.portfolio.accessLogs = { "retentionDays": 30 }`), `infra/test/support.ts` (`config` gains `accessLogs`)
- Modify: `infra/lib/portfolio-stack.ts` (output `AccessLogBucketName`)
- Test: `infra/test/portfolio-stack.test.ts`

**Interfaces:**

- Produces:

```ts
/** Q3: no IP, cookie, user agent, referrer or query fields. Every name must be in Task 0 Step 2's allowedFields. */
export const ACCESS_LOG_FIELDS = [
  'date',
  'time',
  'x-edge-location',
  'x-edge-request-id',
  'x-host-header',
  'cs-method',
  'cs-uri-stem',
  'sc-status',
  'sc-bytes',
  'cs-bytes',
  'time-taken',
  'time-to-first-byte',
  'x-edge-result-type',
  'x-edge-response-result-type',
  'x-edge-detailed-result-type',
  'cs-protocol',
  'cs-protocol-version',
  'ssl-protocol',
  'sc-content-type',
  'cache-behavior-path-pattern',
  'c-country',
] as const;
export interface SiteAccessLogsProps {
  distribution: Distribution;
  retentionDays: number;
}
/** Bucket at `<parent>/Logs/Bucket`, so its logical ID starts `SiteLogsBucket`. */
export class SiteAccessLogs extends Construct {
  readonly bucket: Bucket;
}
```

`PortfolioConfig.accessLogs: { retentionDays: number }` (default `{ retentionDays: 30 }`).

- [ ] **Step 1: Write failing tests**
  - Change `'keeps every bucket private, encrypted, versioned and SSL-only'` to cover the site and messages buckets by logical-ID prefix. Add `it('keeps access logs private, unversioned and expiring')`: the bucket with logical ID starting `SiteLogsBucket` has the public access block, SSE `AES256`, `OwnershipControls` `BucketOwnerEnforced`, no `VersioningConfiguration`, and lifecycle rules `ExpirationInDays: 30` and `AbortIncompleteMultipartUpload.DaysAfterInitiation: 1`. Its `DeletionPolicy` is `Retain`. The bucket policy contains the SSL deny.
  - `it('lets only this distribution's log delivery write under AWSLogs/')`: the log bucket policy has an allow for `Service: 'delivery.logs.amazonaws.com'`, `s3:PutObject` on `<bucket arn>/AWSLogs/123456789012/*`, with `StringEquals` `s3:x-amz-acl: bucket-owner-full-control` and `aws:SourceAccount: '123456789012'`, and `ArnLike aws:SourceArn` = the delivery source's `Arn` (`Fn::GetAtt`). Plus `s3:GetBucketAcl` and `s3:ListBucket` on the bucket ARN, with the same source conditions (D4). Match ARNs as synthesized (partition literals are on: `arn:aws` joins), never a hard-coded `${AWS::Partition}`.
  - `it('delivers standard logs v2 with the privacy-minimal field set')`: `AWS::Logs::DeliverySource` `{ Name: 'TestStack-site-access', LogType: 'ACCESS_LOGS', ResourceArn: <the distribution's ARN, built from its Ref> }`. `AWS::Logs::DeliveryDestination` `{ Name: 'TestStack-site-access-s3', OutputFormat: 'json', DestinationResourceArn: <bucket GetAtt Arn> }`. `AWS::Logs::Delivery` with `RecordFields` deep-equal to `ACCESS_LOG_FIELDS`, `S3SuffixPath: '{DistributionId}/{yyyy}/{MM}/{dd}/{HH}'` and `DependsOn` including the source, the destination and the bucket policy. Assert that none of the Global Constraints' excluded fields appears.
  - `it('never uses legacy standard logging')`: the distribution config has no `Logging` key.
  - `loadConfig`: `accessLogs.retentionDays` defaults to 30; throws outside 1-365 or for non-integers.
  - Named-resources test: under the validation stack id, the source and destination names are exactly `PortfolioSecurityValidationStack-site-access` and `…-site-access-s3` (fixed names, no hash, ≤ 60 characters), since renaming the source forces a replacement (Review Focus 3).
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/infra test`.
- [ ] **Step 3: Implement.** Build the bucket as decided. `addToResourcePolicy` for the two statements. Use `CfnDeliverySource`, `CfnDeliveryDestination` and `CfnDelivery` (`deliverySourceName: source.name`, `deliveryDestinationArn: destination.attrArn`), then `delivery.addDependency(source)`, `delivery.addDependency(destination)` and `destination.node.addDependency(bucket.policy!)`. Throw if the stack region isn't `us-east-1` (v2 for CloudFront is configured there). Comment on the field list: why each excluded field is excluded (L-01), and that no field holds request bodies. Comment on the source: one per distribution, never rename it.
- [ ] **Step 4: Run and see them pass**, then `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`.
- [ ] **Step 5: Commit** `feat(infra): deliver privacy-minimal CloudFront access logs to an expiring bucket`.

### Task 7: `PortfolioToolkit` allows the new resources

**Files:**

- Create: `infra/bootstrap/portfolio-site-edge-policy.json`
- Modify: `infra/bootstrap/toolkit.mjs` (parameters `ResponseHeadersPolicyId: stringParameter(idPattern)` and `LogsBucketPattern: stringParameter('[a-z0-9][a-z0-9-]+-sitelogsbucket[a-z0-9*-]+')`, both without defaults; append `ResponseHeadersPolicyId` as the **last** entry of `scopedResourceIds`; load the new policy and add resource `SiteEdgeProvisioningPolicy`)
- Modify: `infra/bootstrap/portfolio-execution-policy.json` (only `ApplicationBuckets` gains `arn:${AWS::Partition}:s3:::${LogsBucketPattern}`, as its **last** resource; the B2 guard relies on both positions)
- Modify: `infra/bootstrap/README.md` (parameter table; the managed-policy paragraph)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Consumes: Task 0 Step 1 (authoritative actions), and the names from Global Constraints.
- Produces: `SiteEdgeProvisioningPolicy` (`AWS::IAM::ManagedPolicy`, `ManagedPolicyName: portfolio-${Qualifier}-site-edge-${AWS::Region}`, `Roles: [CloudFormationExecutionRole]`) with these Sids, adjusted to Task 0 Step 1:
  - `SiteHeadersPolicy`: the get/update/delete actions for `AWS::CloudFront::ResponseHeadersPolicy` on `arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:response-headers-policy/${ResponseHeadersPolicyId}`.
  - `CreateSiteHeadersPolicy`: exactly `cloudfront:CreateResponseHeadersPolicy` on `*`.
  - `AllowDistributionLogDelivery`: `cloudfront:AllowVendedLogDeliveryForResource` on `distribution/${DistributionId}` (if Task 0 Step 1 lists it).
  - `SiteAccessLogDelivery`: the delivery handler actions plus `logs:TagResource`, `logs:UntagResource`, `logs:ListTagsForResource` on `delivery-source:${AppStackName}-site-access`, `delivery-destination:${AppStackName}-site-access-s3` and `delivery:*` (delivery IDs are generated, so `delivery:*` is the narrowest form).
  - `DescribeLogDeliveries`: any describe action Task 0 shows needs `Resource: "*"`.

- [ ] **Step 1: Write failing tests**, one per change, in the `ContactConfigurationSet` and mail-domain style (exact sorted actions, exact `Fn::Sub` resources, no `*` in actions):
  - `the site-edge policy is a separate managed policy on the execution role`: type, name, `Roles`, and the exact Sid list above.
  - One test per Sid with its exact actions and resources. `delivery:*` is the only `delivery:*` resource anywhere in the toolkit.
  - In the managed policy, the `*`-resource Sids are exactly `['CreateSiteHeadersPolicy', 'DescribeLogDeliveries']` (or the subset Task 0 justifies). The inline list in `'CloudFront and ACM management is scoped to the ID parameters'` stays `['CreateCloudFrontResources', 'FindLogGroups', 'RequestCertificate']`, and that test gains `SiteHeadersPolicy`'s ARN.
  - `the resolved site-edge policy stays within the managed policy size limit` (≤ 6,144, with the validation-stack values used by the alarm test).
  - New: `the resolved inline application policy stays within IAM's aggregate inline limit` (≤ 10,240 resolved, validation-stack values plus realistic IDs and patterns; today 9,021).
  - `'production resource IDs cannot be wildcards unless explicitly allowed'` covers six IDs, including `ResponseHeadersPolicyId` without a default.
  - `ApplicationBuckets` resources now also include `arn:${AWS::Partition}:s3:::${LogsBucketPattern}`, and its action list is unchanged. `LogsBucketPattern` has no default and its pattern accepts `portfoliostack-sitelogsbucket*` and `portfoliosecurityvalidationstack-sitelogsbucket*`.
  - `WorkloadBoundary` deep-equals its current value. The compact toolkit render stays ≤ 51,200 bytes (27,651 today).
- [ ] **Step 2: Run and see them fail.** Run `pnpm test:tools`. Expected: the new tests fail; the 89 existing ones (plus Task 2 and Task 5 additions) pass.
- [ ] **Step 3: Implement.** README table: add `ResponseHeadersPolicyId` to the ID row (physical ID; `*` only with `AllowWildcardIds=true` for initial creation) and `LogsBucketPattern` to the bucket row. Add a sentence to the managed-policy paragraph for the site-edge policy.
- [ ] **Step 4: Run the gate.** Run `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`. Then render and size-check: `node.exe infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit-review.json"`, `write_inline_toolkit "$TMPDIR/toolkit.json" < "$TMPDIR/toolkit-review.json"`, and confirm the new resource and Sids are present.
- [ ] **Step 5: Commit** `feat(toolkit): allow the site headers policy, the access log bucket and its log delivery`.

### Task 8: Docs, review and PR

**Files:** `README.md`, `ROADMAP.md`, `infra/bootstrap/README.md`, `frontend/index.html` (the comment "A future CSP needs its hash" becomes: "the CSP allows it by hash, derived at synth; changing this script changes the hash and needs a stack release"), `frontend/src/components/seo/PersonJsonLd.tsx` (comment tense).

- [ ] **Step 1: README.** Architecture bullets: the custom response headers policy, access logs and analytics. New `### Security headers and CSP` section after `### Contact origin`: the mode, how the hash is derived, the two analytics allowlists and when they're emitted, the synth guard, `pnpm test:csp` (and the strict-synth check in the release workflow), the B4 local preview recipe, how to enforce and roll back. New `### Access logs and analytics` section after `### Contact retention`: fields kept and excluded and why (L-01), retention, the path `AWSLogs/<account>/CloudFront/<distribution>/<yyyy>/<MM>/<dd>/<HH>/`, the read commands from B8, and Cloudflare Web Analytics (dashboard, token variable, no SRI, what the docs say about data). Repository variables list: add `VITE_CF_ANALYTICS_TOKEN`. Environment variables table: the same, plus `PREVIEW_CSP`. Troubleshooting table: "For the site headers policy and access log delivery, review `portfolio-site-edge-policy.json`". Known coupling (from roadmap #9): changing the inline theme script needs a stack release.
- [ ] **Step 2: infra/bootstrap/README.** "Prepare, freeze and execute": "any of the five IDs is `*`" becomes six, noting that `ResponseHeadersPolicyId=*` with `AllowWildcardIds=true` is the expected state between B2 and B9 of this plan's first release only.
- [ ] **Step 3: ROADMAP.** #14 and #18 → 🔜 with "Report-Only live; enforce after Part C". Phase 2 lines updated (Cloudflare Web Analytics instead of "Plausible/Umami"). In #9, add a coupling bullet: frontend CD must run `curl -sI <site> | node scripts/csp-coverage.mjs frontend/dist -` before uploading, and stop if the live header doesn't cover the new build; the frontend pipeline also needs `VITE_CF_ANALYTICS_TOKEN`.
- [ ] **Step 4: Gate and commit.** Run `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`, then commit `docs: describe the CSP, access logs and analytics`.
- [ ] **Step 5: Review.** Run superpowers:requesting-code-review on the whole branch and fix the findings. A security-focused diff review (differential-review) is recommended, because the change touches IAM and response headers.
- [ ] **Step 6: PR.** Push, open a PR to `main` and wait for CI. The owner merges; the agent never merges.

---

## Part B — Rollout in Report-Only (operator runs, agent verifies)

Freeze and verification are **required**, as in every release. Order: B1 → B2 (toolkit) → B3 (build) → B4 (local preview) → B5 (prepare + gate) → B6 (freeze, verify, execute) → B6a (narrow the toolkit IDs at once) → B7 (reopen) → B8 (verify) → B9 (record).

Shell setup for B2, B6, B6a and B7 (Git Bash, repo root on up-to-date `main`): define the toolkit helpers (`write_inline_toolkit`, `fetch_toolkit_template`, `review_toolkit_change_set`) from [toolkit-hardening Step 2](2026-12-02-toolkit-hardening.md#step-2-operator-read-only-infrastructure-preflight-physical-ids-toolkit-state-standard-template), then:

```sh
# Durable, like the SES release: it holds the toolkit rollback copy. $TMPDIR is usually unset in Git Bash.
WORK="$HOME/portfolio-releases/csp-logging" && mkdir -p "$WORK"
```

### B1: Preconditions

- [ ] Task 0 is complete, the PR is merged, and `gh variable list` shows `VITE_CF_ANALYTICS_TOKEN`.
- [ ] No other release is half-done: toolkit `FreezeAssets=false`, `AllowWildcardIds=false`, no `*` IDs (Task 0 Step 3, repeated now if days have passed).

### B2: Redeploy `PortfolioToolkit` (admin), with the landing guard

- [ ] **[agent]** Write `$WORK/toolkit-guard.mjs`:

```js
// node.exe toolkit-guard.mjs <live-template> <release-template> <toolkit-parameters>
import { readFileSync } from 'node:fs';
const [livePath, releasePath, paramsPath] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const live = read(livePath);
const release = read(releasePath);
const params = Object.fromEntries(read(paramsPath).map((p) => [p.ParameterKey, p.ParameterValue]));
const POLICY = 'SiteEdgeProvisioningPolicy';
const NEW_PARAMETERS = ['LogDeliveryId', 'LogsBucketPattern', 'ResponseHeadersPolicyId']; // sorted, as added() sorts
const IDS = [
  'DistributionId',
  'OriginRequestPolicyId',
  'SiteOacId',
  'ContactOacId',
  'CertificateId',
];
const LOGS_BUCKET = { 'Fn::Sub': 'arn:${AWS::Partition}:s3:::${LogsBucketPattern}' };
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .toSorted()
            .map((k) => [k, canonical(value[k])]),
        )
      : value;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const buckets = (template) =>
  template.Resources.CloudFormationExecutionRole.Properties.Policies.flatMap(
    (policy) => policy.PolicyDocument.Statement,
  ).find((statement) => statement.Sid === 'ApplicationBuckets');
const added = (section) =>
  Object.keys(release[section] ?? {})
    .filter((k) => !Object.hasOwn(live[section] ?? {}, k))
    .toSorted();
const removed = (section) =>
  Object.keys(live[section] ?? {}).filter((k) => !Object.hasOwn(release[section] ?? {}, k));
// The live template with exactly this plan's toolkit change applied must equal the release render.
const expected = structuredClone(live);
expected.Resources[POLICY] = release.Resources[POLICY];
for (const name of NEW_PARAMETERS) expected.Parameters[name] = release.Parameters[name];
// scopedResourceIds order: ResponseHeadersPolicyId, then LogDeliveryId, appended last.
for (const id of ['ResponseHeadersPolicyId', 'LogDeliveryId']) {
  expected.Rules.NarrowResourceIds.Assertions.push(
    release.Rules.NarrowResourceIds.Assertions.find(
      ({ Assert }) => Assert['Fn::Not']?.[0]?.['Fn::Equals']?.[0]?.Ref === id,
    ),
  );
}
buckets(expected).Resource = [...[buckets(live).Resource].flat(), LOGS_BUCKET];
const report = {
  r2Live:
    live.Resources.BootstrapVersion?.Properties?.Value === '34' &&
    Object.hasOwn(live.Parameters, 'AllowWildcardIds') &&
    Boolean(live.Rules?.NarrowResourceIds),
  allowWildcardIds: params.AllowWildcardIds ?? null,
  wildcardIds: IDS.filter((id) => params[id] === '*'),
  freezeAssets: params.FreezeAssets ?? null,
  addedResources: added('Resources'),
  removedResources: removed('Resources'),
  addedParameters: added('Parameters'),
  removedParameters: removed('Parameters'),
  identicalApartFromThisPlan: same(expected, release),
};
console.log(JSON.stringify(report, null, 2));
const stop = (why) => {
  console.error(`STOP: ${why}`);
  process.exit(1);
};
if (!report.r2Live)
  stop('the live toolkit is not R2 (version 34 with AllowWildcardIds and NarrowResourceIds).');
if (report.allowWildcardIds !== 'false' || report.wildcardIds.length > 0) {
  stop('AllowWildcardIds must be false and the five IDs narrowed before this update.');
}
if (report.freezeAssets !== 'false') stop('FreezeAssets must be false.');
if (
  report.addedResources.join() !== POLICY ||
  report.removedResources.length > 0 ||
  report.addedParameters.join() !== NEW_PARAMETERS.join() ||
  report.removedParameters.length > 0
) {
  stop(`the release toolkit must add only ${POLICY} and ${NEW_PARAMETERS.join(', ')}.`);
}
if (!report.identicalApartFromThisPlan) {
  stop(
    'the live toolkit differs from the release render beyond this plan. Diff the files; that change needs its own reviewed rollout.',
  );
}
console.log(
  'PASS: the release adds only the site-edge policy, its three parameters, two rule assertions and the log bucket ARN.',
);
```

- [ ] **[operator]** From the release commit, render the compact release template, save the compact live template (also the rollback copy) and the live parameters, and run the guard:

```sh
node.exe infra/bootstrap/toolkit.mjs "$WORK/toolkit-review.json"
write_inline_toolkit "$WORK/toolkit.json" < "$WORK/toolkit-review.json"
fetch_toolkit_template "$WORK/toolkit-live.json"
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query "Stacks[0].Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']" --output json > "$WORK/toolkit-params.json"
node.exe "$WORK/toolkit-guard.mjs" "$WORK/toolkit-live.json" "$WORK/toolkit.json" "$WORK/toolkit-params.json"; echo "exit=$?"
```

**Gate G1 (agent):** pass only on `PASS` with `exit=0`. On `STOP`, don't deploy (error protocol › Toolkit update rejected).

- [ ] **[operator]** Create the toolkit change set without executing it, then review it:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$WORK/toolkit.json" \
  --parameter-overrides AllowWildcardIds=true 'ResponseHeadersPolicyId=*' 'LogDeliveryId=*' 'LogsBucketPattern=portfoliostack-sitelogsbucket*' \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1
read -r -p 'Paste the new toolkit change-set ARN: ' toolkit_change_set_arn
review_toolkit_change_set "$toolkit_change_set_arn"
```

- [ ] **[agent]** Pass only if:
  - the deploy printed a new change-set ARN;
  - `Params` equal `toolkit-params.json` except `AllowWildcardIds=true`, plus `ResponseHeadersPolicyId=*`, `LogDeliveryId=*` and `LogsBucketPattern=portfoliostack-sitelogsbucket*` (the five IDs, the DKIM tokens and `FreezeAssets=false` unchanged);
  - `Changes` is exactly `Add` `SiteEdgeProvisioningPolicy` `AWS::IAM::ManagedPolicy` and `Modify` `CloudFormationExecutionRole` `AWS::IAM::Role` with `Replacement: False` (the `ApplicationBuckets` ARN).

  Otherwise: `aws cloudformation delete-change-set --change-set-name "$toolkit_change_set_arn" --profile admin --region us-east-1`, and stop.

- [ ] **[operator]** Execute only the reviewed ARN, then check:

```sh
aws cloudformation execute-change-set --change-set-name "$toolkit_change_set_arn" --profile admin --region us-east-1
aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit --profile admin --region us-east-1
aws iam list-attached-role-policies --role-name "cdk-portfolio-cfn-exec-role-$(aws sts get-caller-identity --profile admin --query Account --output text)-us-east-1" \
  --profile admin --query 'AttachedPolicies[].PolicyName'
```

Expected: the attached list contains `portfolio-portfolio-site-edge-us-east-1` beside the alarms and mail-domain policies. Rollback: deploy `"$WORK/toolkit-live.json"` on the same reviewed path with `AllowWildcardIds=false`.

### B3: Build the release

- [ ] README › Releasing step 1 (`gh workflow run deploy.yml --ref main -f target=production -f expire-messages=true` and the following lines). Record `run_id`, `commit`, `assembly_sha256` and `release_dir`. The workflow's strict-synth coverage step must have passed.
- [ ] **Agent:** in the downloaded assembly, `grep -o 'Content-Security-Policy-Report-Only' "$release_dir"/assembly/PortfolioStack.template.json | head -1` prints a match, and the template's CSP lists `https://static.cloudflareinsights.com` in `script-src` and `https://cloudflareinsights.com` in `connect-src`.

### B4: Local enforcing preview (operator browser, no AWS)

This catches violations before any AWS change, under the **stricter** enforcing header.

- [ ] Agent builds as production and prints the policy:

```sh
VITE_SITE_URL=https://iwamototech.ca VITE_CF_ANALYTICS_TOKEN='<token>' \
  env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check
node scripts/csp-coverage.mjs frontend/dist infra/cdk.check.out --print
```

The printed value is the Report-Only form (no `upgrade-insecure-requests`), which suits the plain-HTTP preview; sent as `Content-Security-Policy` it is enforced.

- [ ] Operator: `PREVIEW_CSP="<printed value>" pnpm --filter @portfolio/frontend preview`. Open each URL in a fresh profile with no extensions and DevTools › Console and Network open: `/about/`, `/experience/`, `/projects/`, `/contact/` and an unknown path. If preview serves the shell for a clean URL, use `/about/index.html`. On each page, toggle the theme, reload with dark stored, and open a carousel lightbox. On `/contact/`, submit the form once (expected: an error state, since there's no backend in preview; the request itself must not be blocked). Switch to another tab and back once per page (the beacon reports when the page is first hidden). Paste the full console text and the Network rows for `beacon.min.js` and `/cdn-cgi/rum`.
- [ ] **Agent:** zero `Refused to …` lines. `beacon.min.js` loads (200) from `static.cloudflareinsights.com`. A `POST https://cloudflareinsights.com/cdn-cgi/rum` from `localhost` may be rejected or ignored by Cloudflare (hostname not under the site, Decision 3); a non-2xx status is acceptable here, a `Refused to connect` line isn't.

### B5: Prepare and review (prepare/execute profiles)

- [ ] README › Releasing step 2. Record `change_set_arn`.
- [ ] Inspect:

```sh
aws cloudformation describe-change-set --change-set-name "$change_set_arn" --profile portfolio-execute --region us-east-1 --output table \
  --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]'
```

**Gate G2 (agent, before freeze and execution).** Go only if:

- `Add`: `AWS::CloudFront::ResponseHeadersPolicy`, `AWS::S3::Bucket` (`SiteLogsBucket…`), `AWS::S3::BucketPolicy` (`SiteLogsBucketPolicy…`), `AWS::Logs::DeliverySource`, `AWS::Logs::DeliveryDestination`, `AWS::Logs::Delivery`.
- `Modify` with `Replacement: False`: `AWS::CloudFront::Distribution`, the `Custom::CDKBucketDeployment` resources (site files changed), and their Lambda/layer if the CDK asset hashes changed.
- Also allowed (seen in the first release): `Modify` of the four `Alias…` `AWS::Route53::RecordSet` rows whose only detail is `ResourceAttribute` / `SiteDistribution….DomainName` / `Dynamic` / `RequiresRecreation: Never` (they read the modified distribution's domain name; check their template entries are unchanged), and `Modify` `CDKMetadata` (`Analytics` only).
- No `Remove`, no `Replacement: True`, no `AWS::IAM::*` or `AWS::SES::*` change, and `release:prepare` didn't exit 2.

Extra or unexplained rows: stop and run the error protocol.

### B6: Freeze, verify and execute

- [ ] README › Releasing step 3 with [infra/bootstrap/README › Prepare, freeze and execute](../../../infra/bootstrap/README.md#prepare-freeze-and-execute): `fetch_toolkit_template "$WORK/toolkit-freeze.json"`, deploy it with `FreezeAssets=true` as the sole override and `--no-execute-changeset`, `review_toolkit_change_set` (only `FreezeAssets` changes; `AllowWildcardIds=true`, `ResponseHeadersPolicyId=*` and `LogDeliveryId=*` stay from B2, which is expected for this first release only), execute, wait. Then `AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"`. Expected: `Verified …`, exit 0. Anything else: don't execute.
- [ ] README › Releasing step 3: describe (it must match B5), execute the recorded ARN only, and wait.
- [ ] Step-specific known failures (classify with the protocol):
  - `… not authorized to perform: logs:CreateDelivery` / `logs:PutDeliverySource` / `logs:TagResource` / `cloudfront:AllowVendedLogDeliveryForResource`: Task 7 gap. Add with a test, repeat B2 (the guard then also allows the corrected policy), then prepare a new change set (B5).
  - `This ResourceId has already been used in another Delivery Source`: Review Focus 3.
  - S3 ACL errors: the v1 path was used by mistake (protocol table).
  - Response headers policy rejected: see the protocol table (the Report-Only custom header case is D5's decision point).
  - `AlreadyExists` for `<stack>-site-headers`: a policy with that name exists in the account (names are account-wide). Find it with `aws cloudfront list-response-headers-policies --type custom --profile admin`, and stop for a decision.

### B6a: Close the wildcard window (right after B6)

The first release needs `ResponseHeadersPolicyId=*` and `LogDeliveryId=*` only while CloudFormation creates the headers policy and the delivery, or rolls them back. None of B7, B8 or the cost check needs them (review L-F2).

- [ ] **[agent]** Precondition: `aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 --query 'Stacks[0].StackStatus'` is `UPDATE_COMPLETE`. If the stack is still updating, wait. Any other status: go to "First rollout failed or stalled" below.
- [ ] **[operator]** As soon as B6's `wait stack-update-complete` returns, narrow `ResponseHeadersPolicyId` (D1) and `LogDeliveryId` (review M-01). `FreezeAssets` stays `true` here, and B7 reopens it.

```sh
rhp=$(aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output text \
  --query "StackResources[?ResourceType=='AWS::CloudFront::ResponseHeadersPolicy'].PhysicalResourceId | [0]")
aws cloudfront get-response-headers-policy --id "$rhp" --profile admin \
  --query 'ResponseHeadersPolicy.ResponseHeadersPolicyConfig.Name' --output text   # PortfolioStack-site-headers
delivery=$(aws logs describe-deliveries --region us-east-1 --profile admin --output text \
  --query "deliveries[?deliverySourceName=='PortfolioStack-site-access'].id | [0]")
aws logs describe-deliveries --region us-east-1 --profile admin \
  --query "length(deliveries[?deliverySourceName=='PortfolioStack-site-access'])"   # 1
echo "rhp=$rhp delivery=$delivery"
fetch_toolkit_template "$WORK/toolkit-narrow.json"
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$WORK/toolkit-narrow.json" \
  --parameter-overrides "ResponseHeadersPolicyId=$rhp" "LogDeliveryId=$delivery" AllowWildcardIds=false \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1
read -r -p 'Paste the new toolkit change-set ARN: ' toolkit_change_set_arn
review_toolkit_change_set "$toolkit_change_set_arn"
```

- [ ] **[agent]** Pass only if there is exactly one delivery for the source, both printed IDs match `[A-Za-z0-9-]+`, `Params` change only `ResponseHeadersPolicyId` and `LogDeliveryId` (to the printed IDs) and `AllowWildcardIds` (to `false`), and `Changes` is exactly `Modify` `SiteEdgeProvisioningPolicy`. Then the operator executes the reviewed ARN and waits, as in B2. Only after this does B8 start, so the wildcard window covers just the B6 execute and its possible rollback.

- [ ] **First rollout failed or stalled.** Keep the wildcard window open while CloudFormation may still need to delete the new resources.
  - **`UPDATE_ROLLBACK_IN_PROGRESS`:** wait for it to finish.
  - **`UPDATE_ROLLBACK_COMPLETE`:** the headers policy and the delivery are gone, and the retained log bucket stays. Confirm with `aws logs describe-deliveries` (no `PortfolioStack-site-access` delivery) and `list-response-headers-policies --type custom` (no `PortfolioStack-site-headers`). Then restore the pre-B2 toolkit on the reviewed path: deploy `"$WORK/toolkit-live.json"` (B2's rollback copy) with `AllowWildcardIds=false` and `FreezeAssets=false` (B7's reopen in the same update; nothing is publishing). The change set must be exactly `Remove` `SiteEdgeProvisioningPolicy` and `Modify` `CloudFormationExecutionRole` (the `ApplicationBuckets` ARN), and the three new parameters disappear. Record the retained bucket's name: a retry reuses the pattern, and an empty bucket can be deleted with the admin profile.
  - **`UPDATE_ROLLBACK_FAILED`:** stop with the wildcard window open, and record it. The owner decides how to continue the rollback.
  - **Stalled:** if B6 can't execute in the same session (G2 failed, verification refused, or the operator stops), restore the pre-B2 toolkit the same way before ending the session. Never leave the wildcard IDs in place overnight.

### B7: Reopen publication

- [ ] After B8's header and site checks pass: `fetch_toolkit_template "$WORK/toolkit-reopen.json"`, deploy with `FreezeAssets=false` as the sole override on the reviewed path, review (only `FreezeAssets` changes), execute.

### B8: Verify

- [ ] **Agent (no credentials): headers.**

```sh
for p in /about /experience /projects /contact /assets/resume.pdf /static/does-not-exist.js; do
  echo "== $p"; curl -sI "https://iwamototech.ca$p" | grep -iE '^(content-security-policy|x-frame-options|x-xss-protection|strict-transport-security|referrer-policy|x-content-type-options)'
done
curl -sI https://iwamototech.ca/about | node.exe scripts/csp-coverage.mjs frontend/dist -   # node.exe: the Git Bash node wrapper can't read a pipe
curl -s https://iwamototech.ca/about/ | grep -o '<script type="module" src="https://static.cloudflareinsights.com[^>]*>'
curl -s https://iwamototech.ca/contact/ | grep -c cloudflareinsights   # 0: Contact is untracked (review M-02)
```

Expected: `content-security-policy-report-only` with the B3 template value on every path; `x-frame-options: DENY`; `x-xss-protection: 0`; the other three unchanged from Task 0 Step 5; the coverage check exits 0 against a `frontend/dist` built from the released commit with the production token; and the live page carries the beacon tag with the recorded token. CloudFront applies response headers at the edge, so no invalidation is needed. Stale HTML is covered by the shell deployment's `/*` invalidation.

- [ ] **Operator: live browser checks.** Repeat B4's routine on `https://iwamototech.ca` and once on `https://www.iwamototech.ca/about` (all routes, both themes, theme reload, lightbox, a tab switch per page), with one real contact submission. Use a profile without ad or tracker blockers. Paste the console text from each page, and the Network rows for `beacon.min.js` and `POST https://cloudflareinsights.com/cdn-cgi/rum` (URL and status).
- [ ] **Agent:** zero `[Report Only] Refused …` lines. `beacon.min.js` loads from `static.cloudflareinsights.com` (200), and at least one `POST https://cloudflareinsights.com/cdn-cgi/rum` succeeds (2xx). If the beacon posts anywhere else, add that origin to `connectOrigins` and release again; the Report-Only phase is for exactly this.
- [ ] **Operator: Cloudflare dashboard.** Web Analytics › `iwamototech.ca` shows the visits (apex and `www`) within a few minutes. Paste a screenshot or the visit count.
- [ ] **[agent]** Before the logs step, write `$WORK/log-screen.mjs` (review L-01: raw rows never leave the operator's machine). It reads every downloaded object under a folder (gunzipping `.gz`), parses each line as JSON and prints only counts:
  - `objects`, `lines`, `unparsable`;
  - `keySetMismatches`: lines whose key set isn't exactly `ACCESS_LOG_FIELDS` (copied from `infra/lib/constructs/access-logs.ts` at the release commit);
  - `excludedPresent`: per excluded field (Global Constraints), the number of lines that have it;
  - `ipv4` / `ipv6` / `at`: per field, the number of values that match `/\b\d{1,3}(\.\d{1,3}){3}\b/`, a value with `::` or three or more colon-separated hex groups (skipping `time`), or `@`;
  - `contactPosts`: lines with `cs-method` `POST` and `cs-uri-stem` `/api/contact`, and how many of them have a key set other than `ACCESS_LOG_FIELDS`;
  - `keyPrefixes`: the distinct first four key segments, with the account and distribution IDs replaced by `<account>` and `<distribution>`.

  No value is ever printed. It exits non-zero without printing when it gets fewer than three arguments, an account that isn't 12 digits or an empty distribution ID, and, before printing, it checks its own summary: if the text contains the account ID, the distribution ID or any IP or email pattern, it prints only `STOP: redaction failed` and exits 1. Test it on a synthetic folder first: one clean line, one with `c-ip`, one with an IP in `cs-uri-stem`, a key prefix carrying a fake account and distribution ID, and a run with a missing argument.

- [ ] **Operator: logs.** Delivery can take several minutes, and AWS says it is reliable about four hours after enablement, so retry after 15 minutes, 60 minutes and 4 hours before calling it a failure.

```sh
log_bucket=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='AccessLogBucketName'].OutputValue" --output text)
aws logs describe-deliveries --region us-east-1 --profile admin \
  --query "deliveries[?deliverySourceName=='PortfolioStack-site-access'].{id:id,source:deliverySourceName,fields:recordFields}"
account=$(aws sts get-caller-identity --profile admin --query Account --output text)
dist=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='DistributionId'].OutputValue" --output text)
echo "dist=$dist log_bucket=$log_bucket"   # the account ID is not printed
if [[ "$account" =~ ^[0-9]{12}$ && "$dist" =~ ^E[A-Z0-9]+$ && "$log_bucket" == portfoliostack-sitelogsbucket* ]]; then
  mkdir -p "$WORK/logs" &&
    aws s3 cp "s3://$log_bucket/" "$WORK/logs/" --recursive --profile admin --only-show-errors &&
    node.exe "$WORK/log-screen.mjs" "$WORK/logs" "$account" "$dist"
  echo "screen_exit=$?"
  rm -rf "$WORK/logs"   # the bucket is the only copy; it expires after 30 days
else
  echo 'STOP: a lookup failed; nothing was downloaded.'
fi
aws s3api get-bucket-policy --bucket "$log_bucket" --profile admin --query Policy --output text
```

Paste the delivery query, the screening JSON with `screen_exit=0`, and the bucket policy, never raw log lines. If a count is non-zero, inspect that object locally and report only the field name and the shape of the value (for example "an IPv4 address in `cs-uri-stem` from a scanner"), not the value.

- [ ] **Agent: check the screening output.** Pass only if `lines` > 0, `unparsable`, `keySetMismatches` and every `excludedPresent` count are 0, and `contactPosts` ≥ 1 with no mismatch (the contact submission is logged as a size only, since no field holds a body). Non-zero `ipv4`/`ipv6`/`at` counts in `cs-uri-stem` can come from scanner paths: accept them if the operator's local look confirms that, and record it. Non-zero counts in any other field: stop. `keyPrefixes` is what the README's access-log path states (correct it if not). The delivery's `recordFields` equal `ACCESS_LOG_FIELDS`. The live bucket policy matches the template's two statements plus the SSL deny, with **no** extra service-appended statement (Review Focus 4). If there is one, compare it with the stack's source-account and prefix conditions before copying it into Task 6's statements in a follow-up, so the next release doesn't remove it.
- [ ] **Operator, about a day later: cost.** In Cost Explorer, filter service CloudWatch and look for usage type `*-S3-Egress-Bytes`. Paste it. Expected: $0.00 or cents. This settles the CloudFront vs CloudWatch docs wording (Design decisions › Log delivery).

### B9: Record

- [x] Record the deployed commit, the change-set ARNs (application and toolkit), the headers policy ID and the delivery ID in this plan, and update ROADMAP #14 (Report-Only live) and #18 (✅ after B8).

### Part B evidence (2026-12-04, recorded by the orchestrator)

- **B1:** `VITE_CF_ANALYTICS_TOKEN` set; toolkit `FreezeAssets=false`, `AllowWildcardIds=false`, no `*` IDs.
- **B2:** guard `PASS` / `exit=0` (it was also dry-run offline beforehand: `PASS` for the pre-PR render versus the release render, `STOP` for a tampered one). Release toolkit 31,403 bytes, live 27,651. Change set `…changeSet/awscli-cloudformation-package-deploy-1796415283/7efc306e-…-3dc154154160`: `Params` unchanged apart from `AllowWildcardIds=true`, `ResponseHeadersPolicyId=*`, `LogDeliveryId=*` and `LogsBucketPattern=portfoliostack-sitelogsbucket*`; `Changes` exactly `Add SiteEdgeProvisioningPolicy` and `Modify CloudFormationExecutionRole` (`Replacement: False`). Executed, `toolkit_wait=0`; the execution role has the alarms, site-edge and mail-domain policies attached.
- **B3:** run `47417222734`, commit `74971f415180585b478d3ebf7fd45cdc156ebaa8`, assembly SHA-256 `489b000344d071e67409d9a8ed31ecfa953605012256c6ae3476181050527331`. The template is at `assembly/PortfolioStack.template.json` (B3's grep path corrected): Report-Only CSP with `script-src 'self' 'sha256-Hr/9KBqLZ1OnEiB8VibKTTu0VJ4uDP3kl53QcyXfs3w=' https://static.cloudflareinsights.com` and `connect-src 'self' https://cloudflareinsights.com`.
- **B4:** the agent built with the production token (`turbo run build synth:check`; `pnpm check` in the main checkout failed on Prettier scanning `.claude/worktrees/`, now ignored); CSP identical to the release template; beacon in the shell and About, absent from Contact. Operator preview: no `Refused to …` line; `cdn-cgi/rum` failed CORS from `localhost` (expected, Decision 3). **Defect found:** `vite preview` serves the shell for `/contact`, so the isolation guard reloaded forever. `/contact/` rendered the form, and its submission failed at the preview proxy (no backend), not at the CSP. Production routes `/contact` to `contact/index.html` (`ROUTES` in the viewer function), so it wasn't affected. Fixed in the follow-up (loop breaker, preview routing).
- **B5:** `release:prepare` first failed with `SignatureDoesNotMatch` on `sts get-caller-identity` using `aws configure export-credentials` output (AWS CLI 2.34.9 on Windows; the output contains CRs, but stripping them didn't help). It ran with `AWS_PROFILE=portfolio-prepare`, and the README now says so. Change set `…changeSet/portfolio-74971f415180-47417222734-65e9f83a/99a28f3d-…-6ca1b0839d7b`, 14 rows. G2 passed: the six `Add` rows; `Modify` of the distribution (`False`) and both `CDKBucketDeployment`s; plus the four alias records (`ResourceAttribute` on `SiteDistribution390DED28.DomainName`, `Dynamic`, `Never`; template entries byte-identical to run `47267575938`) and `CDKMetadata` (`Analytics`), now allowed in G2.
- **B6:** freeze change set: only `FreezeAssets=true`, `Modify StagingBucketPolicy`. `release:verify`: "Verified 6 frozen objects … and 6 change-set asset references", exit 0. App change set executed, `app_wait=0`, `UPDATE_COMPLETE`.
- **B6a:** headers policy `d2915ec2-ea90-4f3a-a823-13579a11b9b3` (`PortfolioStack-site-headers`), delivery `LBsv7bTHzZcyauFo` (exactly one). Narrowing change set: only those two IDs and `AllowWildcardIds=false`, `Modify SiteEdgeProvisioningPolicy`. Executed, `narrow_wait=0`, before any B8 step.
- **B8 headers and site:** all six paths (including `/assets/resume.pdf` and the 403 for a missing static file) send the Report-Only CSP, `X-Frame-Options: DENY` and `X-XSS-Protection: 0`; Referrer-Policy, HSTS and nosniff are unchanged from Task 0 Step 5. The live CSP is byte-identical to B4's. Coverage check exit 0 (run by the agent, because the operator's Git Bash `node` wrapper couldn't read the pipe). The beacon is on About with the recorded token and absent from Contact. `/` returned `200 …/about`; the function URL returned `403`.
- **B7:** reopen change set: only `FreezeAssets=false`, `Modify StagingBucketPolicy`; `reopen_wait=0`.
- **B8 browser:** `beacon.min.js` `200` from `static.cloudflareinsights.com` (also on `www`); the Cloudflare dashboard shows the visits; one contact message produced exactly one email. **Violation:** on every page, `'unsafe-eval'` is reported from the main bundle. The cause is Zod 4's `allowsEval` probe (`Function("")`), which runs in the `ZodObject` constructor when the shared contact schema is evaluated. It's harmless in Report-Only, and Zod catches the error when enforced, but G3 needs zero violations. Fixed in the follow-up (`z.config({ jitless: true })` in `@portfolio/shared`).
- **B8 logs:** delivery `LBsv7bTHzZcyauFo` with exactly the 21 `ACCESS_LOG_FIELDS`. Screening (local, `screen_exit=0`): 2 objects, 41 lines, 0 unparsable, 0 key-set mismatches, every excluded field 0, no IPv4/IPv6/`@` values, 1 contact POST with no mismatch, key prefix `AWSLogs/<account>/CloudFront/<distribution>`. The live bucket policy is exactly the stack's three statements (SSL deny, `PutObject` on `AWSLogs/<account>/*`, `GetBucketAcl`/`ListBucket`), with no service-appended statement.
- **Pending:** the cost check (`*-S3-Egress-Bytes`, about a day later).

### Follow-up release (2026-12-04, recorded by the orchestrator)

PR #16 (Zod `jitless`, the contact reload guard, prepare via `AWS_PROFILE`), released as a normal release with no toolkit change beyond the freeze and reopen.

- **Precondition:** toolkit `UPDATE_COMPLETE`, `FreezeAssets=false`, `AllowWildcardIds=false`, `ResponseHeadersPolicyId` and `LogDeliveryId` narrowed.
- **Build:** run `47429787494`, commit `d1878393db116739f20f8a4e54cec511f6bb1deb`, assembly SHA-256 `111e50489e957f7ebe5fc75790ba5713b514a73e61367e641ad1a50d8f9c2977`.
- **Prepare:** `AWS_PROFILE=portfolio-prepare pnpm release:prepare …` worked (`prepare_exit=0`). CDK's "could not be used to assume … prepare role … Proceeding anyway" is harmless, because the session already is that role.
- **Change set:** `…changeSet/portfolio-d1878393db11-47429787494-c9861005/b6d7b9af-…-6e589c62dfdf`, 11 rows. The template diff against run `47417222734` has three resources: `ContactFunction` (`Code` and its asset `Metadata`) and both `CDKBucketDeployment`s (`SourceObjectKeys`). Every other row is a `ResourceAttribute` / `Dynamic` re-evaluation along the chain function `Arn` → function URL and both `Lambda::Permission`s (`RequiresRecreation: Always` only if the unqualified ARN changed, which a code update doesn't do) → `FunctionUrl` → distribution `DistributionConfig` → `DomainName` → the four alias records. G2 passed on that evidence. **For future releases:** any contact-function code change produces this 11-row shape.
- **Freeze, verify, execute:** freeze change set only `FreezeAssets=true` / `Modify StagingBucketPolicy`; "Verified 6 frozen objects … and 6 change-set asset references", exit 0; `app_wait=0`, `UPDATE_COMPLETE`.
- **Checks:** all six paths send the unchanged Report-Only CSP, `DENY` and `X-XSS-Protection: 0`. The live CSP covers a local production build of `d187839`, and is byte-identical to the first release's. The beacon is on About and absent from Contact, `/contact?isolated=1` serves the contact page, `/` returns `200 …/about`, and the function URL returns `403`.
- **Reopen:** only `FreezeAssets=false` / `Modify StagingBucketPolicy`; `reopen_wait=0`.
- **Browser (hard reload, every page and `www`):** **no console output at all**, so the Zod violation is gone. One contact message produced exactly one email (the updated Lambda works).
- **Part C soak:** starts 2026-12-04 with this release. G3 can be evaluated on or after **2026-12-11**, if no release in between changes the inline script, an external origin or inline styles.

### Soak recheck (2026-12-08, recorded by the orchestrator)

The Node 26 release (run `48126116706`, commit `3b39622`) landed inside the soak, so G3 condition 2
needed the B8 browser checks again.

- **Release checks:** that run's `pnpm check` (including `pnpm test:csp`) and strict-synth coverage
  step both passed, and it's the only release since `d1878393`.
- **Frontend changes since `d1878393`:** only `dc14c88` (B3: GitHub profile and source links, plain
  `href`s). No inline script, external resource origin or inline style. It isn't live yet; the
  enforcing release ships it.
- **Live header:** `Content-Security-Policy-Report-Only` with the unchanged policy, no enforcing
  header. It covers a local production build of `main` (`csp-coverage` exit 0).
- **Operator browser (every route and `www`):** no console output on any page, `beacon.min.js`
  `200`, and one contact message produced exactly one email.

**Gate G3: go (2026-12-08, operator).** Conditions 2–5 hold: the recheck above, both release
checks, no frontend change touching the policy, and B6a's physical IDs with
`AllowWildcardIds=false` (confirmed again in the publication plan's F3 change set). Condition 1 was
waived by the operator (Q5 amendment). C1 follows on this branch.

---

## Part C — Enforce the CSP

- [x] **Gate G3 (stop/go before enforcing).** Go only if all of these hold:
  1. Report-Only has been live for 7 days (Q5), counted from the release that contains the Zod `jitless` fix (run `47429787494`, 2026-12-04, so on or after 2026-12-11).
  2. B8's browser checks passed with zero violations, and were repeated after any release in the soak.
  3. Every release since B8 passed `pnpm test:csp` and the release workflow's strict-synth coverage step.
  4. No new inline script, external origin or inline style has landed since B8 (`git log -p <B8 commit>..main -- frontend/index.html frontend/vite.config.ts frontend/src`).
  5. B6a is done: `ResponseHeadersPolicyId` and `LogDeliveryId` are the physical IDs and `AllowWildcardIds=false`.
  6. The operator states "go" in the session.
- [x] **C1 (agent, TDD):** a PR changing `infra/cdk.json` `portfolio.csp.mode` to `"enforce"`. The Task 4 tests already cover both modes; update the `portfolio-app.test.ts` expectation for the real `cdk.json` to `mode: 'enforce'` first and see it fail. Run `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` and commit `feat(infra): enforce the content security policy`. Owner merges.
- [ ] **C2 (operator):** release as in B3 and B5-B7. No toolkit change is needed beyond the freeze and reopen. Gate G2 now expects only `Modify AWS::CloudFront::ResponseHeadersPolicy` (`Replacement: False`) plus BucketDeployment rows if site files changed.
- [x] **C3 (verify):** the agent's `curl -sI` loop shows `content-security-policy:` (enforcing) containing `upgrade-insecure-requests`, and no Report-Only header. The operator repeats the B8 browser checks: zero `Refused …` lines, the theme correct on reload in dark mode, the contact form delivers one email, `beacon.min.js` loads, `POST https://cloudflareinsights.com/cdn-cgi/rum` succeeds, and the Cloudflare dashboard records the visit.
- [ ] **C4 (rollback if C3 fails):** revert C1 (back to Report-Only) and release. Emergency path: protocol › CSP rollback. Then run the protocol on the pasted console output before trying again.

**Result (2026-12-09, recorded by the orchestrator): enforced.** C4 wasn't needed.

- **Build:** run `48361343813`, commit `1c530a7` (PR #38), assembly SHA-256
  `27ba0a28ac3033ad5a4f5b4b55beae1a70c074bc07e01b597d8b667416ef5b4b`. `pnpm check`, the strict synth
  and the coverage step passed.
- **Change set:** `…changeSet/portfolio-1c530a701815-48361343813-fc68b839/…`, 3 rows:
  `Modify SiteHeadersPolicy3220F567` (`Replacement: False`, so `ResponseHeadersPolicyId` stays
  valid) and both `SiteDeploy…CustomResource` (`Conditional`, the usual custom-resource answer; the
  site HTML changed with `dc14c88`).
- **Freeze:** toolkit change set with only `FreezeAssets=true` (every ID physical,
  `AllowWildcardIds=false`), `Modify StagingBucketPolicy` only. `release:verify` printed
  `Verified 6 frozen objects … and 6 change-set asset references`, exit 0. Its output names the
  staging bucket, which contains the account ID, unmasked; that's the publication plan's M-01,
  already blocking I1.
- **Headers:** `/`, `/about/`, `/contact/`, `/assets/resume.pdf`, a missing file (`403`) and
  `www…/about` send the enforcing `Content-Security-Policy` with both Cloudflare origins and
  `upgrade-insecure-requests`, and no Report-Only header. The live header covers a local production
  build of `1c530a7`. `/` returns `200 …/about`; the function URL returns `403`.
- **Operator browser (every route and `www`):** no console output on any page, `beacon.min.js`
  `200`, `POST https://cloudflareinsights.com/cdn-cgi/rum` `204`, and one contact message produced
  exactly one email.
- **Reopened:** toolkit change set with only `FreezeAssets=false`, `Modify StagingBucketPolicy`
  only, `reopen_wait=0`.
- [ ] **C5:** ROADMAP #14 → ✅, recording the enforced commit and change-set ARN.

---

## Interactions with other plans

- **Done since this plan was written** (no coordination left): #10 operational alarms (its `support.ts` test helpers are used here), #11/#12 toolkit hardening (this plan follows R2 for `ResponseHeadersPolicyId`; replacing the headers policy later uses [infra/bootstrap/README › Replacing a CloudFront or ACM resource](../../../infra/bootstrap/README.md#replacing-a-cloudfront-or-acm-resource)), #13 origin migration removal (the `/api/*` behavior keeps the new headers policy), #16 settings-free `pnpm check` (this plan's gate), #17 feature flags (unchanged here), #19 share image (`og:image` is a `<meta>`, no CSP change) and #20 image pipeline (`srcset` variants and the AVIF preload stay same-origin under `/assets/`).
- **#9 Per-component CI/CD:** the CSP hashes and the analytics allowlist emission are computed from `frontend/dist` at synth, just like the routing function's route list. Once frontend CD uploads without a stack release, changing the inline theme script, adding an inline script, or adding or removing the beacon tag needs an infra release first (Report-Only) or together with it. Otherwise enforcing browsers block the new script. The frontend pipeline should run `curl -sI <site> | node scripts/csp-coverage.mjs frontend/dist -` and refuse to upload when it fails, and it needs `VITE_CF_ANALYTICS_TOKEN` (Task 8 adds both to #9). Moving `BucketDeployment` out of the stack doesn't affect `SecurityHeaders` or `SiteAccessLogs`.
- **#21 Lighthouse CI:** Lighthouse reports CSP issues, so it should run against the B4 preview with `PREVIEW_CSP` set.
