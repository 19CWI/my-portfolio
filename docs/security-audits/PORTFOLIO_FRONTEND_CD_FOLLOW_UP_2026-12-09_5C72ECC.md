# Portfolio frontend CD security follow-up

**Reviewed December 9, 2026** · `d3d147591a33698e14ea53316bcf254d0f1afbd5` → `5c72ecc482d8547f2e3ba5cfaf37e72c1481954f`

The original three findings are addressed in the reviewed code. CD-01 closes the persistent first-publication retry gap. CloudFront error caching can still delay the switch to a normal retry. The follow-up found no new merge blocker. [Original differential review](PORTFOLIO_FRONTEND_CD_DIFFERENTIAL_REVIEW_2026-12-09_D3D1475.md)

## Findings verification

| Finding | Commit | Evidence at the reviewed tip |
| --- | --- | --- |
| CD-01 · Medium | `f464090` | The guard checks the key behind `/about` and the release record before writes. A root-only upload can retry with `first-publication`. After the probe page is uploaded and `/about` returns 2xx, a normal run can finish. The tests cover both states and rejection when either sentinel exists. The workflow retains a literal URL, and the workflow test verifies it against the publisher's `PROBE_PATH`. [Guard](../../scripts/frontend-deploy.mjs#L142) · [Retry tests](../../scripts/frontend-deploy.test.mjs#L515) · [Probe consistency test](../../scripts/deploy-workflow.test.mjs#L581) |
| CD-02 · Medium | `a90f1ed` | Both supersession and successor matching use the first-parent history of `main`. The successor match excludes `GITHUB_RUN_ID`, and the status message names the matched run and SHA. The local Git fixture covers a divergent merge and verifies rejection of earlier main-side, topic and current-run entries. Chained freshness still refuses a superseded SHA. [Commit search](../../scripts/cd-freshness.mjs#L96) · [Run filter](../../scripts/cd-freshness.mjs#L112) · [Merge tests](../../scripts/cd-freshness.test.mjs#L424) |
| CD-03 · Low | `9aecb47` | The archive helper checks the manifest filename and hashes the archive path it then passes to `tar`. The previous standalone checksum command is gone. The tests cover wrong filename, multiple manifest entries and wrong digest before any archive listing, plus real-tar extraction through the CLI. [Archive helper](../../scripts/artifact-archive.mjs#L43) · [Workflow command](../../.github/workflows/cd-frontend.yml#L129) · [Checksum tests](../../scripts/artifact-archive.test.mjs#L109) |

## Rollout observations

- **First-publication retry.** S3 can already hold `about/index.html` while CloudFront still serves the cached error from a prior `/about` probe. In that interval, the bucket guard rejects first-publication mode and the cached status rejects normal mode. Wait for the probe to return 2xx with the enforcing CSP before retrying normally. The regression fixture supplies a 2xx response for the page-present case. Include the cached-error interval in validation and clarify it in the runbook. [Runbook](../../README.md#L425) · [CloudFront error caching](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/custom-error-pages-expiration.html)
- **Release record evidence.** The workflow's summary reports freshness skips. On a successful publication, the deploy step logs completion after the `_release/frontend.json` upload returns. Check the deploy step log for publication and read back the record if verification requires its commit or digest. [Freshness summary](../../scripts/cd-freshness.mjs#L181) · [Release record write](../../scripts/frontend-deploy.mjs#L249) · [Deploy completion log](../../scripts/frontend-deploy.mjs#L303)
- **F-04 remains open for I1b.** A partially updated live site can retain the previous record. The follow-up leaves the planned pending-state work in place before I1b uses the record to decide that a deployment is complete. [I1b requirement](../../docs/superpowers/plans/2026-12-02-publication-and-cicd.md#L2174)

## Verification and scope

Reviewed 4 commits across 11 changed files, with 485 additions and 101 deletions. Followed one production workflow through archive extraction, freshness, and site publication. Checked the supersession and publication guard history and the updated runbook. The closing commit `5c72ecc` records G3 and adds the original audit. The workflow diff leaves OIDC role configuration and job permissions intact.

Ran the complete tooling test suite on the pinned checkout using Node 26.14.0. **259 passed, 0 failed, 0 skipped.** The Actions API and AWS calls in regression tests are stubbed. Actual GitHub scheduling and CloudFront behavior remain live validation items.
