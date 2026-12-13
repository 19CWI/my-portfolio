# Roadmap

Status legend: ✅ done · 🔜 next · 📋 planned · 💭 idea / only if needed

## Outstanding work, ranked

Ranked by risk and launch impact. On 2026-12-01, the remediation for all eight findings in the
[differential security review](docs/security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md)
was merged. The old stacks were deleted and `PortfolioStack` was recreated through
`PortfolioToolkit`, directly at the signed contact origin. The remaining work is verification,
launch content and post-launch operations.

### P0 — Finish the security release

1. ✅ **Contact Lambda fix deployed and delivery verified.** One synthetic submission produced exactly one owner email.
2. ✅ **Removed the retained old site bucket** `portfoliostack-sitesitebucket7ca177d5-hlj08wnax3vj`.
   The account inventory shows zero matches and the public homepage still returns HTTP 200.
3. 📋 **Close out the review.** The [release evidence](docs/superpowers/plans/2026-12-01-security-audit-remediation.md#close-out-evidence-2026-12-02)
   records the deployed commit and change sets. WAF behavior under load and unsigned-origin
   rejection still need observations attributable to the deployment.

### P1 — Launch

4. ✅ **Media.** Headshot, résumé PDF and share card published from `assets/` through
   `assets/publish.json`. Released 2026-12-03 (79e9da6).
5. 📋 **Manual screen-reader pass and in-browser contrast measurement.**
6. ✅ **SES domain identity (DKIM/SPF/DMARC) in the stack; production access granted.** The
   console-made domain identity was imported into `PortfolioStack` (DKIM tokens and verification
   unchanged), and its three DKIM CNAMEs, MAIL FROM MX and SPF TXT and DMARC TXT were recreated in the
   stack with identical values. Released 2026-12-03 (5bcaf6c); the sender was already the domain's
   `noreply` address. [Plan](docs/superpowers/plans/2026-12-02-ses-domain-identity.md). SES
   production access was granted (owner, 2026-12-11). It doesn't widen sending: the Lambda role and
   the workload boundary still allow only the owner as a recipient. The production-access records,
   the apex SPF record and the toolkit's DNS grant are in the
   [SES and email follow-ups plan](docs/superpowers/plans/2026-12-11-ses-email-followups.md).

### P2 — Before making the repository public

7. ✅ **Review the history for secrets and personal data.** Check every commit, branch and tag to be
   published, rotate anything exposed, and decide whether to publish the audit report and plan.
   Done 2026-12-08: the history was purged (account ID and addresses), nothing needed rotation, and
   the residual exposure through read-only PR refs and orphaned commits (personal addresses only)
   was accepted
   ([plan](docs/superpowers/plans/2026-12-02-publication-and-cicd.md), Decision 19).
8. ✅ **After publication:** enable secret scanning and push protection. Add a `main` ruleset:
   changes only through pull requests, required CI status checks, no force pushes, and bypass for
   admins only. Then add the GitHub profile and repository links (`TODO(content)` in `site.ts` and
   `projects.ts`).
   **Status (2026-12-08):** public. Secret scanning, push protection, Dependabot alerts and required
   SHA pinning are on. The `main` ruleset requires pull requests, `CI result` and signed commits,
   and blocks force pushes and deletion, with admin bypass only through pull requests; a second
   ruleset requires contributors' latest push to be approved (admins exempt). The GitHub profile
   and source links are on the site.
9. ✅ **Per-component CI/CD.** The public repo demonstrates CI/CD practice. Environment protection
   and rulesets became free with publication (#8).
   - **CI:** path-filtered checks per component (frontend, backend, infra, tooling, Terraform),
     plus one always-reported summary job that the ruleset requires. Landed 2026-12-07;
     `CI result` is required by the `main` ruleset since 2026-12-08.
   - **Frontend CD:** builds in `prod-build`, refuses to upload unless the live CSP covers the
     build, syncs the site bucket and invalidates CloudFront through `prod`. The stack no longer
     uploads the site. First run 2026-12-10 (`b78bcdc`).
   - **Backend CD:** publishes a Lambda version, smoke-tests it and moves the `live` alias that
     CloudFront's origin uses since the 2026-12-10 cutover. A dispatch rolls back by moving the
     alias. Landed 2026-12-10 (#50). Promote and rollback are both proven in production.
   - **Infra CD:** `cd-infra` builds, prepares the CDK change set with a read-only plan role, and
     stops on removals, replacements, IAM or SES identity changes. Executing waits for the `prod`
     reviewer and the asset freeze, then chains frontend and backend CD when needed. Landed
     2026-12-10 (#55); its first run was a clean no-op.
   - **Trust:** one GitHub OIDC role per pipeline with least privilege, each trusting exactly one
     environment and workflow file on `main` (`job_workflow_ref`). This deliberately relaxes H-01's
     "no GitHub principal can deploy" rule, which only made sense without environment protection.
   - **Still to come:** removing the contact function URL fallback (H5, from 2026-12-17) and the
     first stack change through `cd-infra`.
   - **Approaches considered:** one CDK stack per component (everything stays in CloudFormation,
     but slow frontend deploys and another stack recreation), and one change-detecting pipeline that
     deploys the whole stack (simplest, but not split CI/CD).

### P3 — Post-launch operations and hardening

10. ✅ **Alarms → SNS email:** Lambda errors and throttles, owner notification failures, CloudFront
    5xx rate, WAF block spikes, and SES bounces and complaints. Deployed and verified on 2026-12-03.
11. ✅ **Narrow the toolkit's wildcard resource IDs.** R1 set and verified all five production
    IDs. R2 installed the guard against restoring wildcards. [Rollout evidence](docs/superpowers/plans/2026-12-02-toolkit-hardening.md#rollout-evidence-2026-12-03).
12. ✅ **Upgrade the custom CDK bootstrap template.** Production reports version 34. The prepare
    and execute roles and the file-publishing trust checks passed.
13. ✅ **Remove the origin migration code.** Removed the `legacy` and `cutover` stages, the
    `origin-stage` workflow input, and the `LegacyHttpApiId` parameter and permissions. The
    production probe found no application stack changes.
14. ✅ **Content-Security-Policy** response header tuned for the app
    ([plan](docs/superpowers/plans/2026-12-02-csp-and-access-logs.md)). A build-derived CSP (hashes
    for inline scripts, the Cloudflare beacon allowlisted, no `'unsafe-inline'`) is enforced since
    2026-12-09 (1c530a7), with the other security headers kept. The browser reports no violations.
15. ✅ **Keep pinned dependencies current.** Dependabot (PR #25, 2026-12-08) opens weekly grouped
    updates for npm, the SHA-pinned actions and the Terraform provider, with a 3-day cooldown.
16. ✅ **Make `pnpm check` work locally without settings.** `pnpm check` runs the check-only
    `synth:check` (fixture zone and account, `infra/cdk.check.out`, a template marker that releases
    refuse); `pnpm synth` stays strict and the release workflow packages it. The `messageExpiration`
    comment in `infra/lib/config.ts` is tidied.
17. ✅ **Review and enable recommended CDK feature flags.** All 86 recommended flags are decided in
    `infra/test/flag-decisions.ts` (84 adopted, 2 rejected), and a newly recommended flag fails
    `pnpm check` until it's decided. Released 2026-12-03 (797aa3d); the partition-literal template is
    live with no resource updates.
18. ✅ **CloudFront standard logs** → S3 with lifecycle (no contact bodies); privacy-friendly analytics
    (Cloudflare Web Analytics, script only: no database, no Cloudflare proxy). Released 2026-12-04
    (74971f4): standard logging v2 with no IP, user agent, cookie, referrer or query fields, 30-day
    expiry, verified by local screening; the beacon on every page except Contact.
19. ✅ **Social share image** (`og:image`, `summary_large_image`). Released 2026-12-03 (79e9da6).
20. ✅ **Image pipeline:** responsive `srcset`, WebP/AVIF variants generated by `assets:sync`.
    Released 2026-12-03 (79e9da6).
21. ✅ **Lighthouse CI budget** in PR checks (PR #24, 2026-12-08): resource-size budgets and an accessibility score
    of 1 fail the `lighthouse` job; performance below 0.9 warns.
22. 📋 **Cloudflare reverse proxy, managed with Terraform.** Put Cloudflare's free firewall and DDoS
    protection in front of CloudFront, with the Cloudflare configuration in Terraform (Cloudflare
    provider, reviewed plan before apply). Builds on #18: the script-only analytics keeps working
    when proxied. To settle in its plan:
    - **DNS:** the free plan proxies only with Cloudflare as the nameserver, so Route 53 stops being
      authoritative. The records the stack owns today (site aliases, certificate validation, the
      SES DKIM/MAIL FROM/DMARC records from #6, and the apex `v=spf1 -all` record) move to
      Terraform, and the stack's copies are retired without deleting the live SES identity.
    - **Origin:** CloudFront stays the origin with its certificate and custom domain. Only Cloudflare
      should reach it (for example a secret origin header checked by AWS WAF), and TLS is Full (strict).
    - **Client IPs:** CloudFront would see Cloudflare's addresses, so the per-IP AWS WAF rate limit
      must key on `CF-Connecting-IP` (or move to Cloudflare), and the alarms' WAF metrics change.
    - **Caching and headers:** one cache owner (bypass or respect origin headers), purge on release,
      and the CSP and security headers still come from CloudFront.
    - **Analytics:** keep the manual snippet and leave Cloudflare's automatic injection off, so
      visits aren't counted twice.
    - **Terraform state and credentials:** remote state, a scoped Cloudflare API token, and where
      plan/apply run in the release flow.

    Status: the Terraform foundation is complete
    ([plan](docs/superpowers/plans/2026-12-02-publication-and-cicd.md), Part K). `terraform/` has
    remote locked state in `PortfolioToolkit`'s state bucket (#29, 2026-12-08). `terraform.yml`
    plans read-only in `cloudflare-plan` and applies only the reviewed plan through `cloudflare`
    (#57). The existing Web Analytics site was imported on 2026-12-10 with a read-only token
    (#58, #59). Next is #22's own plan: DNS, proxy and origin lock, and the write-capable token
    they need.

23. 📋 **A separate GitHub identity for the coding agent, so its PRs get real reviews.** GitHub
    never lets a PR's author approve it, and the agent pushes with the owner's account, so its PRs
    count as the owner's own and can only merge without approval. Today admins are `exempt` from the
    `main-contributor-review` ruleset, and `main` still requires PRs, `CI result` and signed commits.
    Give the agent its own identity: a machine-user account or a GitHub App installed on this repo,
    with its own SSH signing key and a locally stored token. Then require one approval for everyone
    in `main`, so the owner approves the agent's PRs as a normal review, and keep the admin
    `pull_request` bypass for the owner's own PRs. Attribution also becomes accurate: the agent's
    commits and PRs stop appearing as the owner's.

24. 📋 **DMARC reporting, then enforcement (blocked on #22).** Cloudflare's DMARC reporting
    becomes available once Cloudflare is the zone's DNS (#22), which also moves `_dmarc` into
    Terraform. Then add its `rua` to the record, and once 14 days of reports show only SES with
    aligned DKIM, move from `p=none` to `quarantine`, and after 14 more days to `reject`. The SES
    follow-ups that didn't wait for #22 are done (2026-12-12): the apex `v=spf1 -all` record is
    live, the toolkit's certificate-validation grant names exact records, and its temporary apex
    TXT grant is withdrawn. Their release was `cd-infra`'s verification case 2 (I4); see the
    [SES and email follow-ups plan](docs/superpowers/plans/2026-12-11-ses-email-followups.md).

Phase 3 ideas below stay unranked until they're needed.

## Phase 0 — Skeleton ✅

The initial scaffold in this repository.

**Monorepo**

- ✅ pnpm workspaces + Turborepo (cached build/typecheck/test/synth): `frontend/`, `backend/`, `infra/`, `packages/shared/`
- ✅ Shared TypeScript base config, oxlint + Prettier, Node 26 (`.nvmrc`)
- ✅ `packages/shared`: contact-form zod schema + types, used by both the browser and the Lambda
- ✅ GitHub Actions: CI and manual credential-free release builds from `main`

**Frontend** (React 19, Vite, Tailwind v4, React Router)

- ✅ `AppContainer`: root layout, inheritable styles/tokens (`index.css`), app-wide providers
- ✅ `Header` (name, headline, résumé download) and `Footer` (socials, ©)
- ✅ `Navigation` + `NavigationProvider`: sticky nav, page links, per-page section anchors,
  scroll-spy (IntersectionObserver), hash deep links (`/experience#company-a`)
- ✅ `ContentContainer`, `SectionContainer`, `Card`, `ImageContainer`, `TabContainer` (accessible
  tabs), `Carousel` (basic prev/next, dots, arrow keys), `TagList`
- ✅ Pages: About (headshot, summary, skills, education), Experience, Projects, Contact, 404
- ✅ Typed content files (`src/content/*.ts`) with placeholder data
- ✅ Contact form: shared validation, honeypot field, error/rate-limit/success states
- ✅ Media served from S3 `/assets/*`; local `assets/` folder served by Vite in dev
- ✅ Vitest + Testing Library tests (navigation, contact form, carousel)

**Backend** (NestJS 12, monorepo mode, one Lambda per app)

- ✅ `apps/contact`: `POST /api/contact` → store JSON in S3 → SES email to owner
- ✅ `libs/common`: Lambda bootstrap with cached Nest app (`@codegenie/serverless-express`),
  shared error shape, env helpers
- ✅ Single-file bundle per app (SWC + rolldown); local dev server + `invoke:local` Lambda smoke test
- ✅ Vitest + SWC tests (service, HTTP layer, S3 store)

**Infrastructure** (AWS CDK)

- ✅ Private S3 site bucket (Block Public Access, SSL-only, SSE, versioning) + CloudFront with OAC
- ✅ HTTP→HTTPS redirect, managed security headers, HTTP/2+3, caching via per-object Cache-Control
- ✅ SPA deep-link fallback via a CloudFront Function (no distribution-wide error pages)
- ✅ Site deploy: immutable `/static/*`, no-cache shell; media pruning is opt-in
- ✅ Contact Lambda (Node 26, arm64) and staged migration to a signed CloudFront origin
- ✅ Private, versioned messages bucket (Lambda is write-only); SES email identity
- ✅ Optional custom domain (Route 53 + DNS-validated ACM + alias records), off by default
- ✅ Separate AWS operator prepare and execute roles, with CDK assertion tests

## Phase 1 — Content & polish 🔜 (code complete and deployed)

- ✅ Real content from the résumé (`frontend/src/content/*`): summary, skills, 5 roles, education, 3 projects, interests
- ✅ Headshot, résumé PDF and share card in `assets/` + `assets/publish.json`, published with `pnpm assets:sync` (#4, released 2026-12-03)
- ✅ GitHub profile and repository links, added after publication (#8, 2026-12-08)
- ✅ First release through the AWS operator toolkit (see README → AWS releases)
- ✅ Visual design pass: clean minimal, slate + teal accent tokens, self-hosted Inter variable font
- ✅ Responsive navigation: mobile menu disclosure (Escape, focus return, closes on navigation)
- ✅ Carousel: swipe gestures, optional thumbnails, `<dialog>` lightbox, adjacent-image preloading
- ✅ TabContainer: optional manual activation
- 💭 TabContainer: URL-synced tab state (skipped; not needed yet)
- ✅ Subtle motion (section reveal, page fade), disabled under `prefers-reduced-motion`
- ✅ Automated axe checks on every route (light + dark) + focus management on route change
- 📋 Manual screen-reader pass and in-browser contrast measurement (#5)

## Phase 1.5 — Security audit remediation 🔜 (deployed; live close-out evidence pending)

Findings from the [2026-11-30 differential review](docs/security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md).
A finding closes after its live evidence is recorded (#3).

- ✅ H-01 — Credential-free GitHub release build; `PortfolioToolkit` with separate prepare/execute
  roles, scoped execution policy and permissions boundary. GitHub OIDC stack, default `CDKToolkit`
  and GitHub deploy secrets removed.
- ✅ M-01 — Visitor auto-reply removed; SES sends restricted to the owner. The old Lambda was
  deleted with its stack.
- ✅ M-02 — Contact form disabled until hydration, explicit POST, `<noscript>` hint
- 🔜 M-03 — Verified live WAF configuration and rule order (per-IP 10/min, aggregate 60/min),
  an IAM-authenticated Lambda URL with CloudFront signing, and the absence of a stack-managed
  HTTP API. Contact delivery is verified. WAF behavior under load and unsigned-origin rejection
  remain unverified for this deployment.
- ✅ L-01 — IP/user agent no longer stored; messages expire after 180 days (noncurrent after 7)
- ✅ L-02 — Dev media server contained to its canonical root (symlinks/junctions rejected)
- ✅ L-03 — Asset publishing from an explicit manifest, no symlink following, prune opt-in
- ✅ L-04 — Local contact server bound to `127.0.0.1`

## Phase 2 — Production readiness 📋

- ✅ Custom domain `iwamototech.ca` (Route 53 zone, DNS-validated certificate, alias records)
- ✅ SES domain identity (DKIM/SPF/DMARC) in the stack (#6), released 2026-12-03; production access granted 2026-12-11
- 📋 DMARC aggregate reporting and enforcement (`none` → `quarantine` → `reject`) through Cloudflare, after #22 (#24)
- 📋 Apex `v=spf1 -all` record ([plan](docs/superpowers/plans/2026-12-11-ses-email-followups.md))
- ✅ Per-IP and aggregate AWS WAF rate limits; public HTTP API retired
- 📋 Bot protection upgrade if spam appears (Cloudflare Turnstile)
- ✅ CloudFront standard logs → S3 with lifecycle; privacy-friendly analytics (Cloudflare Web Analytics) (#18), released 2026-12-04
- 📋 Cloudflare reverse proxy (firewall, DDoS protection) with its DNS and settings in Terraform (#22); the Terraform pipeline exists
- ✅ Alarms: Lambda errors and throttles, owner notification failures, 5xx rate, WAF blocks, SES bounces/complaints → SNS email (#10)
- ✅ SEO: per-page meta + Open Graph/Twitter tags, Person JSON-LD, build-time prerendering of every route, CloudFront routing for prerendered pages
- ✅ `VITE_SITE_URL` repository variable → canonical links, absolute `og:url`, `sitemap.xml`
- ✅ Social share image (`og:image`) (#19), released 2026-12-03
- ✅ Image pipeline: responsive `srcset`, WebP/AVIF variants generated by `assets:sync` (#20), released 2026-12-03
- ✅ Lighthouse CI budget in PR checks (#21), 2026-12-08
- ✅ Dark/light theme: follows system, header toggle, persisted, no flash (inline head script)
- ✅ Content-Security-Policy response header tuned for the app (#14), enforced since 2026-12-09
- ✅ Review and enable recommended CDK feature flags (`cdk flags`) (#17), released 2026-12-03
- ✅ Dependabot for SHA-pinned actions, npm dependencies and the Terraform provider (#15), 2026-12-08
- ✅ Production toolkit IDs narrowed, wildcard guard enabled, and bootstrap upgraded to version 34 (#11, #12)
- ✅ Pre-publication history review, then secret scanning, push protection and a `main` ruleset (#7, #8), 2026-12-08
- ✅ Per-component CI/CD: path-filtered CI, frontend → S3, backend → Lambda versions and alias, infra → guarded change sets (#9), 2026-12-10

## Phase 3 — Extras 💭

- 💭 Visitor acknowledgement email, redesigned with recipient verification, fixed content and abuse
  limits (replaces the removed auto-reply). SES production access is in place; the IAM recipient
  condition that keeps mail owner-only (M-01) changes only with its own reviewed design
- 💭 Private messages viewer: CLI script (`pnpm messages:list`) or authenticated admin endpoint
- 💭 More Lambda services as needed (visitor counter, résumé download counter, newsletter)
- 💭 Separate `dev` stage/environment with its own distribution (the `validation` release target covers part of this)
- ✅ Migrated backend build from webpack to SWC (+ rolldown bundling)
- 💭 Minify Lambda bundles / measure cold start; consider provisioned concurrency only if needed
- 💭 Blog or case-study pages (MDX)
- 💭 Global state store (Redux Toolkit / Zustand) — only if cross-page state appears
