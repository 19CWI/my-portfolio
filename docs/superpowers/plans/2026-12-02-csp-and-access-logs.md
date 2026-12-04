# Content-Security-Policy, Access Logs and Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve a Content-Security-Policy tuned for the site (roadmap #14), store privacy-minimal CloudFront access logs in S3 with a lifecycle, and add cookie-free analytics (roadmap #18). The CSP rolls out in Report-Only first and is enforced only after a stop/go gate.

**Architecture:** The CSP is derived from the build at synth time, the same way the routing function already reads its route list from `frontend/dist`. `infra/lib/csp.ts` hashes every inline executable `<script>` in `frontend/dist/**/*.html` (today only the theme bootstrap). It then builds a CSP that allows `'self'`, those hashes and an explicit analytics origin allowlist from `cdk.json`. A new `SecurityHeaders` construct replaces the managed `SecurityHeadersPolicy` on all four behaviors with a custom response headers policy. That policy keeps the managed headers and adds the CSP, as `Content-Security-Policy-Report-Only` or `Content-Security-Policy` depending on `portfolio.csp.mode`. A new `SiteAccessLogs` construct enables CloudFront standard logging **v2** (CloudWatch vended log delivery, no ACLs). Logs go to a private, unversioned, expiring S3 bucket, with an explicit field list that leaves out IP addresses, cookies, query strings, user agents and referrers. An independent post-synth check (`scripts/csp-coverage.mjs`) re-hashes the built HTML and fails `pnpm check` if any inline script hash, external script origin or inline style is not allowed by the synthesized header. Analytics is one external `<script defer>` tag injected at build time from repository variables (Umami Cloud recommended).

**Tech Stack:** AWS CDK `aws-cdk-lib` 2.278 (`aws-cloudfront` `ResponseHeadersPolicy`, `aws-logs` `CfnDeliverySource`/`CfnDeliveryDestination`/`CfnDelivery`, `aws-s3`), Vite 8 (`transformIndexHtml`, `preview.headers`), React 19, Vitest, `node:test`, and hand-written CloudFormation for the toolkit.

**Spec:** [ROADMAP.md › P3 #14 and #18](../../../ROADMAP.md) plus the decisions in "Open questions" and "Design decisions" below. Background: [L-01](../../security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md) (IP and user agent are no longer stored with contact messages; access logs must not quietly bring them back).

## Open questions (operator decides; recommendation first)

Answer these before Task 2 (Q1, Q7), Task 6 (Q2, Q3) and Part C (Q4, Q5). The plan is written for the recommended answers. Steps that change with another answer are marked **(Q<n>)**.

| #   | Question                          | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                         | Alternatives                                                                                                                                                                                                                                                                                                                                                     |
| --- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Analytics provider                | **Umami Cloud, Hobby plan.** $0/month, 100K events/month, 6-month retention, 1 website (umami.is/pricing, checked 2026-12-02). Cookie-free. The tracker is **one** external `<script defer src … data-website-id>` with no inline init, so the CSP needs only its origin. By default it sends to the host it was loaded from (docs.umami.is › Tracker configuration). Supports `data-domains` and `data-do-not-track`. | **Plausible Cloud Starter:** $9/month for 10k pageviews, 30-day trial, EU-hosted, cookie-free. Its current snippet must be read from the dashboard: if it includes an inline init script, that script needs a hash too, and Task 2's attributes change. **Self-hosted Umami:** a server and Postgres to run and patch, which costs more than the site. Rejected. |
| Q2  | Access log retention              | **30 days**, current objects only (the bucket is unversioned, so expiry is final). That's enough to investigate an incident or a 5xx spike. Trends come from analytics, not logs.                                                                                                                                                                                                                                      | 90 days (a quarter of history), or 7 days (minimum useful).                                                                                                                                                                                                                                                                                                      |
| Q3  | Log fields: IP addresses          | **No IP fields at all** (`c-ip`, `x-forwarded-for`, `c-port`, `asn` excluded). Also excluded: `cs(Cookie)`, `cs(User-Agent)`, `cs(Referer)`, `cs-uri-query`, `cs(Host)`, `viewer-*-log-data`. This matches L-01's posture (no IP or user agent stored). WAF rate limiting doesn't need logs. Keep `c-country` (coarse, derived at the edge).                                                                           | Keep `c-ip` with 14-day retention for abuse investigation. Since IPs are personal data, that needs a privacy-notice line and a shorter Q2.                                                                                                                                                                                                                       |
| Q4  | CSP violation reporting endpoint  | **None.** In Report-Only, browsers still log every violation to the console. The site is small and static, and the gate (Part C) uses operator browser checks on every route. A `report-uri`/`report-to` endpoint would mean a new public, unauthenticated write endpoint (Lambda + WAF + storage of visitor-supplied data), which adds the kind of data L-01 removed.                                                 | A `/api/csp-report` Lambda behind the existing WAF limits, or a hosted collector (report-uri.com, Sentry). Either is a separate plan.                                                                                                                                                                                                                            |
| Q5  | Report-Only soak before enforcing | **7 days** in Report-Only, plus the Part B browser checks with zero violations.                                                                                                                                                                                                                                                                                                                                        | Enforce straight after the browser checks (the site has no third-party content besides analytics).                                                                                                                                                                                                                                                               |
| Q6  | Privacy notice                    | Add one sentence to the site later (footer or Contact page): "Cookie-free analytics (Umami). Server logs keep no IP addresses and expire after 30 days." Out of scope here; track it with #19-#21 content work.                                                                                                                                                                                                        | None, since nothing identifying is stored.                                                                                                                                                                                                                                                                                                                       |
| Q7  | Umami Cloud data region           | EU if the signup offers a choice (umami.is: "servers are located in the US and EU"). The region decides the script origin, so paste the exact snippet in Task 0 Step 6.                                                                                                                                                                                                                                                | US.                                                                                                                                                                                                                                                                                                                                                              |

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

## Design decisions

| Decision                | Choice                                                                                                                                                                                                                                                                                                                                                              | Why                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inline theme script     | SHA-256 hash, computed from `frontend/dist` at synth                                                                                                                                                                                                                                                                                                                | Static S3 hosting can't mint per-response nonces. Today's value is `'sha256-Hr/9KBqLZ1OnEiB8VibKTTu0VJ4uDP3kl53QcyXfs3w='` (all five built pages share it; computed 2026-12-02 from a local build). Never hard-code it: it changes whenever `frontend/index.html`'s script changes.                                                                                                   |
| Hash input              | The script element's text with `\r\n` and `\r` normalized to `\n`, UTF-8                                                                                                                                                                                                                                                                                            | Browsers hash the parsed text, and the HTML parser normalizes newlines. `.gitattributes` forces LF, but a CRLF build would otherwise produce a hash the browser never matches.                                                                                                                                                                                                        |
| JSON-LD                 | Not hashed and not allowed                                                                                                                                                                                                                                                                                                                                          | `<script type="application/ld+json">` is a data block, never executed, so `script-src` doesn't apply (as `PersonJsonLd.tsx` already notes). Hashing it would only allow it to run if its type were changed.                                                                                                                                                                           |
| Inline styles           | `style-src 'self'` with **no** `'unsafe-inline'`. `ImageContainer` drops its `style={{ aspectRatio }}`                                                                                                                                                                                                                                                              | The only inline style in the build is `style="aspect-ratio:1"` on `/about` (`ImageContainer.tsx:32`). React sets styles through CSSOM after hydration (which CSP allows), but the prerendered attribute would be blocked, so the headshot would lose its square frame until hydration. Tailwind's `aspect-square`/`aspect-video` classes remove it.                                   |
| Policy (enforcing form) | `default-src 'none'; script-src 'self' <hashes> <analytics>; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' <analytics>; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests`                                                                                                          | From the built output: one module script and one stylesheet under `/static/`; seven self-hosted Inter `woff2` files referenced from that CSS; images and the favicon from `/`, `/assets/`; same-origin `fetch('/api/contact')`; no `data:` URLs in CSS; no iframes, workers or blob URLs. `form-action 'self'` keeps the `<form method="post">` (no action) working before hydration. |
| Report-Only form        | Same, minus `upgrade-insecure-requests`, sent as custom header `Content-Security-Policy-Report-Only`                                                                                                                                                                                                                                                                | Browsers ignore `upgrade-insecure-requests` in Report-Only and print a console warning. Dropping it keeps the gate at "zero console messages". CloudFront's security-headers block only emits the enforcing header, so Report-Only goes in `customHeadersBehavior`.                                                                                                                   |
| Other security headers  | Keep the managed policy's values with `override: true`: `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000`, `X-Content-Type-Options: nosniff`. Change two: `X-Frame-Options: DENY` (was `SAMEORIGIN`; matches `frame-ancestors 'none'`) and `X-XSS-Protection: 0` (was `1; mode=block`; current guidance with a CSP) | One behavior takes one response headers policy, so the custom policy must carry everything the managed one did (AWS docs › managed response headers policies). HSTS stays without `includeSubDomains`/`preload`, which would bind other subdomains.                                                                                                                                   |
| Where the CSP applies   | All four behaviors (`/*`, `/static/*`, `/assets/*`, `/api/*`)                                                                                                                                                                                                                                                                                                       | Same as today's managed policy. Harmless on non-HTML responses.                                                                                                                                                                                                                                                                                                                       |
| Size limit              | Synth throws if the CSP exceeds **1,783** characters                                                                                                                                                                                                                                                                                                                | CloudFront's limit for the CSP value and for a custom header value (CloudFront quotas › headers).                                                                                                                                                                                                                                                                                     |
| Mode switch             | `cdk.json` › `context.portfolio.csp.mode`: `"report-only"` \| `"enforce"`, no env override                                                                                                                                                                                                                                                                          | Enforcing is a reviewed one-line PR plus a release (Part C). No workflow input to flip by mistake.                                                                                                                                                                                                                                                                                    |
| Analytics origin        | `cdk.json` › `context.portfolio.csp.analyticsOrigins` (array of `https://host`). Synth fails if the build contains an external script whose origin isn't listed                                                                                                                                                                                                     | The allowlist is explicit and reviewed. The build can't widen the CSP on its own, and a mismatch fails before any AWS step.                                                                                                                                                                                                                                                           |
| Analytics injection     | Vite build-only plugin `analyticsScript()` adds `<script defer src data-website-id data-domains data-do-not-track="true">` to `index.html` when `VITE_ANALYTICS_SCRIPT_URL` and `VITE_ANALYTICS_WEBSITE_ID` are set. Production releases only                                                                                                                       | Prerender copies the template head, so every page gets it. The dev server, CI and the validation target stay analytics-free. `data-domains` = the `VITE_SITE_URL` host, so preview or cloudfront.net traffic isn't counted.                                                                                                                                                           |
| Log delivery            | Standard logging **v2** to S3: `AWS::Logs::DeliverySource` (`ACCESS_LOGS`) → `DeliveryDestination` (bucket, `json`) → `Delivery` (explicit `RecordFields`)                                                                                                                                                                                                          | v1 (legacy) needs bucket ACLs (`awslogsdelivery` grant), so the bucket can't use `BucketOwnerEnforced`, and v1 has no field selection, so it always logs `c-ip`. v2 has no extra CloudFront charge for S3 delivery (CloudFront › standard logging v2 › Pricing). The CloudWatch Logs guide mentions vended-log egress charges, so B8 checks the bill line.                            |
| Log bucket              | Private, SSE-S3, SSL-only, `BucketOwnerEnforced`, **unversioned**, `RETAIN`, lifecycle: expire after Q2 days, abort incomplete multipart uploads after 1 day                                                                                                                                                                                                        | Expiry must be final, so no noncurrent copies. SSE-KMS would need a customer-managed key (AWS-managed keys make the logs unreadable, per the vended logs S3 guide).                                                                                                                                                                                                                   |
| Bucket policy           | Stack-owned statements for `delivery.logs.amazonaws.com`: `s3:PutObject` on `AWSLogs/<account>/*` and `s3:GetBucketAcl` + `s3:ListBucket` on the bucket, conditioned on `aws:SourceAccount` and `aws:SourceArn` = the delivery source ARN, with `s3:x-amz-acl = bucket-owner-full-control` on the put                                                               | If the policy lacks the statement, the service appends one itself, which a later stack update would overwrite (drift). B8 compares the live policy with the template.                                                                                                                                                                                                                 |
| Request bodies          | Never logged                                                                                                                                                                                                                                                                                                                                                        | No standard-log or v2 field holds a request or response body (CloudFront standard logging reference; the v2 field list). `cs-bytes` records only the size. B8 checks a real sample.                                                                                                                                                                                                   |

## Global Constraints

- New physical names start with `${Stack.of(this).stackName}-`: response headers policy `<stack>-site-headers`, delivery source `<stack>-site-access`, delivery destination `<stack>-site-access-s3`. The log bucket has a generated name matching `<stack lowercased>-sitelogsbucket*` (construct id `LogsBucket` inside `Site`).
- The log field list is exactly `ACCESS_LOG_FIELDS` (Task 6). None of `c-ip`, `x-forwarded-for`, `c-port`, `asn`, `cs(Cookie)`, `cs(User-Agent)`, `cs(Referer)`, `cs-uri-query`, `cs(Host)`, `viewer-request-log-data`, `viewer-response-log-data` ever appears.
- The CSP never contains `'unsafe-inline'`, `'unsafe-eval'`, `'unsafe-hashes'`, `*`, `data:`, `blob:` or `http:`.
- The workload permissions boundary doesn't change. No new resource creates an IAM role.
- Toolkit: no `*` action. `Resource: "*"` only for create/describe calls that IAM can't scope, each in its own Sid with a test (existing pattern: `CreateCloudFrontResources`, `FindLogGroups`).
- New toolkit parameters have defaults, so `aws cloudformation deploy` without `--parameter-overrides` keeps working: `ResponseHeadersPolicyId` (default `*`, narrowed with #11) and `LogsBucketPattern` (default `portfoliostack-sitelogsbucket*`).
- Toolkit redeploy **before** the stack release (Part B). Analytics account and repository variables are set **before** the release build.
- Gate: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check` before every commit. Baselines on `main` (2026-12-02): infra 28 tests, tools 35, frontend 64.

## Review Focus

1. **The browser computes a different hash than synth** (CRLF checkout, BOM, a formatter rewriting the inline script, or `vite build` someday minifying it). The theme script is blocked, so a dark-mode visitor gets a light flash. Covered: newline normalization test (Task 3), the independent post-synth check over the real build (Task 5), the local enforcing preview (B4) and the live console check (B8).
2. **Analytics is configured on one side only**: the script is injected but its origin isn't allowlisted (it's blocked), or events go to a second host. Covered: synth guard (Task 4), coverage check (Task 5), and B8's Network-tab check of where events actually go.
3. **A delivery source already exists for the distribution** (for example, logging enabled once in the console). v2 allows one per distribution, and create fails with "This ResourceId has already been used in another Delivery Source". Covered: Task 0 Step 4 and the B6 known failure.
4. **The log delivery service rewrites the bucket policy, or v2 writes under a different prefix** than `AWSLogs/<account>/`. Logs silently never arrive, or the next release removes the appended statement. Covered: B8 lists objects and diffs the live policy against the template.
5. **Someone later adds an inline `style=` attribute or a new inline script** (a component, a React feature or an SEO tag). Covered: `prerender.test.tsx` asserts no `style` attributes in any prerendered route (Task 1), and the coverage check fails on inline styles and on unhashed inline scripts (Task 5).

---

## Error-resolution protocol (applies to every operator step)

1. **Stop.** Don't retry, don't edit anything in the console, and don't run the next step.
2. **Paste the full output**: the command, its complete stdout/stderr, and for stack failures the README › Releasing failed-events query output. For browser issues, paste the full console text and the URL, theme and action.
3. **The agent classifies it** into one of the classes below and runs superpowers:systematic-debugging (reproduce from evidence, state one hypothesis, find the smallest check that confirms it) **before** proposing any fix. Never blindly retry. A retry is valid only once the cause is known not to persist (for example, IAM propagation after a toolkit update).
4. **Fixes go through code** (test first) and the normal path. Out-of-band console changes are allowed only as the emergency CSP rollback below, and are recorded.

| Class                            | Recognize it by                                                                                                                                                                | Typical cause → fix path                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Toolkit permission               | `cdk-portfolio-cfn-exec-role-… is not authorized to perform: <action> on resource: <arn>`                                                                                      | Task 7 missed an action or scoped the ARN wrongly. Compare `<arn>` with the statement's `Fn::Sub`. Add the action/resource with a test, redeploy the toolkit (B2), prepare a **new** change set. The failed one is spent.                                                                                                                                          |
| Change-set creation failure      | `release:prepare` exits nonzero, or the change set status is `FAILED` with a `StatusReason`                                                                                    | Read `StatusReason`. Template validation errors (for example an invalid `RecordFields` name) are a code fix. "No updates" means the build has no change.                                                                                                                                                                                                           |
| Execute failure / rollback       | `wait stack-update-complete` fails; stack `UPDATE_ROLLBACK_COMPLETE`                                                                                                           | The first `FAILED` event that isn't a cancellation is the cause. The site keeps serving the previous configuration. `UPDATE_ROLLBACK_FAILED`: follow infra/bootstrap/README › Prepare, freeze and execute.                                                                                                                                                         |
| Log bucket ACL / ownership       | `The S3 bucket that you specified for CloudFront logs does not enable ACL access`, `InvalidArgument … ACL`, or `AccessDenied` from `logs:CreateDelivery` mentioning the bucket | Something used **v1** logging (`Distribution.enableLogging`/`logBucket`), which needs ACLs. This plan never sets those. Remove them, don't relax `BucketOwnerEnforced`. For v2: the bucket policy statement or its `aws:SourceArn` doesn't match the delivery source ARN. Compare with the B8 policy dump.                                                         |
| Delivery source conflict         | `This ResourceId has already been used in another Delivery Source in this account`                                                                                             | A console-created v2 source exists (Task 0 Step 4). The operator deletes it (`aws logs delete-delivery-source --name <name>`) after confirming it isn't needed, then prepares again.                                                                                                                                                                               |
| Response headers policy rejected | `InvalidArgument`/`TooLongCSPInResponseHeadersPolicy`/custom header rejected while creating `AWS::CloudFront::ResponseHeadersPolicy`                                           | Value too long (synth guard should have caught it), or CloudFront refuses `Content-Security-Policy-Report-Only` as a custom header name. If the latter: there is no Report-Only path through CloudFront policies, so stop and decide between a viewer-response CloudFront Function adding the header, and enforcing directly after the B4 local enforcing preview. |
| CSP violation (console)          | `Refused to execute inline script …`, `Refused to load the script …`, `Refused to connect to …`, `Refused to apply inline style …` (Report-Only prints `[Report Only]`)        | Map the blocked resource to its directive. Theme script → hash mismatch (Review Focus 1). Analytics → origin missing from `analyticsOrigins` or events going to another host (Review Focus 2). Inline style → a new `style=` (Review Focus 5). Fix in code, never by adding `'unsafe-inline'`.                                                                     |
| Analytics not recording          | No Umami realtime visitor; no request to the analytics origin in the Network tab                                                                                               | Repository variables unset at build (check `<script … data-website-id>` in the live HTML), `data-domains` doesn't match the hostname, an ad blocker, or DNT on (expected: `data-do-not-track`).                                                                                                                                                                    |

**CSP rollback.** CSP problems degrade the site rather than take it down: the prerendered HTML still renders, and the theme fixes itself after hydration. So the normal rollback is a revert PR (Report-Only, or the previous policy), then a release. **Emergency only** (the site is unusable and a release would take too long): the operator, with the admin profile, sets the policy's CSP to Report-Only in the CloudFront console. That's stack drift. Record it and release the revert, which writes the template's value back.

---

## Task 0 (operator and agent, read-only): facts the code depends on

Region `us-east-1`, profile `admin` for every AWS command. Paste each output back.

- [ ] **Step 1 (operator): CloudFormation handler permissions** for the new resource types:

```sh
for t in AWS::CloudFront::ResponseHeadersPolicy AWS::Logs::DeliverySource \
         AWS::Logs::DeliveryDestination AWS::Logs::Delivery; do
  echo "== $t"
  aws cloudformation describe-type --type RESOURCE --type-name "$t" --region us-east-1 \
    --profile admin --query Schema --output text \
    | node -e "const s=JSON.parse(require('fs').readFileSync(0));for(const h of ['create','read','update','delete'])console.log(h, JSON.stringify(s.handlers[h]?.permissions))"
done
```

This is authoritative for Task 7. Leave out `list` handlers, as the SES plan did. Expect `cloudfront:*ResponseHeadersPolicy*` for the first type and `logs:*Delivery*` for the rest. The delivery types may also include `cloudfront:AllowVendedLogDeliveryForResource` and `s3:GetBucketPolicy`/`s3:PutBucketPolicy`.

- [ ] **Step 2 (operator): Allowed log fields and formats for CloudFront v2:**

```sh
aws logs describe-configuration-templates --service cloudfront --delivery-destination-types S3 \
  --region us-east-1 --profile admin --output json
```

The agent checks that every name in `ACCESS_LOG_FIELDS` (Task 6) is in `allowedFields`, that `json` is in `allowedOutputFormats`, and that `{DistributionId}`, `{yyyy}`, `{MM}`, `{dd}` and `{HH}` are in `allowedSuffixPathFields`. If the CLI rejects a flag, paste the error and the output of `aws logs describe-configuration-templates help`. Don't guess flags.

- [ ] **Step 3 (operator): The managed policy being replaced, and the current toolkit parameters:**

```sh
aws cloudfront get-response-headers-policy --id 67f7725c-6f97-4210-82d7-5512b31e9d03 --profile admin \
  --query 'ResponseHeadersPolicy.ResponseHeadersPolicyConfig.SecurityHeadersConfig'
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query "Stacks[0].Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']" --output table
```

The agent checks the first output against the "Other security headers" decision, and that `FreezeAssets` is `false`.

- [ ] **Step 4 (operator): Existing logging on the distribution** (Review Focus 3):

```sh
dist=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='DistributionId'].OutputValue" --output text)
echo "$dist"
aws cloudfront get-distribution-config --id "$dist" --profile admin --query 'DistributionConfig.Logging'
aws logs describe-delivery-sources --region us-east-1 --profile admin \
  --query "deliverySources[?contains(join(',', resourceArns), '$dist')]"
```

Expected: `Logging.Enabled` is `false`, and the source list is `[]`.

- [ ] **Step 5 (agent, no credentials): Live headers today:**

```sh
curl -sI https://iwamototech.ca/about | grep -iE '^(content-security-policy|referrer-policy|strict-transport-security|x-content-type-options|x-frame-options|x-xss-protection)'
```

Expected: the five managed headers and no `content-security-policy*` line. Record them for the B8 comparison.

- [ ] **Step 6 (operator, outside AWS): Analytics account (Q1, Q7).** Sign up for Umami Cloud, add the website `iwamototech.ca`, and paste the tracking snippet it shows. The agent records `VITE_ANALYTICS_SCRIPT_URL` (the `src`), `VITE_ANALYTICS_WEBSITE_ID` (`data-website-id`, a UUID) and the analytics origin, plus the `data-host-url` origin if the snippet has one. Those go into `analyticsOrigins` in Task 4. Then set the repository variables (they aren't secret):

```sh
gh variable set VITE_ANALYTICS_SCRIPT_URL --body '<src from the snippet>'
gh variable set VITE_ANALYTICS_WEBSITE_ID --body '<data-website-id from the snippet>'
gh variable list
```

If Plausible is chosen instead, paste its snippet. If it has an inline script, stop: Task 2 and the hash design need a review.

---

## Part A — Code changes (branch `worktree-csp-logging`)

### Task 1: No inline styles in prerendered pages

**Files:**

- Modify: `frontend/src/components/ui/ImageContainer.tsx`
- Modify: `frontend/src/components/ui/Carousel.tsx:12,90,161`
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

### Task 2: Build-time analytics tag

**Files:**

- Modify: `frontend/vite.config.ts` (export `analyticsScript`; switch to `defineConfig(({ mode }) => …)` with `loadEnv(mode, envDir, 'VITE_')`; add `preview.headers` from `PREVIEW_CSP`)
- Create: `frontend/src/test/analyticsScript.test.ts` (style of `localMedia.test.ts`)
- Modify: `frontend/src/vite-env.d.ts` (declare the two variables)
- Modify: `.github/workflows/deploy.yml:47` (two env lines, production only)
- Modify: `scripts/deploy-workflow.test.mjs`
- Modify: `.env.example` (Frontend section)

**Interfaces:**

- Produces: `analyticsScript(options: { scriptUrl?: string; websiteId?: string; siteUrl?: string }): Plugin`, with `apply: 'build'`. Its `transformIndexHtml` returns `[]` when both values are empty. Otherwise it returns one tag: `{ tag: 'script', attrs: { defer: true, src, 'data-website-id', 'data-domains': <siteUrl host>, 'data-do-not-track': 'true' }, injectTo: 'head' }`. Env vars: `VITE_ANALYTICS_SCRIPT_URL`, `VITE_ANALYTICS_WEBSITE_ID`. Task 4 consumes the origin of `src`.

- [ ] **Step 1: Write failing tests** in `analyticsScript.test.ts`:
  - `it('injects nothing without configuration')`: the hook returns `[]`.
  - `it('injects one deferred Umami tag scoped to the site host')`: `scriptUrl: 'https://cloud.umami.is/script.js'`, `websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409'`, `siteUrl: 'https://iwamototech.ca'`. Expect exactly the tag above, with `data-domains` `iwamototech.ca`.
  - `it('rejects half or unsafe configuration')`: throws `/VITE_ANALYTICS_WEBSITE_ID/` when only the URL is set. Throws `/https/` for `http://…`. Throws for a non-UUID id, and for a URL with credentials or a query string.
  - `it('runs only for builds')`: `plugin.apply === 'build'`.
  - `deploy-workflow.test.mjs`: `test('analytics variables reach production builds only')`. The build env has `VITE_ANALYTICS_SCRIPT_URL: ${{ inputs.target == 'production' && vars.VITE_ANALYTICS_SCRIPT_URL || '' }}`, and the same for `…_WEBSITE_ID`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/frontend test src/test/analyticsScript.test.ts && pnpm test:tools`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the plugin, register it with the loaded env, add `preview: { headers: process.env.PREVIEW_CSP ? { 'Content-Security-Policy': process.env.PREVIEW_CSP } : {} }` (used only by B4), and add the workflow and `.env.example` lines. Comment in the plugin: the origin must be listed in `cdk.json` › `portfolio.csp.analyticsOrigins`, or synth fails.
- [ ] **Step 4: Run and see them pass**, then a production-like build: `VITE_SITE_URL=https://iwamototech.ca VITE_ANALYTICS_SCRIPT_URL=https://cloud.umami.is/script.js VITE_ANALYTICS_WEBSITE_ID=94db1cb1-74f4-4a40-ad6c-962362670409 pnpm --filter @portfolio/frontend build && grep -c 'data-website-id' frontend/dist/index.html frontend/dist/about/index.html`. Expected: `1` for each file. Rebuild without the variables afterwards.
- [ ] **Step 5: Commit** `feat(frontend): inject the cookie-free analytics tag at build time`.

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
  analyticsOrigins: string[];
  mode: CspMode;
}): string;
```

- [ ] **Step 1: Write failing tests** (temporary dist fixtures, as in `fakeBuilds()`):
  - `it('hashes inline scripts exactly as browsers do')`: a fixture with `<script>\r\n  a();\r\n</script>` and the same script with `\n` give one identical hash, equal to `'sha256-' + base64(sha256('\n  a();\n'))`.
  - `it('ignores external scripts and JSON-LD data blocks')`: `<script type="module" crossorigin src="/static/x.js"></script>` and `<script type="application/ld+json">{…}</script>` produce no hash. An inline `<script type="module">b()</script>` is hashed.
  - `it('hashes the real theme bootstrap')`: copy the repo's `frontend/index.html` (read via `join(__dirname, '../../frontend/index.html')`; it's source, so no build is needed) into a fixture. Expect exactly one hash, equal to the hash of the text between its `<script>` and `</script>`, normalized.
  - `it('collects pages recursively and skips static/')`: scripts in `about/index.html` count; `static/nested/index.html` doesn't.
  - `it('finds external script origins')`: `https://cloud.umami.is/script.js` gives `['https://cloud.umami.is']`, and `/static/x.js` gives `[]`.
  - `it('builds the enforcing policy')`: `toBe` the exact string from "Design decisions" with hash `'sha256-AAA='` and origin `https://cloud.umami.is`.
  - `it('drops upgrade-insecure-requests in report-only')`.
  - `it('never allows unsafe sources')`: no `unsafe-`, `*`, `data:`, `blob:` or `http:` in either mode. Throws for an `analyticsOrigins` entry that isn't `^https://[a-z0-9.-]+(:\d+)?$`.
  - `it('refuses a policy CloudFront cannot carry')`: 40 fake hashes make it throw `/1783/`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/infra test`. Expected: `csp.test.ts` fails (no module); the 28 existing tests pass.
- [ ] **Step 3: Implement.** Use `readdirSync` recursion like `findPrerenderedRoutes`, a regex `/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi`, skip tags whose attributes contain `src=`, and skip `type` values `application/ld+json` and `application/json` (case-insensitive). Every other type counts as executable, which is conservative. Hash with `createHash('sha256').update(text.replace(/\r\n?/g, '\n'), 'utf8').digest('base64')`. Comment that `scripts/csp-coverage.mjs` re-implements this on purpose, as an independent cross-check.
- [ ] **Step 4: Run and see them pass.** Expected: 28 + 9 pass.
- [ ] **Step 5: Commit** `feat(infra): derive the content security policy from the built pages`.

### Task 4: `SecurityHeaders` construct, config and wiring

**Files:**

- Create: `infra/lib/constructs/security-headers.ts`
- Modify: `infra/lib/config.ts` (`PortfolioConfig`, `loadConfig`; also fix the duplicated `messageExpiration` doc comment at lines 23-24, per roadmap #16)
- Modify: `infra/lib/constructs/static-site.ts` (new props; replace both `ResponseHeadersPolicy.SECURITY_HEADERS` uses at lines 191 and 238)
- Modify: `infra/lib/portfolio-stack.ts` (pass config through)
- Modify: `infra/cdk.json` (`context.portfolio.csp = { "mode": "report-only", "analyticsOrigins": ["<Task 0 Step 6 origin>"] }`)
- Test: `infra/test/portfolio-stack.test.ts` (or `infra/test/support.ts` plus a new file if the alarms plan's Task 2 landed first)

**Interfaces:**

- Consumes: Task 3's functions.
- Produces: `PortfolioConfig.csp: { mode: CspMode; analyticsOrigins: string[] }` (default `{ mode: 'report-only', analyticsOrigins: [] }`). `new SecurityHeaders(scope, id, { contentSecurityPolicy: string; mode: CspMode })` with `readonly policy: ResponseHeadersPolicy`. `StaticSiteProps.csp: PortfolioConfig['csp']`.

- [ ] **Step 1: Write failing tests**
  - `fakeBuilds()` gains an inline `<script>t()</script>` in `index.html` and `about/index.html`. Existing tests must still pass.
  - `it('sends the CSP in report-only mode with the managed security headers kept')`: one `AWS::CloudFront::ResponseHeadersPolicy` named `TestStack-site-headers`. `CustomHeadersConfig.Items` = `[{ Header: 'Content-Security-Policy-Report-Only', Value: <contentSecurityPolicy({ scriptHashes: [hash of 't()'], analyticsOrigins: [], mode: 'report-only' })>, Override: true }]`. `SecurityHeadersConfig` has no `ContentSecurityPolicy` and has `ReferrerPolicy` `strict-origin-when-cross-origin`, HSTS `AccessControlMaxAgeSec: 31536000` without subdomains or preload, `ContentTypeOptions`, `FrameOptions: DENY`, `XSSProtection: { Protection: false }`, all `Override: true`.
  - `it('enforces the CSP when configured')`: with `csp.mode: 'enforce'`, `SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy` holds the enforcing string and there are no custom headers.
  - `it('attaches the site headers policy to every behavior')`: the default and all three additional behaviors reference the new policy (`Ref`), and none uses `67f7725c-6f97-4210-82d7-5512b31e9d03`.
  - `it('refuses external scripts that are not allowlisted')`: a fixture with `<script defer src="https://cloud.umami.is/script.js">` and empty `analyticsOrigins` makes synth throw `/https:\/\/cloud\.umami\.is.*analyticsOrigins/`. With the origin listed, it synthesizes, and the origin appears in `script-src` and `connect-src`.
  - `describe('loadConfig')`, `it('reads the CSP mode and analytics origins from context')`: defaults; reads `{ mode: 'enforce', analyticsOrigins: ['https://cloud.umami.is'] }`; throws on mode `'off'` and on origin `'http://x'`.
  - In `'names CloudFront functions and the web ACL within the execution policy pattern'`: `named.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', { ResponseHeadersPolicyConfig: { Name: stackName + '-site-headers' } })`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/infra test`.
- [ ] **Step 3: Implement.** In `StaticSite`, compute `inlineScriptHashes(props.siteDistPath)`. Check `externalScriptOrigins` against `props.csp.analyticsOrigins` and throw on any unlisted origin. Build the string and create `SecurityHeaders`. Replace the managed policy in `s3Behavior` and in `/api/*`. Update the class doc comment ("managed security headers" becomes the custom policy). `loadConfig` reads only context, with no env variable (Design decisions › Mode switch).
- [ ] **Step 4: Run and see them pass**, then `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm synth`. Expected: synth succeeds, and `grep -o "sha256-[A-Za-z0-9+/=]*" infra/cdk.out/PortfolioStack.template.json | sort -u` prints today's theme hash.
- [ ] **Step 5: Commit** `feat(infra): serve a build-derived CSP in report-only mode with the existing security headers`.

### Task 5: Independent post-synth CSP coverage check

**Files:**

- Create: `scripts/csp-coverage.mjs`
- Create: `scripts/csp-coverage.test.mjs` (runs in `test:tools`)
- Modify: `package.json` (`check` ends with `&& pnpm test:csp`; new `"test:csp": "node scripts/csp-coverage.mjs frontend/dist infra/cdk.out"`)

**Interfaces:**

- Produces: `export function coverageProblems(distDir: string, csp: string): string[]` (empty means covered), `export function cspFromTemplate(template: object): string`, and `export function cspFromHeaders(text: string): string`. CLI: `node scripts/csp-coverage.mjs <dist-dir> <cdk.out-dir>` reads the single `*.template.json` containing an `AWS::CloudFront::ResponseHeadersPolicy`. `node scripts/csp-coverage.mjs <dist-dir> -` reads raw response headers (`curl -sI`) from stdin. `--print` prints the CSP value. Exit codes: 0 when covered, 1 with one line per problem.

`coverageProblems` reports: an inline executable script whose normalized hash isn't in `script-src`; an external script whose origin isn't in `script-src`; any `style="` attribute or `<style>` element (`style-src` has no `'unsafe-inline'`); `'unsafe-inline'` or `'unsafe-eval'` anywhere; and a missing `connect-src` origin for any external script origin.

- [ ] **Step 1: Write failing tests:** one covered fixture (exit-0 path); one test per problem kind above; `cspFromTemplate` picks the Report-Only custom header or the enforcing security header from a template fragment; `cspFromHeaders` is case-insensitive and accepts either header name.
- [ ] **Step 2: Run and see them fail.** Run `pnpm test:tools`.
- [ ] **Step 3: Implement.** Re-implement the extraction independently of `infra/lib/csp.ts`. Don't import across packages: two implementations cross-check each other.
- [ ] **Step 4: Run the full gate.** Run `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`. Expected: everything passes, ending with the coverage line for `frontend/dist`. Then prove the gate bites: temporarily edit one character inside the `frontend/index.html` theme script, run `pnpm --filter @portfolio/frontend build && node scripts/csp-coverage.mjs frontend/dist infra/cdk.out` **without** re-synthesizing, and expect exit 1 naming the new hash. Revert, rebuild and re-synth.
- [ ] **Step 5: Commit** `test(tools): fail the check when the built pages need sources the CSP does not allow`.

### Task 6: `SiteAccessLogs` — standard logging v2 to an expiring bucket

**Files:**

- Create: `infra/lib/constructs/access-logs.ts`
- Modify: `infra/lib/constructs/static-site.ts` (instantiate after the distribution; expose `readonly accessLogs: SiteAccessLogs`)
- Modify: `infra/lib/config.ts` (`accessLogRetentionDays`), `infra/cdk.json` (`context.portfolio.accessLogs = { "retentionDays": 30 }`) **(Q2)**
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
export class SiteAccessLogs extends Construct {
  readonly bucket: Bucket;
}
```

- [ ] **Step 1: Write failing tests**
  - Change `'keeps every bucket private, encrypted, versioned and SSL-only'` to cover the site and messages buckets by logical-ID prefix. Add `it('keeps access logs private, unversioned and expiring')`: the bucket with logical ID starting `SiteLogsBucket` has the public access block, SSE `AES256`, `OwnershipControls` `BucketOwnerEnforced`, no `VersioningConfiguration`, and lifecycle rules `ExpirationInDays: 30` and `AbortIncompleteMultipartUpload.DaysAfterInitiation: 1`. Its `DeletionPolicy` is `Retain`. The bucket policy contains the SSL deny.
  - `it('lets only this distribution's log delivery write under AWSLogs/')`: the log bucket policy has an allow for `Service: 'delivery.logs.amazonaws.com'`, `s3:PutObject` on `<bucket arn>/AWSLogs/123456789012/*`, with `StringEquals` `s3:x-amz-acl: bucket-owner-full-control` and `aws:SourceAccount: '123456789012'`, and `ArnLike aws:SourceArn` = the delivery source's `Arn` (`Fn::GetAtt`). Plus `s3:GetBucketAcl` and `s3:ListBucket` on the bucket ARN, with the same source conditions.
  - `it('delivers standard logs v2 with the privacy-minimal field set')`: `AWS::Logs::DeliverySource` `{ Name: 'TestStack-site-access', LogType: 'ACCESS_LOGS', ResourceArn: <distribution arn> }`. `AWS::Logs::DeliveryDestination` `{ Name: 'TestStack-site-access-s3', OutputFormat: 'json', DestinationResourceArn: <bucket GetAtt Arn> }`. `AWS::Logs::Delivery` with `RecordFields` deep-equal to `ACCESS_LOG_FIELDS`, `S3SuffixPath: '{DistributionId}/{yyyy}/{MM}/{dd}/{HH}'` and `DependsOn` including the source, the destination and the bucket policy. Assert that none of the Global Constraints' excluded fields appears.
  - `it('never uses legacy standard logging')`: the distribution config has no `Logging` key.
  - `loadConfig`: `retentionDays` defaults to 30; throws outside 1-365 or for non-integers.
  - Named-resources test: under the validation stack id, the source and destination names start with `PortfolioSecurityValidationStack-` and are ≤ 60 characters.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @portfolio/infra test`.
- [ ] **Step 3: Implement.** Build the bucket as decided. `addToResourcePolicy` for the two statements. Use `CfnDeliverySource`, `CfnDeliveryDestination` and `CfnDelivery` (`deliverySourceName: source.name`, `deliveryDestinationArn: destination.attrArn`), then `delivery.addDependency(source)`, `delivery.addDependency(destination)` and `destination.node.addDependency(bucket.policy!)`. Throw if the stack region isn't `us-east-1` (v2 for CloudFront is configured there). Comment on the field list: why each excluded field is excluded (L-01), and that no field holds request bodies.
- [ ] **Step 4: Run and see them pass**, then `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`.
- [ ] **Step 5: Commit** `feat(infra): deliver privacy-minimal CloudFront access logs to an expiring bucket`.

### Task 7: `PortfolioToolkit` allows the new resources

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs` (parameters `ResponseHeadersPolicyId` with `idPattern` and default `'*'`; `LogsBucketPattern` with `[a-z0-9][a-z0-9-]+-sitelogsbucket[a-z0-9*-]+` and default `portfoliostack-sitelogsbucket*`)
- Modify: `infra/bootstrap/portfolio-execution-policy.json`
- Modify: `infra/bootstrap/README.md` (parameter table; the "first deployment surfaced" sentence)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Consumes: Task 0 Step 1 (authoritative actions), and the names from Global Constraints.

- [ ] **Step 1: Write failing tests**, one per change, in the `ContactConfigurationSet` style (exact sorted actions, exact `Fn::Sub` resources, no `*` in actions):
  - `ApplicationBuckets` resources now also include `arn:${AWS::Partition}:s3:::${LogsBucketPattern}`, and its action list is unchanged.
  - `SiteHeadersPolicy`: the Task 0 get/update/delete actions for `AWS::CloudFront::ResponseHeadersPolicy` on `arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:response-headers-policy/${ResponseHeadersPolicyId}`.
  - `CreateCloudFrontResources` adds `cloudfront:CreateResponseHeadersPolicy`, and nothing else changes.
  - `SiteAccessLogDelivery`: the `logs:*Delivery*` handler actions on `delivery-source:${AppStackName}-site-access`, `delivery-destination:${AppStackName}-site-access-s3` and `delivery:*`. Delivery IDs are generated, so `delivery:*` is the narrowest form. Test that this is the only `delivery:*` resource.
  - `Distribution` gains `cloudfront:AllowVendedLogDeliveryForResource`, if Task 0 Step 1 lists it.
  - Any describe action that needs `Resource: "*"` gets its own Sid, `DescribeLogDeliveries`, with a test pinning its exact action list.
  - The toolkit has the two new parameters with the defaults above. `WorkloadBoundary` deep-equals its current value.
- [ ] **Step 2: Run and see them fail.** Run `pnpm test:tools`. Expected: the new tests fail; the 35 existing ones (plus Task 2 and Task 5 additions) pass.
- [ ] **Step 3: Implement.** README table: add `ResponseHeadersPolicyId` to the `*`-until-the-stack-exists row and `LogsBucketPattern` to the bucket row.
- [ ] **Step 4: Run the gate.** Run `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`. Then render and inspect: `node infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit.json"`, and confirm the new Sids are present.
- [ ] **Step 5: Commit** `feat(toolkit): allow the site headers policy, the access log bucket and its log delivery`.

### Task 8: Docs, review and PR

**Files:** `README.md`, `ROADMAP.md`, `frontend/index.html` (the comment "A future CSP needs its hash" becomes: "the CSP allows it by hash, derived at synth; changing this script changes the hash and needs a stack release"), `frontend/src/components/seo/PersonJsonLd.tsx` (comment tense).

- [ ] **Step 1: README.** Architecture bullets: the custom response headers policy, access logs and analytics. New `### Security headers and CSP` section after `### Contact origin`: the mode, how the hash is derived, the synth guard, `pnpm test:csp`, the B4 local preview recipe, how to enforce and roll back. New `### Access logs and analytics` section after `### Contact retention`: fields kept and excluded and why (L-01), retention, the path `AWSLogs/<account>/CloudFront/<distribution>/<yyyy>/<MM>/<dd>/<HH>/`, the read commands from B8, and the Umami dashboard. Repository variables list: add the two `VITE_ANALYTICS_*`. Environment variables table: the same two, plus `PREVIEW_CSP`. Known coupling (from roadmap #9): changing the inline theme script needs a stack release.
- [ ] **Step 2: ROADMAP.** #14 and #18 → 🔜 with "Report-Only live; enforce after Part C". Phase 2 lines updated. In #9, add a coupling bullet: frontend CD must run `curl -sI <site> | node scripts/csp-coverage.mjs frontend/dist -` before uploading, and stop if the live header doesn't cover the new build.
- [ ] **Step 3: Gate and commit.** Run `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`, then commit `docs: describe the CSP, access logs and analytics`.
- [ ] **Step 4: Review.** Run superpowers:requesting-code-review on the whole branch and fix the findings. A security-focused diff review (differential-review) is recommended, because the change touches IAM and response headers.
- [ ] **Step 5: PR.** Push, open a PR to `main` and wait for CI. The owner merges; the agent never merges.

---

## Part B — Rollout in Report-Only (operator runs, agent verifies)

The SES plan's Part B is the template: freeze and verification are **required**. Order: B1 → B2 (toolkit) → B3 (build) → B4 (local preview) → B5 (prepare + gate) → B6 (freeze, verify, execute) → B7 (reopen) → B8 (verify).

### B1: Preconditions

- [ ] Task 0 is complete, the PR is merged, and the repository variables are set (`gh variable list` shows both `VITE_ANALYTICS_*`).
- [ ] No other plan's release is half-done: toolkit `FreezeAssets=false` (Task 0 Step 3). If the alarms plan (#10) merged too, its toolkit changes ship in the same B2 and its Part B checks run in B8.

### B2: Redeploy `PortfolioToolkit` (admin)

- [ ] On up-to-date `main`, render and diff (the command from SES plan B1):

```sh
node infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit.json"
aws cloudformation get-template --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query TemplateBody --output json > "$TMPDIR/toolkit-live.json"
diff <(node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(process.argv[1])),null,2))" "$TMPDIR/toolkit-live.json") "$TMPDIR/toolkit.json"
```

**Gate G1 (agent):** the diff contains only the two parameters, the `ApplicationBuckets` resource, `SiteHeadersPolicy`, `SiteAccessLogDelivery`, `CreateCloudFrontResources`, any `DescribeLogDeliveries`/`Distribution` additions, and any merged #10 changes. Anything else: stop.

- [ ] Deploy, then verify:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" \
  --capabilities CAPABILITY_NAMED_IAM --profile admin --region us-east-1
aws iam get-role-policy --role-name "cdk-portfolio-cfn-exec-role-$(aws sts get-caller-identity --profile admin --query Account --output text)-us-east-1" \
  --policy-name ApplicationResources --profile admin --query "PolicyDocument.Statement[].Sid"
```

Expected: `Successfully created/updated stack - PortfolioToolkit`, and the Sid list contains `SiteHeadersPolicy` and `SiteAccessLogDelivery`. Known failure: `Parameters: [LogsBucketPattern] must have values`. That means the template has no default; fix it in Task 7, don't pass overrides.

### B3: Build the release

- [ ] README › Releasing step 1 (`gh workflow run deploy.yml --ref main -f target=production -f origin-stage=signed -f expire-messages=true` and the following lines). Record `run_id`, `commit`, `assembly_sha256` and `release_dir`.
- [ ] **Agent:** in the downloaded assembly, `grep -o 'Content-Security-Policy-Report-Only' "$release_dir"/*.template.json | head -1` prints a match, and the template's CSP lists the analytics origin.

### B4: Local enforcing preview (operator browser, no AWS)

This catches violations before any AWS change, under the **stricter** enforcing header.

- [ ] Agent builds as production and prints the policy:

```sh
VITE_SITE_URL=https://iwamototech.ca VITE_ANALYTICS_SCRIPT_URL='<value>' VITE_ANALYTICS_WEBSITE_ID='<value>' \
  HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check
node scripts/csp-coverage.mjs frontend/dist infra/cdk.out --print
```

- [ ] Operator: `PREVIEW_CSP="<printed value>" pnpm --filter @portfolio/frontend preview`. Open each URL in a fresh profile with DevTools › Console open: `/about/`, `/experience/`, `/projects/`, `/contact/` and an unknown path. If preview serves the shell for a clean URL, use `/about/index.html`. On each page, toggle the theme, reload with dark stored, and open a carousel lightbox. On `/contact/`, submit the form once (expected: an error state, since there's no backend in preview; the request itself must not be blocked). Paste the full console text.
- [ ] **Agent:** zero `Refused to …` lines. `data-domains` keeps the analytics script from sending from `localhost`, which is expected. A blocked `script.js` load is not expected.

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
- No `Remove`, no `Replacement: True`, no `AWS::SES::*` change, and `release:prepare` didn't exit 2.

Extra or unexplained rows: stop and run the error protocol.

### B6: Freeze, verify and execute

- [ ] SES plan B3b: set `FreezeAssets=true`, then `AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"`. Expected: `Verified …`, exit 0. Anything else: don't execute.
- [ ] README › Releasing step 3: describe (it must match B5), execute the recorded ARN only, and wait.
- [ ] Step-specific known failures (classify with the protocol):
  - `… not authorized to perform: logs:CreateDelivery` / `logs:PutDeliverySource` / `cloudfront:AllowVendedLogDeliveryForResource`: Task 7 gap. Add with a test, repeat B2, then prepare a new change set (B5).
  - `This ResourceId has already been used in another Delivery Source`: Review Focus 3.
  - S3 ACL errors: the v1 path was used by mistake (protocol table).
  - Response headers policy rejected: see the protocol table (the Report-Only custom header case has a decision point).
  - `AlreadyExists` for `<stack>-site-headers`: a policy with that name exists in the account (names are account-wide). Find it with `aws cloudfront list-response-headers-policies --type custom --profile admin`, and stop for a decision.

### B7: Reopen publication

- [ ] After B8's header and site checks pass, use the SES plan B5 command (`FreezeAssets=false`).

### B8: Verify

- [ ] **Agent (no credentials): headers.**

```sh
for p in /about /experience /projects /contact /static/does-not-exist.js; do
  echo "== $p"; curl -sI "https://iwamototech.ca$p" | grep -iE '^(content-security-policy|x-frame-options|x-xss-protection|strict-transport-security|referrer-policy|x-content-type-options)'
done
curl -sI https://iwamototech.ca/about | node scripts/csp-coverage.mjs frontend/dist -
```

Expected: `content-security-policy-report-only` with the B3 template value on every path; `x-frame-options: DENY`; `x-xss-protection: 0`; the other three unchanged from Task 0 Step 5; and the coverage check exits 0 against a `frontend/dist` built from the released commit with the production variables. CloudFront applies response headers at the edge, so no invalidation is needed. Stale HTML is covered by the shell deployment's `/*` invalidation.

- [ ] **Operator: live browser checks.** Repeat B4's routine on `https://iwamototech.ca` (all routes, both themes, theme reload, lightbox), with one real contact submission. Paste the console text from each page, and the Network-tab row(s) for the analytics script and its event request (URL and status).
- [ ] **Agent:** zero `[Report Only] Refused …` lines. The analytics script loads from the allowlisted origin. Events go to an origin in `connect-src`. If they go elsewhere, add that origin to `analyticsOrigins` and release again; the Report-Only phase is for exactly this.
- [ ] **Operator: Umami** shows the visit in its realtime view (with DNT off in that browser).
- [ ] **Operator: logs** (delivery can take several minutes; retry after 15 and after 60 minutes before calling it a failure):

```sh
log_bucket=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='AccessLogBucketName'].OutputValue" --output text)
aws logs describe-deliveries --region us-east-1 --profile admin \
  --query "deliveries[?deliverySourceName=='PortfolioStack-site-access']"
aws s3 ls "s3://$log_bucket/" --recursive --profile admin | tail -n 3
key='<the newest key from the line above>'
aws s3 cp "s3://$log_bucket/$key" - --profile admin | { case "$key" in *.gz) gunzip ;; *) cat ;; esac; } | head -n 40
aws s3api get-bucket-policy --bucket "$log_bucket" --profile admin --query Policy --output text
```

- [ ] **Agent: parse the pasted sample.** Each line is a JSON object whose key set equals `ACCESS_LOG_FIELDS` exactly. None of the excluded fields is present. No value looks like an IPv4/IPv6 address or an email (`/\b\d{1,3}(\.\d{1,3}){3}\b/`, `/[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}/i`, `/@/`). The `POST /api/contact` line shows only `cs-bytes` (a size), with no body text. Keys start `AWSLogs/<account>/CloudFront/<distribution id>/`. The live bucket policy matches the template's two statements plus the SSL deny, with **no** extra service-appended statement (Review Focus 4). If there is one, copy its exact shape into Task 6's statements in a follow-up so the next release doesn't remove it.
- [ ] **Operator, about a day later: cost.** In Cost Explorer, filter service CloudWatch and look for usage type `*-S3-Egress-Bytes`. Paste it. Expected: $0.00 or cents. This settles the CloudFront vs CloudWatch docs wording (Design decisions › Log delivery).
- [ ] **B9:** record the deployed commit and change-set ARN in this plan, and update ROADMAP #14 (Report-Only live) and #18 (✅ after B8).

---

## Part C — Enforce the CSP

- [ ] **Gate G3 (stop/go before enforcing).** Go only if all of these hold:
  1. Report-Only has been live for the Q5 soak (7 days).
  2. B8's browser checks passed with zero violations, and were repeated after any release in the soak.
  3. Every release since B8 passed `pnpm test:csp`.
  4. No new inline script, external origin or inline style has landed since B8 (`git log -p <B8 commit>..main -- frontend/index.html frontend/vite.config.ts frontend/src`).
  5. The operator states "go" in the session.
- [ ] **C1 (agent, TDD):** a PR changing `infra/cdk.json` `portfolio.csp.mode` to `"enforce"`. The Task 4 tests already cover both modes. Add `it('production context enforces the CSP')`, which loads the real `cdk.json` context and expects `mode: 'enforce'`. Run `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check` and commit `feat(infra): enforce the content security policy`. Owner merges.
- [ ] **C2 (operator):** release as in B3 and B5-B7. No toolkit change is needed. Gate G2 now expects only `Modify AWS::CloudFront::ResponseHeadersPolicy` (`Replacement: False`) plus the BucketDeployment rows.
- [ ] **C3 (verify):** the agent's `curl -sI` loop shows `content-security-policy:` (enforcing) containing `upgrade-insecure-requests`, and no Report-Only header. The operator repeats the B8 browser checks: zero `Refused …` lines, the theme correct on reload in dark mode, the contact form delivers one email, and Umami records the visit.
- [ ] **C4 (rollback if C3 fails):** revert C1 (back to Report-Only) and release. Emergency path: protocol › CSP rollback. Then run the protocol on the pasted console output before trying again.
- [ ] **C5:** ROADMAP #14 → ✅, recording the enforced commit and change-set ARN.

---

## Interactions with other plans

- **#10 Operational alarms** (`.claude/worktrees/operational-alarms/docs/superpowers/plans/2026-12-01-operational-alarms.md`): both plans add statements to `portfolio-execution-policy.json` and tests to `policy.test.mjs`. Both edit the bootstrap README "first deployment surfaced" sentence and `infra/lib/constructs/static-site.ts` (#10 adds `contactWebAclMetricName` and `webAcl`). #10 also moves `config`/`fakeBuilds()` into `infra/test/support.ts`. Whichever merges second rebases, and its tests use `support.ts` if it exists (`fakeBuilds()` then gains this plan's inline script fixture). Its `PortfolioConfig` test fixture needs the new `csp` and `accessLogRetentionDays` fields. If both are merged before a release, one toolkit redeploy (B2) carries both, and Gate G1 allows both sets of Sids. Baseline counts in each plan shift accordingly.
- **#9 Per-component CI/CD:** the CSP hashes are computed from `frontend/dist` at synth, just like the routing function's route list. Once frontend CD uploads without a stack release, changing the inline theme script, adding an inline script, or changing the analytics origin needs an infra release first (Report-Only) or together with it. Otherwise enforcing browsers block the new script. The frontend pipeline should run `curl -sI <site> | node scripts/csp-coverage.mjs frontend/dist -` and refuse to upload when it fails (Task 8 adds this to #9). Moving `BucketDeployment` out of the stack doesn't affect `SecurityHeaders` or `SiteAccessLogs`.
- **#11 Narrow toolkit wildcards:** add `ResponseHeadersPolicyId` (the physical ID of `<stack>-site-headers`) to the IDs to narrow.
- **#13 Remove migration code:** independent. The `/api/*` behavior keeps the new headers policy.
- **#16:** this plan fixes the duplicated `messageExpiration` doc comment (Task 4). It doesn't change `HOSTED_ZONE_ID` handling.
- **#19 Social share image:** `og:image` is a `<meta>`, not a fetch, so no CSP change is needed. **#20 Image pipeline:** `srcset` variants stay same-origin under `/assets/`. **#21 Lighthouse CI:** Lighthouse reports CSP issues, so it should run against the B4 preview with `PREVIEW_CSP` set.
