# Portfolio frontend CD differential security review

**Reviewed December 9, 2026** · `d51d173b71fa5fe7a5419a325b187c5e98766eea` → `d3d147591a33698e14ea53316bcf254d0f1afbd5`

**Overall risk — Medium. Recommendation — Conditional.** Resolve the first-publication retry gap and require a genuinely newer run before treating a superseded deployment as successful. Both findings affect availability or release integrity for the single production frontend. The reviewed changes preserve the repository, workflow, environment, and ref constraints on the AWS role.

| Critical | High | Medium | Low |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 2 | 1 |

Reviewed all 14 changed files across 10 commits. All 254 local tooling tests passed. Three finding-specific cases lack coverage. The AWS and GitHub production behavior remains an integration check.

## Findings

### CD-01 · Medium · An interrupted first publication can block both retry modes

Commit `3854a9b` adds the 403/404 allowance with a bucket sentinel guard. Commit `0098643` makes the guard reachable through frontend CD and uses `/about` for the readiness probe. The publisher refuses first publication if either the root `index.html` or the release record exists. The default workflow requires `/about` to return 2xx. CloudFront rewrites that route to `/about/index.html`, which is a different key. The publisher copies the root and prerendered pages in one recursive S3 operation and writes the release record only after invalidation and pruning. [First-publication guard](../../scripts/frontend-deploy.mjs#L133) · [Page copy and record](../../scripts/frontend-deploy.mjs#L188) · [Live probe](../../.github/workflows/cd-frontend.yml#L136) · [Route rewrite](../../infra/lib/constructs/static-site.ts#L67)

If the copy stops after writing the root page and before writing `/about/index.html`, the bucket has the root sentinel, no release record, and no page at the readiness URL. First-publication mode rejects the sentinel, and ordinary mode rejects the error response. The first release remains incomplete and the runbook's dispatch instructions cannot recover it. This is a source-level availability finding with one production publisher call site. The tests cover an empty bucket, individual sentinels and a generic retry. They do not model the state left by an interrupted bootstrap. [Publisher tests](../../scripts/frontend-deploy.test.mjs#L320) · [First-publication cases](../../scripts/frontend-deploy.test.mjs#L456)

Make bootstrap resumable with a deployment-owned pending marker that records the intended release and target before page writes. Keep the enforcing CSP check and the guard for a completed release. Exercise recovery after a partial page copy on a validation target, including the case where `/about` still returns an error.

### CD-02 · Medium · Successor matching can credit the run being skipped

Commit `90f8e02` remedies R-02 for linear history. It gets the superseding SHA from a path-limited `git log`, then treats every SHA in `<superseding>..origin/main` as newer. Git can simplify a merge to its topic parent when the selected paths match that parent's tree. The two-dot revision range then includes commits reachable from `origin/main` that are outside the topic commit's ancestry, including commits from the main side that predate the merge. The Actions query returns only head SHAs and accepts any status, so a current or earlier run on one of those commits can satisfy the check. The skip outputs the superseding SHA and bypasses all publication steps. [Freshness search](../../scripts/cd-freshness.mjs#L77) · [Successor lookup](../../scripts/cd-freshness.mjs#L101) · [Skip output](../../scripts/cd-freshness.mjs#L185) · [Git history simplification](https://git-scm.com/docs/git-log#_history_simplification) · [Git revision ranges](https://git-scm.com/docs/git-rev-list#_description)

When no real replacement has been scheduled, the older deployment can conclude successfully while the newer frontend remains unpublished. This affects the direct frontend job. Chained mode fails before checking for a successor. The positive successor tests and the older-SHA rejection test use linear history with a stubbed Actions response. The repository's own baseline merge demonstrates the relevant history behavior. For the publisher path, Git's default path history returns topic commits from PR #40, while the first-parent view identifies merge `d51d173`. [Direct and chained paths](../../.github/workflows/cd-frontend.yml#L107) · [Successor tests](../../scripts/cd-freshness.test.mjs#L327)

Anchor eligibility to the first `main` integration point for the superseding change. Require the candidate to be at or after that point on `main` and exclude the current run by ID. Report the matched run ID and SHA so the operator can verify the handoff. Cover a divergent merge with earlier main-side runs in the regression tests.

### CD-03 · Low · The checksum gate does not bind its result to the extracted file

Commit `0098643` produces a checksum manifest that normally names `site.tar`. The deploy step treats the downloaded manifest as the list of files to verify, then independently chooses the fixed path `site.tar` for extraction. A misgenerated manifest naming another file can yield a successful checksum check without a digest comparison for the bytes passed to `tar`. The pinned same-run artifact and the separate entry-type and path checks limit the impact. This is a release integrity guard gap with one production consumer. [Artifact creation](../../.github/workflows/cd-frontend.yml#L71) · [Verification and extraction](../../.github/workflows/cd-frontend.yml#L124) · [Archive checks](../../scripts/artifact-archive.mjs#L21)

Compare a validated expected digest to the digest of the exact `site.tar` path passed to the archive helper. A single digest output from the build job would remove the manifest's filenames from the check. Add a test that fails when the manifest omits `site.tar`. Current workflow tests verify the shell command sequence, and the archive tests start at the tar entry checks. [Workflow assertions](../../scripts/deploy-workflow.test.mjs#L566) · [Archive tests](../../scripts/artifact-archive.test.mjs#L55)

## What changed

All commits in the range are dated December 9, 2026. The baseline is the G1 merge that transferred site-file publication from CloudFormation to the isolated publisher. The baseline workflow was a manual OIDC identity probe with no production publication step.

| Commit | Change |
| --- | --- |
| `96e9f3d` | Recorded the G1 release and exact-bucket toolkit update. |
| `f30265a` | Extracted CSP and status from the final response block. |
| `3854a9b` | Added first publication for a new or recovered origin. |
| `13d60ff` | Rejected build files under `assets/` before AWS access. |
| `9ed85df` | Added tar entry checks before extraction. |
| `0098643` | Activated frontend CD with a separate build and approved production deploy job. |
| `9847b52` | Added operating instructions and the first-publication dispatch. |
| `90f8e02` | Added a successor existence check before green direct skips. |
| `bef3256` | Documented toolkit and Route 53 checks after target replacement. |
| `d3d1475` | Added the third preparation audit and recorded R-01 and R-02 dispositions. |

| Changed file | Added | Removed | Review risk and scope |
| --- | ---: | ---: | --- |
| `.github/workflows/cd-frontend.yml` | 149 | 27 | High · Activation, event and role scope, artifact transfer, and production writes |
| `scripts/artifact-archive.mjs` | 74 | 0 | High · Filesystem and archive input in the deploy job |
| `scripts/cd-freshness.mjs` | 106 | 39 | High · Main ancestry, successor lookup, and deploy eligibility |
| `scripts/csp-coverage.mjs` | 45 | 17 | High · Live policy evidence and allowed response status |
| `scripts/frontend-deploy.mjs` | 72 | 10 | High · Bucket checks and publication entry point |
| `README.md` | 114 | 5 | Medium · Release workflow and production recovery |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 46 | 2 | Medium · Production rollout evidence and review dispositions |
| `infra/bootstrap/README.md` | 4 | 1 | Medium · Retargeting least-privilege IAM bindings |
| `scripts/artifact-archive.test.mjs` | 162 | 0 | Low · Tar fixture and command coverage |
| `scripts/cd-freshness.test.mjs` | 118 | 2 | Low · Git and successor-response coverage |
| `scripts/csp-coverage.test.mjs` | 92 | 0 | Low · Multi-response headers and first-publication CLI coverage |
| `scripts/deploy-workflow.test.mjs` | 279 | 60 | Low · Workflow topology, permissions and ordering assertions |
| `scripts/frontend-deploy.test.mjs` | 146 | 1 | Low · S3, header and CLI fixtures |
| Previous preparation audit ending in `C0A5352.md` | 121 | 0 | Low · Prior findings and supporting evidence |
| **Total** | **1,528** | **164** | **14 files** |

## Trust boundaries and blast radius

The baseline CI runs with read-only permissions for pull requests. The manual infrastructure release creates a fingerprinted CloudFormation assembly, with approval and application handled through the existing operator roles. At the baseline, the frontend workflow only requested OIDC and queried STS identity. At the tip, the build runs without AWS role access and hands its artifact to the approved `prod` job. The entire deploy job has `id-token: write`, including checkout, download, extraction and CSP preflight. The later credentials action obtains and exports the AWS credentials. The archive therefore crosses into an OIDC-enabled job before those credentials are exported. The build and deploy use pinned actions and same-run artifacts. [CI](../../.github/workflows/ci.yml#L3) · [Infrastructure release build](../../.github/workflows/deploy.yml#L21) · [Frontend CD permissions](../../.github/workflows/cd-frontend.yml#L48) · [GitHub deployment environments](https://docs.github.com/en/actions/concepts/workflows-and-actions/deployment-environments)

The unchanged IAM template requires the configured audience and exact OIDC subject with `prod`, the expected workflow file and `refs/heads/main`. The frontend role lists and writes to the exact site bucket in the owning account, deletes only `static/*`, and has an explicit media mutation deny. Reads of the viewer function and writes to the invalidation API are scoped to configured resources. CloudFront uses OAC for the private, versioned origin and receives the routes and response headers policy from the stack. The publisher stages bundles, copies pages, waits for invalidation, prunes only the static prefix, and writes the release record last. The production guard depends on the probed domain and the stack outputs identifying the same distribution. R-01's documented policy and DNS read-back address that premise operationally. [OIDC trust](../../infra/bootstrap/toolkit.mjs#L30) · [Role grants](../../infra/bootstrap/toolkit.mjs#L137) · [Origin and behavior configuration](../../infra/lib/constructs/static-site.ts#L166) · [Recovery runbook](../../README.md#frontend-cd)

| Changed surface | Direct production callers at `d3d1475` | Downstream effect |
| --- | --- | --- |
| `cd-freshness` CLI | 1 workflow step with direct and chained modes | Gates every later frontend deploy step. Backend and infra modes have no production workflow caller in this snapshot. |
| `successorRun` | 1 call from the freshness CLI | Direct skip decision and operator guidance. |
| Archive CLI and `extractArchive` | 1 workflow step and 1 internal CLI call | Populates `frontend/dist` consumed by both CSP preflight and publication. |
| Strict CSP parser | 2 call sites, the strict CLI and `liveCspProblems` | Governs both CSP gates in frontend CD. The CLI's template mode also has three entry points, the release workflow, `test:csp`, and Lighthouse preview. |
| `deploySite` and `presentKeys` | 1 CLI caller of `deploySite`, 1 internal caller of `presentKeys` | One site origin, one distribution, one viewer function and one public release record. |

All counted surfaces fall in the review skill's 1–5 direct-caller band. Their downstream reach includes the whole public site. The workflow's public push, dispatch and reusable triggers converge on one deploy job and one `prod-write` queue. An eventual caller of `workflow_call` will need its own integration review.

## History and previous findings

- Blame attributes the replaced identity probe to `69c0310`. Git history traces the baseline copy behavior to `4d43c7a`, extracted-tree and reserved-prefix checks to `1a1ffe3`, main ancestry and deploy control paths to `d9456ea`, and the enforcing 2xx gate to `fafa02d`. The exact-bucket grants and independent media deny came from `7862409` and `f610e65`. The reviewed range preserves these controls, with the explicitly opted-in first-publication response exception.
- **F-01:** First publication is implemented for an empty origin. CD-01 records the remaining interruption case. **F-02:** Builds with files under `assets/` fail before AWS access. **F-03:** The final response supplies both status and CSP, and the strict path still rejects report-only or duplicate enforcing headers. **F-04:** An older release record can survive a failed write and describe stale state. The plan still blocks I1b from trusting it until a pending state or equivalent verification is added. [Prior report](PORTFOLIO_FRONTEND_CD_PREP_DIFFERENTIAL_REVIEW_2026-12-09_C0A5352.md) · [I1b requirement](../../docs/superpowers/plans/2026-12-02-publication-and-cicd.md#task-i1b-deployment-state-fourth-review-finding-1-fifth-review)
- **R-01:** The runbook now directs the operator to re-point the toolkit, read both role policies back, and compare the Route 53 alias target with the replacement distribution before dispatching. **R-02:** The new query fails closed when the API errors or returns an empty eligible set. CD-02 records the remaining false-positive candidate case. [Runbook and prior dispositions](../../docs/superpowers/plans/2026-12-02-publication-and-cicd.md#differential-security-review-of-the-g-preparation-branch-2026-12-09)

## Verification and limits

- Used a focused review for 170 tracked JS, TS, workflow, Python, Terraform and shell source files across 234 tracked paths. Reviewed the full diff and traced workflow, filesystem, policy, and publishing entry points. Compared the baseline and tip with Git object reads, then used blame, pickaxe history and production caller searches. The checkout's tracked content matched `d3d1475` before testing.
- Ran the complete local tooling test set with Node 26.14.0 on Windows. **254 passed, 0 failed, 0 skipped.** Parsed the workflow YAML and confirmed the three triggers, the two jobs, and `queue: max`. Production scheduling, review requirements, live role bindings, AWS responses, and Linux runner behavior still require integration verification. Local tar coverage used bsdtar 3.8.9.
- Module coverage includes existing and changed lines. Workflow control coverage comes from local assertions. The publisher's top-level CLI execution remains uncovered, while invocation parsing and the injected publisher are covered.

| Changed JavaScript module | Lines | Branches |
| --- | ---: | ---: |
| `artifact-archive.mjs` | 100.00% | 100.00% |
| `cd-freshness.mjs` | 98.55% | 90.32% |
| `csp-coverage.mjs` | 98.60% | 93.58% |
| `frontend-deploy.mjs` | 90.03% | 94.23% |

Source confidence is high for the three findings. The existing commit-range whitespace check reports one extra blank line in the committed preparation audit. No production systems or settings were queried.

## Rollout recommendations

1. Resolve CD-01 and CD-02 before enabling first publication and relying on green direct skips. After fixes, use a validation target for interrupted first publication and verify that a direct skip identifies an independently scheduled successor.
2. Bind the expected digest to the extracted artifact and preserve the archive-entry and CSP guards. Confirm the `prod` environment and role bindings before enabling the writer.
3. Document recovery from the one-day artifact expiry. Build artifacts can expire while a job awaits approval or an infrastructure release. A fresh dispatch or full rerun rebuilds the artifact when rerunning only the deploy job would reuse the expired artifact. [Artifact retention](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts) · [Workflow reruns](https://docs.github.com/en/actions/how-tos/manage-workflow-runs)
4. Keep F-04 as an I1b acceptance criterion and verify that a partial upload following a published release appears as pending to its consumer.
