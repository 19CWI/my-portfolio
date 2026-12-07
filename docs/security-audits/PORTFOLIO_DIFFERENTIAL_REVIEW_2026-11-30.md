# Portfolio differential security review

Commit IDs updated after the 2026-12 history purge; the findings are unchanged.

Reviewed November 30, 2026 · `main` at `a015fc9`

## Executive summary

**Overall risk is High for production deployment.** The production workflow grants AWS federation capability to the job that runs installation, build, and test code. A compromise in that job can reach the AWS deployment boundary, where the standard CDK bootstrap uses an administrative CloudFormation execution role. The reviewed configuration also enables public contact submissions to send visitor-controlled email, and the prerendered contact form can expose submission details in a URL when JavaScript is unavailable.

| Severity | Count |
| --- | ---: |
| Critical | 0 |
| High | 1 |
| Medium | 3 |
| Low | 4 |

**Production recommendation is conditional.** Isolate the deployment job and constrain its AWS permissions. Restore the disabled auto-reply default and prevent native GET submission of contact data before the next production deploy. Add client-level abuse controls to protect availability of the contact route.

## Scope and Git baseline

Three parallel subagents reviewed the backend and shared validation, the frontend, and infrastructure and CI/CD. The lead reviewer checked cross-component flows, verified source and history for reported findings, and ran the existing test suites. The starting checkout was clean. `main` and local `origin/main` both pointed to `a015fc9`. With no PR or base ref supplied, the audit used `acac00a`, the initial working implementation, for the repository-wide comparison and the parents of security-relevant commits for targeted comparisons. The audit also inspected controls inherited from the initial commit.

| Surface | Tracked paths at HEAD | Changed paths since baseline | Security review focus |
| --- | ---: | ---: | --- |
| Backend and shared package | 30 | 12 | Request validation, local and Lambda entry points, S3 and SES side effects, bundling |
| Frontend | 63 | 54 | Contact data in the browser, prerendering, rendering and URL handling, development media serving |
| Infrastructure, workflows, and asset script | 15 | 11 | CloudFront, API Gateway, S3, Lambda, SES, GitHub Actions, OIDC and CDK deploy privileges |
| **Total for those directories** | **108** | **77** | **2,529 additions and 437 deletions in the baseline-to-HEAD diff** |

The full repository diff spans 16 commits and 87 paths, including root documentation, build configuration, and the dependency lockfile. The path counts describe the inventory. The review prioritized security-relevant diffs and their immediate dependencies, with a surface scan of lower-risk presentation and tooling changes.

| Commit | Security-relevant context |
| --- | --- |
| `acac00a` | Introduced the AWS deployment and OIDC model, public contact route, data archive, and media boundaries. |
| `07cf6eb` | Introduced Turborepo and routed workflow verification and deployment through its tasks. |
| `f67aa78`, `c5002bc` | Prerendered content pages and taught CloudFront to serve the emitted pages at their clean URLs. |
| `329b1c9` | Switched backend packaging and test transforms to SWC and Rolldown. Source comparison found that decorator metadata and the shared request validation path were preserved. |
| `7cf802c` | Added support for existing SES identities and repo-root environment configuration. |
| `a015fc9` | Changed the checked-in auto-reply setting from `false` to `true`, updated production CDK configuration, and refactored the asset sync invocation. |

## Findings

### H-01 · The build job can federate into the production AWS deployment role

**High · High confidence in the repository configuration. AWS impact depends on the deployed bootstrap and trust policies.** The production workflow grants `id-token: write` for the whole job. Four action invocations use mutable major tags. The same job installs dependencies and runs build and test code before acquiring AWS credentials, then runs CDK with those credentials. OIDC is already available to earlier steps, and a compromised action or executable dependency could run with that capability. The CDK trust policy limits the repository and branch, with no protected deployment environment specified in the workflow. The assumed role's `cdk-*` resource pattern is account-wide, subject to the receiving roles' trust policies. With the documented standard CDK bootstrap, CloudFormation normally deploys with an administrator execution policy. [Deploy workflow](../../.github/workflows/deploy.yml#L3-L50) · [OIDC stack](../../infra/lib/github-oidc-stack.ts#L38-L55) · [CDK deploy command](../../infra/package.json#L8-L11) · [Bootstrap instructions](../../README.md#L124-L143) · [AWS CDK bootstrap permissions](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-customizing.html#bootstrapping-customizing-cli)

**History and reach.** The permission, action tags, and wildcard role scope date to `acac00a`. `07cf6eb` changed the build command in that same trust boundary. There is one current production workflow, one federated role, and one configured target stack. The installed, lock-matched CDK bootstrap template confirms that the default deploy role can pass the CloudFormation execution role and that the template defaults that execution policy to `AdministratorAccess`. The potential reach includes other AWS resources in the account. The CDK test asserts the repository and branch subject. Build-job isolation and the deployed bootstrap permission boundary require separate verification. [OIDC assertions](../../infra/test/portfolio-stack.test.ts#L266) · [CDK app entry](../../infra/bin/app.ts#L33-L47)

**Remediation.** Run install, test, and build in a job without OIDC or deploy secrets. Hand reviewed build artifacts to a separate, minimal deploy job with scoped `id-token: write`, a protected production environment, and a matching exact subject for the repository's claim format. Pin actions by verified full SHA or use GitHub's workflow dependency lockfile. Limit IAM to the specific bootstrap roles needed for this deployment and constrain the CloudFormation execution role to portfolio resources. Verify the workflow permissions and synthesized IAM policy in CI, and review the actual bootstrap execution policy. [GitHub action dependency security](https://docs.github.com/en/actions/reference/security/secure-use#using-third-party-actions) · [GitHub AWS OIDC trust](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws#configuring-the-role-and-trust-policy)

### M-01 · Default auto-replies send submitted text to unverified addresses

**Medium · High confidence in source. Arbitrary external delivery requires SES production access, a verified sender, and the feature enabled in the effective deploy configuration.** The public contact route checks address syntax, persists the message, and can send the submitted name and free-form message to the supplied mailbox from the portfolio's configured SES sender. The honeypot and shared stage throttle provide no mailbox ownership or per-recipient checks. The result can be unsolicited branded email, disclosure to a mistyped recipient, delivery quota consumption, and sender reputation damage. A GitHub repository variable can override the checked-in default. [CDK default](../../infra/cdk.json#L13) · [Config precedence](../../infra/lib/config.ts#L67-L73) · [Public route](../../infra/lib/portfolio-stack.ts#L38-L49) · [Address schema](../../packages/shared/src/index.ts#L13-L23) · [Mail branch](../../backend/apps/contact/src/contact.service.ts#L54-L69) · [Reply template](../../backend/apps/contact/src/emails.ts#L22-L39) · [SES sandbox and production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)

**History and reach.** The optional send path dates to `acac00a`. `a015fc9` enabled it by default. One production controller calls `submit`, and one service call site builds the visitor reply. An accepted request can make one S3 write and two SES send attempts. The service tests assert the honeypot behavior and the enabled reply's recipient list. The infrastructure tests use a fixture with replies disabled, leaving the checked-in default untested. [Service tests](../../backend/apps/contact/src/contact.service.spec.ts#L38-L75) · [Infra fixture](../../infra/test/portfolio-stack.test.ts#L13-L23)

**Remediation.** Restore the disabled default and verify the deployed setting. If visitor acknowledgments are required, use fixed content, verify recipient ownership before sending submitted text, and apply source and destination abuse controls before sending. Assert the checked-in default and test that rejected submissions cause no S3 or SES side effects.

### M-02 · The prerendered contact form can put private fields in the URL

**Medium · High confidence in source and browser semantics.** The static `/contact` page renders an enabled form with named contact fields and no HTML `method` or `action`. JavaScript cancels native submission and sends JSON by POST. With the handler unavailable, native submission defaults to GET and serializes the fields into the current page URL. A visitor can expose their name, email, subject, and message to browser history and logging or URL collection where enabled, while their submission fails to reach the contact handler. [Prerender paths](../../frontend/src/entry-server.tsx#L13-L15) · [Static HTML generation](../../frontend/scripts/prerender.mjs#L34-L49) · [Form handler and fields](../../frontend/src/components/contact/ContactForm.tsx#L35-L49) · [Native form markup](../../frontend/src/components/contact/ContactForm.tsx#L88-L119) · [Submit button](../../frontend/src/components/contact/ContactForm.tsx#L165-L174) · [HTML form submission standard](https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#attr-fs-method)

**History and reach.** The form markup dates to `acac00a`. `f67aa78` exposed it in static HTML and `c5002bc` made CloudFront serve that HTML at `/contact`. One route and one form are affected. Tests cover the JavaScript POST and prerender hydration, with no assertion that the static form cannot submit native GET. [Contact form tests](../../frontend/src/components/contact/ContactForm.test.tsx#L13-L45) · [Prerender tests](../../frontend/src/prerender.test.tsx#L61-L116) · [CloudFront rewrite](../../infra/lib/constructs/static-site.ts#L66-L82)

**Remediation.** Use the existing hydration signal to disable all controls until the form can handle submission. An explicitly supported POST-only HTML fallback is also viable if no-JavaScript submission is a requirement. Test the raw prerendered form and verify that hydrated submission still uses the intended POST. [Existing hydration helper](../../frontend/src/lib/useHydrated.ts#L5-L15)

### M-03 · The public contact route shares a single throttle across callers

**Medium · High confidence in source. Production overrides and external controls are unverified.** CloudFront forwards `/api/*` to the same default API Gateway endpoint that clients can reach directly. The public contact route shares a best-effort threshold of one request per second and burst of five across clients. A single active source can consume shared capacity, leading to rejected legitimate submissions. Direct origin access would also make future CloudFront-only abuse controls incomplete. Both paths share the API Gateway stage throttle, and disabling auto-replies still leaves the archive, owner notification, and route availability exposed to abuse. [API stage and origin](../../infra/lib/constructs/services-api.ts#L23-L45) · [CloudFront API behavior](../../infra/lib/constructs/static-site.ts#L151-L163) · [Throttle defaults](../../infra/cdk.json#L16) · [AWS HTTP API throttle behavior](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-throttling.html) · [AWS default HTTP API endpoints](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-disable-default-endpoint.html)

**History and reach.** The origin and throttle are inherited from `acac00a`. One public route currently uses the stage and has two network entry paths. The CDK test verifies the configured throttle and POST route. The repository roadmap already identifies the absent per-IP and origin controls. [Stage tests](../../infra/test/portfolio-stack.test.ts#L174-L180) · [Roadmap](../../ROADMAP.md#L66-L71)

**Remediation.** Enforce per-client abuse controls before any message storage or mail, across every path that reaches the handler. If CloudFront enforces the control, validate trusted origin identity at the API or handler, and keep the shared API throttle as a backstop. Test that excess traffic from one client leaves another client's capacity available and that unauthorized origin access is denied.

### L-01 · Current contact archive objects have no automatic expiration

**Low · High confidence in the synthesized intent.** Accepted messages create unique S3 objects containing contact details, message text, IP metadata, and user-agent strings. The bucket is retained on stack deletion and automatically expires only noncurrent versions. Current records can persist until deliberate deletion, increasing the data available to a future privileged compromise or accidental disclosure. The bucket is private, encrypted, and TLS-only. This is a data minimization concern without a stated retention requirement. [Stored fields](../../backend/apps/contact/src/contact.service.ts#L43-L54) · [Object key and write](../../backend/apps/contact/src/adapters/s3-message-store.ts#L15-L29) · [Bucket configuration](../../infra/lib/constructs/contact-service.ts#L33-L42) · [S3 lifecycle semantics](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-rules.html)

**History, reach, and remediation.** Inherited from `acac00a`. One production storage call site writes to one archive. Determine a retention period tied to operational use, omit unneeded metadata, and add lifecycle assertions for current and noncurrent versions. Existing tests cover unique keys, encryption, and private storage. [S3 adapter tests](../../backend/apps/contact/src/adapters/s3-message-store.spec.ts#L15-L36) · [Bucket assertions](../../infra/test/portfolio-stack.test.ts#L76-L102)

### L-02 · Development media serving has incomplete filesystem containment

**Low · High confidence in the code. Exposure requires access to the developer server and a readable sibling path sharing the media directory prefix or an escaping link.** The media plugin uses a string prefix check for the normalized path. The check ignores path-component boundaries and the eventual filesystem target. File metadata and reads follow links. This can serve readable local files outside the intended directory when the prerequisites hold. [Vite middleware](../../frontend/vite.config.ts#L24-L45)

**History, reach, and remediation.** One development-only middleware registration, inherited from `acac00a`. Enforce containment relative to the canonical media directory, handle invalid URL decoding, and reject or contain symlinks and junctions. Use temporary fixtures to assert that the middleware serves approved media and rejects out-of-root candidates. The frontend suites have no middleware containment test. [Vite registration](../../frontend/vite.config.ts#L50-L61)

### L-03 · Asset publishing can upload bytes outside the intended tree

**Low · High confidence in the script and AWS CLI behavior.** The operator-run sync publishes the local media tree to a public CloudFront prefix and excludes only the README. The AWS CLI follows local symlinks by default, so a link under `assets/` can cause files outside the public media tree to be published. The relevant prerequisite is a link in the operator's source tree and a credentialed sync. The tracked tree contains only the media README. [Asset sync](../../scripts/assets-sync.mjs#L57-L75) · [CloudFront asset route](../../infra/lib/constructs/static-site.ts#L145-L153) · [AWS CLI symlink default](https://docs.aws.amazon.com/cli/latest/reference/s3/sync.html#options)

**History, reach, and remediation.** One manual `assets:sync` entry point and one public destination prefix. The behavior is inherited from `acac00a` and persists in the `a015fc9` refactor. The script also prunes destination files by default, so a partial local media tree can remove deployed content. Disable symlink following and use an explicit public-file manifest or validated staging directory. Make pruning opt-in and reject empty-source pruning. Assert upload arguments and inclusion rules using a stubbed CLI. [Root scripts](../../package.json#L16-L21) · [Media publishing instructions](../../assets/README.md#L1-L6)

### L-04 · The local contact listener can expose developer-backed AWS side effects

**Low · High confidence in configuration.** The development backend listens without an explicit hostname. On a reachable workstation with the optional `MESSAGES_BUCKET` mode enabled and AWS credentials available, peers can reach a contact handler using developer credentials outside the deployed API Gateway throttle. Default console mode performs no AWS calls. [Local listener](../../backend/libs/common/src/bootstrap.ts#L47-L51) · [Mode selection](../../backend/apps/contact/src/contact.config.ts#L21-L39) · [Adapter wiring](../../backend/apps/contact/src/contact.module.ts#L18-L31)

**History, reach, and remediation.** One local listener and one POST route, with the listener inherited from `acac00a`. `7cf802c` added repo-root `.env` loading to the local runner. Bind to loopback by default and require an explicit network bind for shared development. Assert the default bind and the separate cloud-adapter opt-in. [Dev runner](../../backend/scripts/dev.mjs#L8-L13)

## Test coverage and blast radius

| Component | Existing test result | Security-relevant gaps |
| --- | --- | --- |
| Backend | 3 suites, 11 tests passed | Recipient ownership and send limits, disabled defaults outside mocks, local bind policy |
| Frontend | 9 suites, 52 tests passed | Contact submission before hydration, containment in developer media serving |
| Infrastructure | 1 suite, 23 tests passed | OIDC permissions across jobs, effective deploy role scope, ingress enforcement, archive expiration, assets sync |
| **Total** | **13 suites, 86 tests passed** | Coverage percentages were not measured. |

Each component ran through its normal `pnpm.cmd --filter @portfolio/<component> test` entry point. Backend tests initially failed at startup because the Windows sandbox identity could not use SWC's native cache. The suite passed with normal Windows cache access. Infrastructure assertions synthesized against test fixtures.

| Boundary | Direct reach in this checkout | Wider consequence |
| --- | --- | --- |
| GitHub OIDC and CDK | 1 deploy job, 1 federated role, 1 target stack, 4 mutable action references in the production job | Bootstrap role and account permissions determine the AWS impact. |
| Contact API | 2 ingress paths, 1 public route, 1 production `submit` caller | Per accepted request, up to 1 archive write and 2 SES send attempts. |
| Shared validation | 2 production call sites, browser form and backend validation pipe | Backend validation runs independently of the browser UI. |
| Contact prerender | 1 contact form, 1 content route with submitted fields, 1 CloudFront viewer-request rewrite association | URL and collection exposure depends on how the page is loaded and observed. |
| Media boundaries | 1 local middleware and 1 asset sync script | Each can affect multiple readable files under its respective prerequisites. |

## Existing controls and remaining verification

- The backend applies the shared schema server-side, drops honeypot submissions before external side effects, and persists accepted data before notifications. SES uses structured recipients and plain-text content. HTTP API v2's pinned Lambda adapter populates `req.ip` from API Gateway's event context. The value's accuracy as an end-user address across the deployed proxy chain requires live configuration evidence. [Validation pipe](../../backend/apps/contact/src/contact-validation.pipe.ts#L10-L21) · [Contact service](../../backend/apps/contact/src/contact.service.ts#L35-L68) · [SES adapter](../../backend/apps/contact/src/adapters/ses-mailer.ts#L10-L23)
- The frontend renders response text through React and escapes `<` in the JSON-LD serialization. The sitemap generator XML-escapes its URLs. The CloudFront managed security headers apply, with a site-specific Content Security Policy still listed on the roadmap. [Contact error rendering](../../frontend/src/components/contact/ContactForm.tsx#L159-L162) · [JSON-LD](../../frontend/src/components/seo/PersonJsonLd.tsx#L20-L27) · [Sitemap escaping](../../frontend/scripts/prerender.mjs#L74-L79) · [Security roadmap](../../ROADMAP.md#L76-L81)
- The public site uses a private S3 origin with CloudFront Origin Access Control. The API behavior is HTTPS-only and uncached. The contact Lambda role can write to its archive and has a sender-address condition on SES. The PR verification workflow uses read-only GitHub repository permission and has no AWS OIDC permission. [CDK routing](../../infra/lib/constructs/static-site.ts#L124-L163) · [Lambda IAM](../../infra/lib/constructs/contact-service.ts#L81-L89) · [PR workflow](../../.github/workflows/ci.yml#L3-L20)

The lead reviewer used local source, Git comparisons and blame, direct-caller counts, dependency source spot checks, and existing tests. The findings describe code and configuration at the reviewed commit. Live AWS and GitHub settings, SES status, traffic, secret values, production artifacts, deployed policy drift, and registry advisory feeds were outside the review. Overall confidence is high for the source behavior cited and moderate for the effective production risk, which depends on those settings.
