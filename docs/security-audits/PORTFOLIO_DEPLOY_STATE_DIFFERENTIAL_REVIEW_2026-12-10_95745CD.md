# Security differential review of deployment state

**Date** 2026-12-10  
**Branch** `feat/deploy-state`  
**Range** `e2a07a08af2be394ece3e94c533db2ca75af3394..95745cdb39bb78fa37650fcfcf47c96527b8a6b2`

## Executive summary

**Overall risk** Medium. **Recommendation** Conditional approval for the preparatory branch. Resolve DS-01 and DS-02 before allowing the infra workflow to use this script as a release gate.

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 2 |
| Low | 1 |

The frontend publisher now writes a pending marker before changing a published site and writes the complete record after invalidation and pruning. This addresses the stale-record failure from F-04 for a reader that starts after the marker is written. The new reader can still declare a broken or unenforced frontend current, and its backend Git check can miss changes introduced by a merge. The branch contains one CLI entry point for the reader and zero checked-in workflow callers. The two prospective consumers are the I4 plan and completion jobs. [Prior F-04 finding](PORTFOLIO_FRONTEND_CD_PREP_FOLLOW_UP_2026-12-09.md#f-04--an-interrupted-upload-can-leave-the-prior-release-record-visible) · [Planned plan job](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2980) · [Planned completion job](../superpowers/plans/2026-12-02-publication-and-cicd.md#L3033)

## What changed

The local `origin/main` tip is also the merge base. Both branch commits are dated December 10, 2026. The diff contains 870 additions and 28 deletions across seven files.

| Commit | Change |
| --- | --- |
| `eaa2544` | Write the pending marker before publication, preserve the first-publication retry path, and update its tests and runbook. |
| `95745cd` | Add the state reader and CLI tests, pin the CloudFormation function logical ID, and record I1b implementation details. |

| Changed file | Added | Removed | Review priority |
| --- | ---: | ---: | --- |
| `scripts/frontend-deploy.mjs` | 22 | 14 | High. Production S3 write ordering and recovery. |
| `scripts/deploy-state.mjs` | 323 | 0 | High. AWS, Git and public HTTP evidence for release decisions. |
| `scripts/frontend-deploy.test.mjs` | 36 | 7 | Low. Writer order and interrupted publication coverage. |
| `scripts/deploy-state.test.mjs` | 439 | 0 | Low. State rules, CLI outputs and read permissions. |
| `infra/test/portfolio-stack.test.ts` | 9 | 0 | Low. Synthesized logical ID contract. |
| `README.md` | 11 | 5 | Low. Publication runbook. |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 30 | 2 | Medium. Release completion and orchestration assumptions. |

## Findings

### DS-01 · The frontend can appear current without a healthy, enforcing edge

**Medium · High source confidence · Introduced in `95745cd`.** The reader includes the HTTP status when it formats the `/about` response, then passes it to `cspFromHeaders`, which ignores status and accepts a single report-only CSP. It then checks only whether the first `script-src` contains the recorded hashes and origins. A failed or redirected probe that still carries the expected CSP can satisfy this check. A healthy response carrying only a report-only policy can also satisfy it, leaving the browser without the intended enforcement. If multiple enforcing policies are present, Fetch can combine the values. Checking one directive in the combined value can miss a stricter policy the browser enforces. The metadata comparison also omits the publisher's Cloudflare beacon `connect-src` requirement. The other checks can all pass in these conditions, and the CLI can exit 0 under `--require-none`. [Probe and state check](../../scripts/deploy-state.mjs#L57) · [CSP comparison](../../scripts/deploy-state.mjs#L104) · [Header extraction and publisher guard](../../scripts/csp-coverage.mjs#L182) · [Publisher CSP coverage](../../scripts/csp-coverage.mjs#L100) · [Fetch header combination](https://fetch.spec.whatwg.org/#concept-header-list-sort-and-combine) · [Browser enforcement of multiple policies](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy#multiple_content_security_policies)

**Impact and coverage.** One frontend decision feeds two planned jobs. A no-change infra run could skip publication and certify an already degraded edge. The checked-in frontend publisher still enforces the stricter gate added in `fafa02d` for L-01. The reader's CSP tests use status 200 with one enforcing header and vary only the source tokens. [Reader test helper](../../scripts/deploy-state.test.mjs#L107) · [Token coverage tests](../../scripts/deploy-state.test.mjs#L220) · [Publisher guard](../../scripts/frontend-deploy.mjs#L102)

**Recommendation.** Require a successful response and an unambiguous enforcing policy for a complete record. Share the publisher's response checks and compare the effective policy against the recorded build requirements. Carry any additional metadata needed for that comparison, including the required beacon connection origin when applicable, and define how existing records are handled. Add reader coverage for error and redirect responses, report-only policy, multiple enforcing policies and missing beacon connectivity.

### DS-02 · Backend history can omit a change introduced by a merge

**Medium · High source confidence · Introduced in `95745cd`.** When the deployed commit is an ancestor, the reader uses path-limited `git log` with default history simplification. Git can omit a merge that changes the backend tree relative to its first parent when the merge matches the topic parent for those paths. If the topic contributes no backend path history in the range, the change can disappear from the query entirely. An older topic tree can become the mainline tree in this way. If CloudFormation has no later timestamp for the function, the reader can accept an alias running code from the previously recorded tree. This conflicts with the first-parent view already used by the writer's freshness check since `a90f1ed` (CD-02). [Backend check](../../scripts/deploy-state.mjs#L173) · [First-parent freshness check](../../scripts/cd-freshness.mjs#L86) · [Git path-history simplification](https://git-scm.com/docs/git-log#_history_simplification)

**Impact and coverage.** One backend decision feeds two planned jobs. A no-change replan can skip recovery while the published version still differs from the run's source. The state reader's Git stub models a linear history. A separate test exercises real merge history for the freshness checker only. [Reader Git stub](../../scripts/deploy-state.test.mjs#L22) · [Backend source-change test](../../scripts/deploy-state.test.mjs#L333) · [Freshness merge test](../../scripts/cd-freshness.test.mjs#L432)

**Recommendation.** Use a first-parent, path-limited history check aligned with `cd-freshness` for the stated rule that any mainline component change requires a deployment. Cover merge history with the real Git command. If the intended rule is equality of the endpoint trees, compare the recorded and requested path-scoped trees directly.

### DS-03 · The frontend record parser only checks part of the schema

**Low · High source confidence · Introduced in `95745cd`.** The reader treats only literal `pending: true` as incomplete and checks array containers without validating their elements. A purported complete record with otherwise valid fields and an invalid pending value can still be accepted. Commit and digest validation also uses regex coercion without first requiring strings. The existing publisher emits the expected types and writes a separate minimal pending record. This is an integrity gap for malformed or incompatible writer output. It requires access to write the release record, which the reviewed plan role only reads. [Record checks](../../scripts/deploy-state.mjs#L85) · [Publisher record shapes](../../scripts/frontend-deploy.mjs#L187) · [Complete record](../../scripts/frontend-deploy.mjs#L270) · [Malformed-record tests](../../scripts/deploy-state.test.mjs#L202) · [Plan role policy](../../infra/bootstrap/toolkit.mjs#L172)

**Recommendation.** Validate the two record shapes at the read boundary. Require string digests and commits, canonical item types for CSP sources and routes, and the expected pending field for each shape. Keep compatibility with existing complete records that omit `pending`.

## Historical context and integration

- **F-04 and CD-01.** The complete-only write came from `307072d`, with the digest added in `1a1ffe3`. Blame traces the first-publication sentinels to `f464090`. The new writer keeps those sentinels and both CSP and route checks ahead of its first write, with the final record still after invalidation and pruning. A failed marker write stops before the content uploads. An interrupted first publication leaves the record absent, which the reader treats as pending. Writer and reader tests exercise their respective halves. The I1b plan calls for a linked test that starts with an existing complete record, interrupts a publish after a partial upload and feeds the resulting record to the reader. [Writer sentinels and guard](../../scripts/frontend-deploy.mjs#L142) · [Writer ordering](../../scripts/frontend-deploy.mjs#L182) · [Reader pending-marker test](../../scripts/deploy-state.test.mjs#L195) · [I1b test requirement](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2799)
- **I4 concurrency.** The state reader samples S3, the public edge and AWS metadata in separate calls. The planned `complete` job has no stated `prod-write` lock. A standalone frontend job can start between the completed-record read and the rest of the probe, so the marker alone does not make completion a consistent observation. Put I4 completion in the same writer queue after both chained jobs have finished, or provide equivalent consistency. This is a planned integration requirement. [Frontend writer queue](../../.github/workflows/cd-frontend.yml#L90) · [Backend writer queue](../../.github/workflows/cd-backend.yml#L84) · [Planned I4 handoff and completion](../superpowers/plans/2026-12-02-publication-and-cicd.md#L3004)
- **Backend evidence.** The baseline publisher records a UTC verification time after the smoke test and final `$LATEST` check, then moves the alias with a revision condition. The new reader treats CloudFormation's resource-status timestamp as evidence of a later CloudFormation update. Its role boundary deliberately excludes Lambda configuration, so this check depends on authorized alias writers and the planned stack execution check. Direct Lambda drift and live production IAM effectiveness remain outside this evidence. [Backend publisher](../../scripts/backend-deploy.mjs#L419) · [Read-only IAM policy](../../infra/bootstrap/toolkit.mjs#L172) · [CloudFormation timestamp reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_StackResourceDetail.html)

## Tests and blast radius

The focused local tooling run passed **122 tests** across the state reader, frontend publisher, backend publisher, CSP and freshness. The full tooling command also exited 0 under the Node dot reporter. The infrastructure suite passed **116 tests** across **8 files**, including the new Lambda logical ID pin. Reader tests cover read failures, missing CSP tokens, missing routes, digest changes, rollback, timestamp ordering, the read-only Lambda call surface and CLI failure when pending. Three reader behavior gaps are tracked in DS-01 through DS-03. The I1b writer-to-reader interruption case remains an integration coverage gap.

| Boundary | Direct production callers at HEAD | Downstream effect |
| --- | ---: | --- |
| `deploySite` | 1 CLI wrapper, invoked by 1 frontend workflow deploy job with 2 mode branches | One site bucket, its release record and one CloudFront distribution. |
| `pendingDeploys` | 1 CLI wrapper, 0 workflow invocations | Two planned job consumers. Plan will use its flags for the component deploy decisions. Completion will use the stricter exit code. |
| `frontendReasons` and `backendReasons` | 1 internal caller each | One status per component. The frontend reads one release record and one public probe and rewrite function. The backend reads one alias description and one resource timestamp. |
| `CONTACT_FUNCTION_ID` | 1 runtime lookup | The synthesized stack test pins the single Lambda resource selected by the backend read. |

## Method and limits

Surgical review of a 255-file tracked repository. Reviewed all seven changed files, traced the high-risk code into the two existing release workflows, the proposed I4 jobs, the stack and IAM, and used Git blame and history to check moved release controls. Confidence is high for the cited source behavior. Workflow integration, production edge behavior, live service state and effective deployed role permissions were outside this local review. The README describes the reader as used by infra CD. That wiring is still planned at this head. [Runbook](../../README.md#L393) · [I4 workflow plan](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2948)

