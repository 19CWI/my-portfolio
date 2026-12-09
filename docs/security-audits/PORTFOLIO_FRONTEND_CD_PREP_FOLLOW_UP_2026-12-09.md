# Portfolio frontend CD preparation security review follow-up

**Review date** December 9, 2026

**Comparison** `d28ef8614edfb8d728c0dee0b738c4807233e192..6a817858a229bce02b2d915f9ead613ad2b1b58d` on `feat/frontend-cd-prep`. The branch merge base with local `origin/main` remains `441fccb`. [Original differential review](PORTFOLIO_FRONTEND_CD_PREP_DIFFERENTIAL_REVIEW_2026-12-09.md)

## Recommendation

**Approve the preparation branch. Make the empty-bucket publication path a G3 activation requirement.** The original upload, artifact, freshness, CSP and IAM fixes are present. The follow-up found one medium rollout blocker and three low issues or residual risks. The current workflow still performs only the manual OIDC probe. G1 can proceed for the existing populated stack using the original change-set checks. The exact-bucket toolkit update and live policy read-back remain prerequisites for G3. [Current workflow](../../.github/workflows/cd-frontend.yml) · [G1 and toolkit rollout](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1611-L1620) · [G3 activation](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1742-L1758)

## Original findings

| Finding | Disposition | Evidence |
| --- | --- | --- |
| M-01 · Changed pages skipped by sync | **Fixed for the original failure.** Recursive copy uploads mutable shell files unconditionally. The AWS stub verifies the command and that a retry repeats publication. The old record can persist after a partial write, tracked below. | [Upload sequence](../../scripts/frontend-deploy.mjs#L124-L178) · [Retry test](../../scripts/frontend-deploy.test.mjs#L274-L318) |
| M-02 · Links and reserved release prefix | **Fixed for extracted-tree publication.** The file walk rejects linked entries, recursive uploads disable link following, and the root copy excludes the release prefix. Archive validation is specified for G3. The digest still includes excluded media paths, tracked below. | [File walk](../../scripts/build-digest.mjs#L14-L29) · [Publisher](../../scripts/frontend-deploy.mjs#L69-L75) · [G3 archive validation](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1742-L1750) |
| M-03 · Off-main commits and stale deploy controls | **Fixed in the helper for the current component inputs.** The candidate must be reachable from fetched main, and changes to the listed controls supersede older component builds. The real workflow trigger remains to be wired. | [Paths and ancestry](../../scripts/cd-freshness.mjs#L25-L86) · [Git regression tests](../../scripts/cd-freshness.test.mjs#L209-L259) |
| L-01 · Report-only CSP accepted by the gate | **Fixed for a single response.** The publisher and credential-free CLI mode reject report-only and non-2xx responses. Binding both checks to the same response remains a low issue below. | [Header parser and CLI](../../scripts/csp-coverage.mjs#L183-L250) · [Deploy refusal tests](../../scripts/frontend-deploy.test.mjs#L103-L120) |
| L-02 · Media deny and exact bucket disagree | **Fixed in the template.** The unconditional deny covers the exact bucket and the broader pattern. The test exercises mismatched parameters, and live policy verification is pending. | [IAM statements](../../infra/bootstrap/toolkit.mjs#L138-L151) · [Mismatched parameters test](../../infra/bootstrap/policy.test.mjs#L1524-L1540) |
| L-03 · Retired pages stay public | **Manual mitigation planned.** Targeted deletion protects shared media and is appropriate for a low-volume site. A formerly published page can still need removal. Document the operation after the new release is live, invalidate both the public route and HTML object, and verify the retired content is gone. | [G3 operator steps](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1751-L1753) · [Viewer rewrite](../../infra/lib/constructs/static-site.ts#L66-L89) |

## Findings and residual risks

### F-01 · The new 2xx gate blocks initial publication into an empty bucket

**Medium · High confidence from source and AWS behavior · `fafa02d`, `6a81785`.** The workflow plan calls for dispatching frontend CD after creating or recovering the stack. G1 leaves the bucket empty. The workflow samples `/about` before it assumes AWS credentials, and the publisher checks the same headers before any AWS call. The viewer function routes `/about` to a prerendered S3 object. With an empty origin, that request returns an error and the enforcing-header gate stops the deploy before it can create the page. This affects both direct and chained first publication when they use the planned gate. The existing populated site can continue through G1. The tests cover rejection on an error response, while the plan has no first-publication test or alternate readiness check. [Viewer rewrite](../../infra/lib/constructs/static-site.ts#L66-L89) · [S3 origin](../../infra/lib/constructs/static-site.ts#L216-L258) · [Publisher entry gate](../../scripts/frontend-deploy.mjs#L57-L67) · [Recovery plan](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1742-L1753) · [CloudFront missing-object behavior](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/http-403-permission-denied.html)

Choose a documented first-publication path that still verifies the enforcing policy and viewer routes. For example, make the policy check use a dedicated readiness response that exists before content publication, or validate the policy on the target distribution during an approved bootstrap. Exercise the path against a genuinely empty validation bucket before enabling G3.

### F-02 · The digest can include files the publisher excludes

**Low · High confidence · `1a1ffe3`.** The publisher rejects regular files under `_release/`, but accepts regular files under `assets/`. The digest hashes the whole tree while root publication excludes `assets/*`. The route and CSP scans also include eligible files in that directory. A build that accidentally contains media there can produce a misleading release digest or be refused for a page the publisher would skip. The current build separates media from frontend output, so this affects accepted future or nonstandard builds. One release record and the planned I1b comparison are affected. [Digest inputs](../../scripts/build-digest.mjs#L32-L41) · [Publisher validation and exclusions](../../scripts/frontend-deploy.mjs#L69-L75) · [Root copy](../../scripts/frontend-deploy.mjs#L138-L156) · [HTML scan](../../scripts/csp-coverage.mjs#L24-L37) · [Build configuration](../../frontend/vite.config.ts#L181-L185)

Reject build files in the media namespace before AWS access, or derive the digest, coverage checks and publication from the same file inventory. Cover a regular excluded file in the publisher regression tests.

### F-03 · Header status and policy can come from different responses

**Low · High source confidence · `fafa02d`.** The parser takes the first nonempty line as the status and scans the entire capture for the enforcing header. A capture with several HTTP response blocks can therefore take the status from one block and the policy from another. Proxy response headers can appear in curl output, and an informational response before the desired one can also cause a false refusal. Both the publisher and upcoming preflight use this parser. The tests cover single responses. [Parser](../../scripts/csp-coverage.mjs#L188-L210) · [Parser tests](../../scripts/csp-coverage.test.mjs#L282-L333) · [curl header behavior](https://curl.se/docs/manpage.html#--suppress-connect-headers)

Require a single final HTTP response block, or parse the final block and take both status and CSP from it. Test a multi-block capture. Apply the same rule in both preflight and the publisher.

### F-04 · An interrupted upload can leave the prior release record visible

**Low at this revision · High source confidence · Inherited from `307072d`.** The retry test confirms that a rerun will write the record only after completing all earlier steps. When a deploy fails after writing some live objects, the previous record is still readable even though its build may no longer match the origin. Planned I1b compares the recorded digest and edge compatibility to decide whether to deploy again. If the desired build matches the prior record, that check can consider the frontend current while it serves a mixed tree. The current failure tests verify that no new record is written. [Upload and final record](../../scripts/frontend-deploy.mjs#L138-L206) · [Failure and retry tests](../../scripts/frontend-deploy.test.mjs#L245-L318) · [I1b completion decision](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2083-L2099)

Before I1b treats the record as live-state evidence, give the consumer an explicit incomplete state covering the first mutation through publication and invalidation, or independently verify the active release. Test recovery with an existing record and a failed deployment that has already changed part of the site.

## G3 implementation handoff

The G3 amendments specify pre-extraction archive checks, deploy-control push paths and `--require-enforcing`. The later implementation checklist still lists only build paths and shows the preflight without the strict flag. Make the executable workflow and its tests reflect the amended requirements. When I4 adds privileged infra controls, include its own workflow and helper paths in the freshness decision. The current infra path set includes frontend and backend controls only. [G3 amendments](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1742-L1753) · [Later checklist](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1802-L1812) · [Infra path set](../../scripts/cd-freshness.mjs#L47-L61)

## Verification and scope

Reviewed all 13 files in the six-commit follow-up, covering 702 additions and 49 deletions. Compared the AWS transfer sequence, header acceptance and Git eligibility checks against the previous snapshot and traced their callers. The compact toolkit measured **45,203 bytes**. Git reported signatures on all 11 branch commits with unknown local trust. The diff whitespace check flagged only the two Markdown hard line breaks in the committed original audit.

The full `pnpm check` passed with cached pnpm **11.23.0**. It ran **230 passing tooling tests** with one expected skip for the absent CD push trigger, replayed all 10 Turbo tasks from cache, and passed the final CSP coverage check. A separate uncached run passed **108 infrastructure tests**. Review scope was local. G3 and I1b were reviewed as planned integration, with live environment protection, IAM, production headers and empty-bucket publication still unverified.
