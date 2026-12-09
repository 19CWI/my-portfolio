# Portfolio frontend CD preparation differential security review

**Review date** December 9, 2026  
**Branch and worktree** `feat/frontend-cd-prep` in `.claude/worktrees/publication-cicd`  
**Comparison** `441fccb1ccd86181051a91ec35c2dbcb0cabeb1a` (local `origin/main` and merge base) through `d28ef8614edfb8d728c0dee0b738c4807233e192`

## Executive summary

**Overall risk: Medium. Recommendation: Conditional approval for the preparation branch.** Resolve the three medium findings before enabling the G3 production writer. The workflow at this revision still performs the manual OIDC identity probe. Executing G1 separately is a viable migration for the existing populated stack after reviewing the exact production change set for bucket retention and replacement. A newly created or recovered stack needs a separate site publication step. [Current workflow](../../.github/workflows/cd-frontend.yml) · [G1 rollout](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1576-L1585)

| Critical | High | Medium | Low |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 3 | 3 |

Reviewed all 14 changed files and traced the production entry points and policy consumers. The largest impact is one public site and one release record that the planned infrastructure pipeline will use to decide whether the frontend is current. Six behavior gaps are identified below. The prior wildcard-grant finding is closed in the template, with deployed policy verification still pending.

## Findings

### M-01 · A successful deploy can record a build that S3 did not publish

**Medium · High source confidence · Introduced in `307072d`.** The shell and pages are copied using local-to-S3 `sync`. AWS CLI skips an existing key when the source has the same size and the same or older modification time. The planned G3 tar artifact carries build timestamps, and the build job runs outside the production writer queue. An approved build can therefore have been packaged before the current object was uploaded, including when an artifact is reused for recovery. An equal-length changed page can be silently skipped. The script then invalidates the distribution, prunes old bundles and records a digest of the local tree. The old page can remain live with references to pruned bundles. I1b would be able to accept the recorded digest as evidence of completion. One publishing path and the planned infrastructure completion check are affected. The current AWS stub checks call order and thrown errors and treats successful sync as completion. [Upload and release record](../../scripts/frontend-deploy.mjs#L116-L183) · [G3 artifact and queue](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1727-L1764) · [I1b digest decision](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2035-L2049) · [AWS upload comparison rules](https://docs.aws.amazon.com/cli/latest/reference/s3/sync.html)

Use unconditional uploads or verified content comparisons for mutable keys. Verify the uploaded versions before removing the previous bundles or advancing the record. Add release tests for equal-size changes in an older artifact and for recovery after the shell is written but finalization fails.

### M-02 · The publisher accepts artifact entries outside its verification boundary

**Medium · High source confidence · Introduced in `307072d`.** The AWS CLI follows filesystem symlinks by default. The new recursive sync calls use that default, while the release digest includes only directory entries that report as regular files. This can publish bytes from outside the verified build tree into the public site if a linked entry reaches the extracted artifact. The root sync also accepts the reserved `_release/` prefix. An accidental artifact collision can overwrite the release record before invalidation or pruning, undermining the write-last guarantee on failure. These effects require a malformed or untrusted artifact to reach the approved writer. The repository's media publisher already opts out of following links. The main deploy tests assert root exclusions and successful calls but have no checks for artifact entry type or the record namespace. [Recursive uploads](../../scripts/frontend-deploy.mjs#L116-L166) · [Digest walk](../../scripts/build-digest.mjs#L13-L22) · [Release record write](../../scripts/frontend-deploy.mjs#L167-L183) · [Media publisher](../../scripts/assets-sync.mjs#L235-L245) · [AWS symlink defaults](https://docs.aws.amazon.com/cli/latest/reference/s3/sync.html)

Validate the archive before extraction and permit only regular files and directories under the deploy root. Reject reserved publication paths and defensively disable symlink traversal on every recursive upload. Compute the digest against the same validated file set that is eligible for publication.

### M-03 · Freshness checks the build paths while older deployment controls remain eligible

**Medium · High source confidence · Introduced in `3c82bcc`.** The guard fetches main and queries a path-filtered two-dot revision range. It never establishes that the candidate SHA is still reachable from current main. A candidate that dropped out of main after a history correction can appear fresh if the remaining history produces no component-path match. Normal fast-forward updates have a related gap. Changes limited to the privileged deployment scripts or workflows are outside the freshness paths, so an older queued or rerun job can still run with the controls from its original commit after a deploy-control fix. GitHub preserves the original ref and commit on reruns. The CLI has one entry point with three planned consumers. The test history is linear, and push-path equality can only establish agreement between two lists of paths. It cannot prove that a later run exists. [Freshness decision](../../scripts/cd-freshness.mjs#L14-L47) · [Git fixture and cases](../../scripts/cd-freshness.test.mjs#L22-L54) · [G3 invocation](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1727-L1741) · [GitHub rerun behavior](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)

Require the candidate to be an ancestor of the fetched main tip and fail closed if that cannot be established. Give deployment controls their own freshness rule with a clear redispatch path, or run the guard and writer from a separately pinned trusted revision while binding the artifact to its source commit. Cover rewritten history and control-only updates in the regression tests.

### L-01 · The live CSP gate accepts a report-only policy

**Low · High source confidence · The production use was added in `307072d`.** The coverage helper accepts a single enforcing or report-only header by design. The new publisher reuses it without requiring enforcement. A report-only response with the expected directives therefore passes the production gate even though browsers would only report violations. The stack configuration currently specifies enforcement. The gap matters if the sampled edge response loses its enforcing header. The existing helper test deliberately accepts both modes. [Publisher gate](../../scripts/frontend-deploy.mjs#L48-L66) · [Header extraction](../../scripts/csp-coverage.mjs#L167-L178) · [Current configuration](../../infra/cdk.json#L20-L24) · [G3 precondition](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1547-L1549)

Require an enforcing header from a successful response at the expected site in the deployment gate. Preserve report-only support for audit and synth checks. Test that the credential-free preflight and the publisher both decline a report-only response.

### L-02 · Exact bucket grants and the media deny can disagree

**Low · High source confidence · Introduced in `7862409`.** The two roles now allow access to the exact `SiteBucketName`. The frontend role's unconditional deny for media still uses the independently supplied `SiteBucketPattern`. The parameter rule requires a name when GitHub roles are enabled, but does not require the pattern to cover that name. When those inputs drift, the frontend role's PUT grant can cover media in the exact bucket while the deny applies elsewhere. This requires inconsistent approved toolkit inputs. With matching parameters, the explicit deny remains in force. Current tests assert the deny only with matching inputs. [Role policy](../../infra/bootstrap/toolkit.mjs#L135-L145) · [Parameter rules](../../infra/bootstrap/toolkit.mjs#L313-L367) · [Resolved policy test](../../infra/bootstrap/policy.test.mjs#L1469-L1507)

Include `SiteBucketName/assets/*` in the unconditional deny while preserving its broader coverage. Add a test with mismatched parameters. During rollout, compare the exact bucket in both live policies to the app stack output and confirm the frontend deny covers that bucket.

### L-03 · Route removal can leave retired pages publicly available

**Low · High source confidence · Retention inherited from the baseline and carried into `307072d`.** The new route guard detects additions only. The deployment leaves obsolete shell keys in S3 and records only the new build's routes. An old prerendered page can remain reachable through the still-live rewrite table. Even when an infrastructure update removes that rewrite entry, requests for the explicit HTML object can still reach the origin because file paths pass through. The baseline also had shell pruning disabled to protect media. The new release record makes the distinction between the current build and all still-served content operationally important. [Route check and shell sync](../../scripts/frontend-deploy.mjs#L108-L133) · [Viewer rewrite](../../infra/lib/constructs/static-site.ts#L66-L89) · [Release record route list](../../scripts/frontend-deploy.mjs#L167-L182)

Define how an approved release retires frontend-owned HTML keys. Use an inventory of previously published keys or an operator cleanup that targets those keys, then invalidate them. Keep root-wide deletion disabled and add a test for retiring a previously published route.

## What changed

All five commits are dated December 9, 2026. They progress from moving content publication out of the stack to adding the deploy script and freshness check, narrowing toolkit grants, and recording the rollout.

| Commit | Change |
| --- | --- |
| `a2f5730` | Removes the frontend uploads from CloudFormation and updates the synth assertions |
| `307072d` | Adds the route and CSP guards, S3 publishing sequence and build digest |
| `3c82bcc` | Adds direct-skip and refuse modes for deployment freshness |
| `7862409` | Narrows the two GitHub roles to the supplied physical bucket |
| `d28ef86` | Records the branch implementation and corrects the G1 change-set expectations |

| Changed file | Added | Removed | Review risk |
| --- | ---: | ---: | --- |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 46 | 14 | Medium |
| `infra/bootstrap/README.md` | 17 | 8 | Medium |
| `infra/bootstrap/policy.test.mjs` | 100 | 7 | Low |
| `infra/bootstrap/toolkit.mjs` | 18 | 5 | High |
| `infra/lib/constructs/static-site.ts` | 3 | 23 | High |
| `infra/test/flag-decisions.ts` | 0 | 2 | Low |
| `infra/test/portfolio-stack.test.ts` | 23 | 2 | Low |
| `scripts/build-digest.mjs` | 23 | 0 | Medium |
| `scripts/build-digest.test.mjs` | 44 | 0 | Low |
| `scripts/cd-freshness.mjs` | 96 | 0 | High |
| `scripts/cd-freshness.test.mjs` | 214 | 0 | Low |
| `scripts/csp-coverage.mjs` | 37 | 14 | High |
| `scripts/frontend-deploy.mjs` | 215 | 0 | High |
| `scripts/frontend-deploy.test.mjs` | 272 | 0 | Low |
| **Total** | **1,108** | **75** | |

## Baseline, blast radius and history

The baseline used CloudFormation for the bucket, CloudFront and two upload providers. Bundles were uploaded and pruned within `static/`. The shell sync preserved media by disabling pruning at the root. The branch removes both providers and keeps the build-derived route table and enforcing headers in infrastructure synthesis. The future workflow moves an artifact from the credential-free build into an approved writer for the same bucket and distribution. IAM constrains the destination and CloudFront operations. The writer still needs to verify which bytes it will publish and which commit authorized those operations.

| Surface | Direct production call sites at reviewed head | Downstream effect |
| --- | ---: | --- |
| `StaticSite` | 1 construction in `PortfolioStack` | One site bucket, one distribution and two removed deploy custom resources per app stack |
| `deploySite` | 1 CLI caller and 0 production workflow callers | Eight AWS CLI calls on success, including three syncs and one final record write |
| `coverageProblems` | 2 callers, the coverage CLI and the new deployment guard | The existing synth coverage check and the future frontend writer |
| `treeDigest`, `buildScripts` | 1 production caller each | One release record consumed by the planned I1b completion check |
| `supersededBy` | 1 CLI caller and 0 production workflow callers | Three planned consumers, frontend, backend and infra |
| Site role grants | 4 changed allow statements across 2 roles | One site bucket per toolkit update, with same-account conditions retained |

Git blame traces the removed deploy configuration to the baseline import `acac00a`, with a shell-comment update in `c5002bc`. The baseline already scoped bundle pruning and left the shell unpruned. The permissive header parser comes from `b980eed`, and `8fce32c` later enabled enforcement. The account-owner conditions on the earlier wildcard grants came from the security fix `f465cfd` and remain in all four narrowed allows. No previously removed wildcard allow was reintroduced. [Site synthesis](../../infra/lib/constructs/static-site.ts#L182-L209) · [Stack caller](../../infra/lib/portfolio-stack.ts#L75-L94) · [Prior audit follow-up](PORTFOLIO_PUBLICATION_CICD_FOLLOW_UP_2026-12-08.md)

The December 8 review's **L-01** wildcard-allow finding is addressed in source. The exact-name syntax and IAM account condition together restrict each site grant to one supplied same-account bucket. That prior identifier is separate from this report's CSP finding. The earlier **M-01** change-set parameter check and **F-01** reusable-call verification still depend on future infrastructure CD work. The retained-state bucket policy was outside this branch's diff.

## Test coverage and verification

| Check | Result |
| --- | --- |
| Repository tooling tests | 218 passed, 1 skipped, 0 failed. The skip is the push-path comparison because neither component workflow has a push trigger. |
| Infrastructure tests | 108 passed across 8 files. |
| CDK check-only synth and CSP coverage | Head synthesized locally and the coverage check passed against the local frontend build. CDK emitted an `addDependency` deprecation warning. |
| Template comparison | Fresh check-only synths showed seven removals, zero additions, and modifications to the bucket tags and CDK metadata after normalizing the environment-specific hosted zone IDs. The viewer function and response-headers policy properties matched. |
| Toolkit template and patch | Compact toolkit serialization was 45,133 bytes. The branch range passed `git diff --check`. |

The injected AWS suite establishes early refusal for missing CSP sources and new routes, command order, deletion scope and stopping on a thrown error. It cannot establish whether AWS sync selected the expected object bytes, whether S3 serves the recorded build, or whether a partially failed release left mixed versions. The IAM tests pin role scopes, account ownership conditions and sample effective permissions. The Git tests cover linear history and command failure. No cloud resources or GitHub workflows were invoked during this review. [Deploy tests](../../scripts/frontend-deploy.test.mjs#L96-L270) · [Freshness tests](../../scripts/cd-freshness.test.mjs#L99-L214) · [Toolkit tests](../../infra/bootstrap/policy.test.mjs#L1389-L1507)

## Rollout recommendation

1. Review the exact production G1 change set before applying it to the existing populated stack. Check the two custom resources, two layers, one provider function, its role and its policy, and the expected tag and metadata modifications. Keep the provider execution permissions through that release. Confirm an independent publication path before using this template to create or recover a site. [G1 migration](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1551-L1585)
2. Resolve M-01 through M-03 before G3. Execute the toolkit update and read back the two role policies before merging the deploying workflow. Include a production header check and a documented route retirement procedure in the activation review. [G3 activation](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1690-L1710)
3. At the future infrastructure CD review, confirm that its parameter verification and the reusable workflow OIDC checks close the prior open items. Treat the frontend release record as evidence of completion only once its publication and failure semantics are verified. [Prior audit follow-up](PORTFOLIO_PUBLICATION_CICD_FOLLOW_UP_2026-12-08.md)

## Scope and confidence

This was a surgical differential review of a 229-file tracked repository, with all 14 changed files read and critical dependencies traced through the stack and planned callers. Evidence includes merge-base diffs, blame and pickaxe history, production call-site counts, local tests, synthesized templates and documented AWS and GitHub behavior. Confidence is high in the cited code paths and conditional inferences. The sandbox could not fetch the registry signature for the pinned pnpm version, so verification used the installed tooling, infrastructure tests and CDK directly. The repository-wide `pnpm check` was outside those results. Live environment protection, effective deployed IAM, production headers, actual S3 publication and the operator change set remain unverified. The planned production workflows and I1b reader were reviewed as design dependencies.
