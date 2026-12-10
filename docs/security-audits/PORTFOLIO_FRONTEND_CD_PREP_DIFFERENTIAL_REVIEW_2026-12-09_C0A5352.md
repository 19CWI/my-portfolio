# Portfolio frontend CD preparation differential security review

**Review date** December 9, 2026

**Reviewed range** `441fccb1ccd86181051a91ec35c2dbcb0cabeb1a..c0a53524f416fdf25e65090ff34451d7b8754577` on `feat/frontend-cd-prep`

**Recommendation** Conditional approval for preparation on the existing populated stack. Before enabling the production writer, verify first publication and recovery against a newly provisioned target, including the toolkit bindings. Add a recovery path for direct deploys that skip without a confirmed successor. The reviewed workflow is still the manual OIDC probe.

| Severity | Open at the reviewed tip | New in this review |
| --- | ---: | ---: |
| Critical | 0 | 0 |
| High | 0 | 0 |
| Medium | 2 | 1 |
| Low | 5 | 1 |

**Overall risk** Medium. Reviewed all 17 changed files, including six production files. The branch adds a deployment path that controls the public origin, but the reviewed GitHub workflow only exercises identity. Five earlier findings have fixes at this tip. Three areas still need integration coverage before activation: first publication and retargeting, freshness and successor scheduling, and the artifact-to-live-edge rollout. The Markdown reports committed earlier in the branch are preserved. [Original review](PORTFOLIO_FRONTEND_CD_PREP_DIFFERENTIAL_REVIEW_2026-12-09.md) · [Previous follow-up](PORTFOLIO_FRONTEND_CD_PREP_FOLLOW_UP_2026-12-09.md)

## Findings

References below use file paths and line numbers at `c0a5352` unless a different revision is named.

### R-01 · Medium · A recreated stack requires the toolkit to be updated before first publication

**New · High source confidence · `a2f5730`, `307072d`, `7862409`**

The recovery instructions say to dispatch frontend CD with the first-publication option after stack creation or recovery. The publisher resolves `SiteBucketName` and `DistributionId` from the current application stack. The frontend role grants S3 access to the separately configured physical bucket and CloudFront invalidation access to the separately configured distribution. If recovery creates a new bucket or distribution, a toolkit still configured for the old resources lacks authorization for the corresponding step. With a stale bucket binding, the planned initial list check or upload fails. With only a stale distribution binding, the upload can succeed and invalidation can fail, leaving an unfinished release. The infra planner's release-record read is also bound to the configured bucket. Recovery that reuses both physical IDs avoids this mismatch. [Publication plan, lines 1750–1793](../superpowers/plans/2026-12-02-publication-and-cicd.md) · `scripts/frontend-deploy.mjs:L77–95,L124–190` · `infra/bootstrap/toolkit.mjs:L73–76,L138–152,L170–175` · `infra/lib/portfolio-stack.ts:L111–115`

Keep the exact-resource scope. Add an explicit post-create or post-replacement step to reconcile the toolkit parameters and read back both role policies before publication. Verify that the CSP probe reaches the intended distribution. Exercise recovery with a changed bucket or distribution ID. The policy tests intentionally exclude a second matching bucket, and the deploy tests stub AWS calls without modeling stale policy bindings. `infra/bootstrap/policy.test.mjs:L1480–1540` · `scripts/frontend-deploy.test.mjs:L160–241`

### R-02 · Low · A direct deployment can skip without a replacement run

**New · High confidence in the differing rules · `3c82bcc`, `d9456ea`**

The helper uses path-filtered Git history to identify a newer commit, and the planned direct workflow reports success when it skips on that result. GitHub evaluates a push trigger using the net file changes between the old and new branch tips. The same path list can therefore produce different answers. For example, if a permitted multi-commit update changes and restores a monitored file within one push, the Git history can mark the queued deployment as superseded even though no monitored file changed in the push's final tree. GitHub also limits the files it considers in a large diff, a future concern for this 231-file snapshot. A queued release can be left unpublished, including a release carrying a security fix. The planned chained path fails visibly under the same condition. The path-equality test covers configured strings and currently skips because the probe has no push trigger. `scripts/cd-freshness.mjs:L70–87,L121–137` · `scripts/cd-freshness.test.mjs:L296–315` · [GitHub push diff and path filters](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#git-diff-comparisons)

Keep the main-ancestry check. Treat net-identical deployment inputs as equivalent where that preserves the component's versioning requirements. For a genuinely superseded run, surface a visible failure or reconcile against a confirmed successor run when no successor was scheduled. Cover the net-identical case and the missing-successor case before relying on a green skip as release evidence. The ordinary merge and squash flow lowers the likelihood of the multi-commit case.

### F-01 · Medium · The standard readiness gate blocks an empty origin

**Previously reported · High confidence · `a2f5730`, `fafa02d`**

CDK leaves a new site's bucket empty. The viewer function sends `/about` to a prerendered origin object. A missing object can return an error, and the publisher demands a 2xx response before it reaches AWS. That creates a publication deadlock for a new empty bucket under the reviewed code. The plan specifies a separate first-publication mode for G3. The tests at this tip cover refusal on a non-2xx response. Verify first publication and retry after an interrupted first upload on an empty validation target before activation. `infra/lib/constructs/static-site.ts:L66–89,L216–271` · `scripts/csp-coverage.mjs:L188–208` · `scripts/frontend-deploy.mjs:L57–67` · [CloudFront and missing S3 objects](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/http-403-permission-denied.html)

### Other open findings and residual risks

| ID | Severity | Evidence and disposition at the reviewed tip |
| --- | --- | --- |
| F-02 | Low | The digest and CSP scans can include build files under `assets/`, which the root upload excludes. Reject that build namespace or share a single inventory. The normal Vite build writes bundles under `static/`. `1a1ffe3`, `scripts/frontend-deploy.mjs:L69–75,L140–156`, `scripts/build-digest.mjs:L32–41`. |
| F-03 | Low | The enforcing parser reads status from the first nonempty line and searches all blocks for the policy. Bind status and policy to one final response in both callers. `fafa02d`, `scripts/csp-coverage.mjs:L188–208,L242–251`. |
| F-04 | Low | A failed deployment can update objects while leaving the prior release record readable. The tests cover withholding a new record and retry order. Before I1b uses the record to make deployment decisions, require a pending state or verify the active release independently. `307072d`, `scripts/frontend-deploy.mjs:L124–207`, `scripts/frontend-deploy.test.mjs:L245–318`. |
| L-03 | Low | Root publication leaves retired HTML in S3, where a direct object path can still serve it. The baseline also retained mutable shell objects. The plan calls for targeted removal and invalidation of the public and object paths. This is a manual removal obligation for previously published content. `a2f5730`, `307072d`, `scripts/frontend-deploy.mjs:L138–156`, plan lines 1769–1773. |

The later checkout contains changes for F-01 through F-03 after `c0a5352`. Those later implementations require their own verification. F-04 remains a requirement for the release-record consumer.

## What changed

All 12 commits in this range are dated December 9, 2026.

| Sequence | Commits | Security-relevant change |
| --- | --- | --- |
| Preparation | `a2f5730`, `307072d`, `3c82bcc` | Move publication out of CloudFormation and introduce the publisher, digest, CSP extraction and freshness guard. |
| First IAM tightening | `7862409`, `d28ef86` | Bind pipeline site permissions to one physical bucket and update the rollout plan. |
| Review fixes | `4d43c7a`, `1a1ffe3`, `d9456ea`, `fafa02d`, `f610e65` | Copy shell files unconditionally, validate the file set, require main ancestry and current controls, enforce live CSP and preserve the media deny. |
| Review records | `6a81785`, `c0a5352` | Record findings, dispositions and follow-up gates. |

| File | Added | Removed | Triage |
| --- | ---: | ---: | --- |
| `infra/bootstrap/toolkit.mjs` | 25 | 7 | High · IAM and account/resource boundaries |
| `infra/lib/constructs/static-site.ts` | 3 | 23 | High · removal of the publication path |
| `scripts/frontend-deploy.mjs` | 239 | 0 | High · S3 mutation and CloudFront invalidation |
| `scripts/cd-freshness.mjs` | 140 | 0 | High · release eligibility and stale plans |
| `scripts/csp-coverage.mjs` | 88 | 21 | High · live security-policy evidence |
| `scripts/build-digest.mjs` | 42 | 0 | High · filesystem inventory and release integrity |
| `infra/bootstrap/policy.test.mjs` | 134 | 7 | Low · policy assertions |
| `infra/test/flag-decisions.ts` | 0 | 2 | Low · synthesized flag expectations |
| `infra/test/portfolio-stack.test.ts` | 23 | 2 | Low · construct assertions |
| `scripts/build-digest.test.mjs` | 61 | 0 | Low · digest fixtures |
| `scripts/cd-freshness.test.mjs` | 316 | 0 | Low · Git repository and CLI fixtures |
| `scripts/csp-coverage.test.mjs` | 55 | 0 | Low · header and CLI fixtures |
| `scripts/frontend-deploy.test.mjs` | 410 | 0 | Low · publication command and failure fixtures |
| `infra/bootstrap/README.md` | 18 | 8 | Low · toolkit documentation |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 139 | 16 | Medium · rollout requirements |
| Original differential review | 122 | 0 | Low · review record |
| Previous follow-up review | 56 | 0 | Low · review record |
| **Total** | **1,871** | **86** | **17 files** |

## Baseline, trust boundaries and blast radius

At the baseline, the CloudFormation deployment provider staged hashed bundles first, pruned only under `static/`, then uploaded mutable shell files and requested a wildcard invalidation. The site bucket used private CloudFront origin access and retained versioned objects. Following the transfer of publication responsibility, `StaticSite` still synthesizes routes, headers and origin access from the build. The new publisher checks the live headers and viewer routes, copies files, waits for invalidation, prunes static bundles, and writes the release record last. IAM independently restricts media mutation. The build inventory and commit identity cross into the publishing boundary, and the CSP response and function table represent live edge state. `441fccb:infra/lib/constructs/static-site.ts:L166–300` · `c0a5352:scripts/frontend-deploy.mjs:L57–208`

| Surface | Production entry points in the audited tree | Downstream reach |
| --- | --- | --- |
| `StaticSite` | One instantiation in `PortfolioStack` | One public site bucket and distribution. The construct retains the edge configuration. |
| `deploySite` | One CLI call site | One site bucket, one distribution and one public release record. The probe invokes only the identity check. |
| `supersededBy` | One CLI call site, two execution modes | Frontend, backend and infra eligibility. Frontend and backend direct mode can report a skip. |
| `enforcingCspFromHeaders` | Two call sites, publisher and strict CSP CLI | One gate in the publisher and one for planned preflight. The existing synth path uses the non-strict template mode. |
| `coverageProblems` | Two call sites, CSP CLI and publisher | The CSP CLI is also reached by the existing release workflow, package check and Lighthouse preview. |
| `treeDigest`, `regularFiles`, `buildScripts` | One publisher call to each digest or script extractor, plus a second `regularFiles` call inside `treeDigest` | One inventory and release record. I1b is a planned consumer. |
| Exact site bucket grants | Two generated role policies | Frontend writer and infra planner. CloudFormation's application execution policy keeps its separate scope. |

Each surface has one or two direct production call sites. No reviewed surface has more than five. The high-risk paths still affect the complete public site and future release planning because the entry points converge on a single production target.

## History and prior dispositions

- Baseline blame traces the removed deployment resources to `acac00a` and the prerendered shell adjustment to `c5002bc`. Local synth showed seven removals, no additions, and changes to `SiteSiteBucket7CA177D5` and `CDKMetadata`. The outputs were identical and the bucket's deletion policy stayed `Retain`. The removed custom resources used the CDK default for `retainOnDelete`, which retains destination files. The synth comparison establishes the template delta. The rollout still needs a reviewed CloudFormation change set. [CDK BucketDeployment retention](https://docs.aws.amazon.com/cdk/api/v2/docs/aws-cdk-lib.aws_s3_deployment.BucketDeploymentProps.html)
- The broad site pattern dates to `4273b17`, which remediated earlier review findings. `ead8082` added GitHub deployment roles and `f465cfd` added the account restriction to their site grants. `7862409` narrows those two roles to the exact bucket. `f610e65` extends the unconditional media deny to the exact bucket while keeping the broader pattern deny. The reviewed diff preserves the account condition and OIDC trust. `441fccb:infra/bootstrap/toolkit.mjs:L69–71,L93–97,L136–171` · `c0a5352:infra/bootstrap/toolkit.mjs:L69–76,L93–98,L138–175`
- The original equal-size shell sync problem, extracted-tree link and reserved-prefix problem, and off-main or stale deployment-control problem were addressed by `4d43c7a`, `1a1ffe3` and `d9456ea`. The branch addressed single-response report-only acceptance in `fafa02d` and media deny drift in `f610e65`. The open findings above capture the remaining differences in behavior. [Previous follow-up](PORTFOLIO_FRONTEND_CD_PREP_FOLLOW_UP_2026-12-09.md)

## Verification and limits

- Ran the complete tooling suite on an archive of `c0a5352` with Node 26.14.0 and installed workspace dependencies. **230 passed, 0 failed, 1 skipped.** The skip was the missing push-trigger integration. Node coverage for the five changed JavaScript production modules was **97.28% lines and 92.74% branches**. Coverage measures the exercised modules, including unchanged lines. Live IAM enforcement and GitHub scheduling require integration verification. The frontend publisher's CLI entry point was uncovered.
- Ran all eight infrastructure test files on the pinned snapshot. **108 passed.** Synthesized the baseline and tip independently with the same local site and Lambda fixtures and compared their resource sets and outputs. This was a check-only synth.
- Used a focused review for 164 tracked JS, TS and workflow source files across 231 tracked paths. Examined all changed files, traced the immediate dependencies on Git, the filesystem, AWS and the planned GitHub workflow, and used blame and history searches for security-relevant removals and fixes. Source confidence is high for the identified behavior at the pinned tip. AWS role read-back, environment protections, actual production CSP, GitHub successor scheduling and live first publication remain unverified.
- The branch-range whitespace check reports two Markdown hard line breaks in the older committed audit. The requested worktree remains on `feat/frontend-cd`. The reviewed change range comes from the local prep ref and the first parent of merge `d51d173`.

## Rollout checklist

- [ ] Before enabling frontend CD, review the G1 change set and verify the exact site and distribution bindings in the live toolkit. Run first publication on an empty validation target, including recovery with changed physical IDs and an interrupted first upload.
- [ ] Before relying on successful direct skips, verify that the workflow can account for a missing successor. Keep the stale chained deployment failure visible.
- [ ] Before using the release record in I1b, test a partial upload with an existing record. Verify that the consumer detects an incomplete deployment.

