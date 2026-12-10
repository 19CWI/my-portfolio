# Backend deployment differential review, second follow-up

Reviewed December 10, 2026 on `feat/backend-deploy` at `f021c22d1f6d54241aa774f9824c11215d9be5f5`. The comparison is `adaf35b..f021c22`, covering the fixes in `9c695a7` and the record in `f021c22`. The seven changed files add 392 lines and remove 44. [Previous follow-up](PORTFOLIO_BACKEND_DEPLOY_FOLLOW_UP_2026-12-10_ADAF35B.md)

## Decision

**Return the branch for one more fix before opening the H2 PR.** The latest change excludes never-promoted recovery candidates and ties routine rollback to a predecessor recorded by a successful promotion. A same-version deploy can erase that predecessor and replace it with the current version. This leaves a normal retry able to disable routine rollback even though the retry reports success.

| Prior item | Disposition |
| --- | --- |
| H2-01 · cutover order and failed stack states | The previous gaps are resolved. README now puts H4 before H3 and documents how to keep origin changes separate from backend writes. Both CLI modes require a stable stack state and corroborate the output with the distribution’s configured Lambda origins. CloudFront propagation remains an operational check, described below. |
| H2-02 · conditional upload | Resolved. The upload uses the `$LATEST` revision from the immediately preceding read. Publication uses the post-upload revision and intended digest, and alias updates use the observed alias revision. |
| H2-03 · eligibility for routine rollback | The predecessor record resolves the arbitrary published-target gap. The medium finding below remains open for a deploy that selects the version already on `live`. |
| H2-04, H2-05, H2-06 and H2-07 | Prior dispositions carry forward. The H3 plan now names `COMPONENT_PATHS.backend`, and the configuration comment describes the supported projection. The H3 workflow and I1b implementation are future work. |

## H2-03 · Medium · A same-version deploy can erase the rollback target

`deployFunction` can reuse an existing version, including the one `live` already targets. After smoke it always records the version read from `GetAlias` as `previous`, then updates the alias. If the selected version equals the existing alias target, that write replaces the real predecessor with a reference to the current version. The main CLI prints the current version as the recovery command. See `scripts/backend-deploy.mjs:327–328,372–405,519–524` in `9c695a7`.

A retry of a successful deployment can therefore make the previously recorded, known-good release ineligible. For example, if version 8 is live and records version 7 as its predecessor, verifying and reusing version 8 can leave `previous 8`. Routine rollback to version 7 then refuses. Rolling back to version 8 can report success without switching versions and replaces the description with a rollback record that has no predecessor. The previous code rejected a target already on `live`. That guard and its test were removed when the recorded-target check was added (`scripts/backend-deploy.mjs:449–486`, `scripts/backend-deploy.test.mjs:609–663`). The current reuse coverage promotes a version different from the one already on the alias (`scripts/backend-deploy.test.mjs:372–385,734–747`).

Preserve the existing eligible predecessor when the verified version is already on `live`, or treat that path as a no-op for alias state. Print the preserved target when one exists. Restore the guard against rolling back to the current version. Add a regression test for a successful deploy followed by a same-version retry, with the original predecessor still eligible. For an alias with no eligible predecessor, the summary should reflect that recovery requires a forward fix.

## H2-01 · CloudFront propagation and rollout

The stable-state list rejects failed and unknown CloudFormation states before any Lambda write. The runtime guard checks the qualified `live` URL and all Lambda Function URL domains listed by CloudFront. The added permissions are read operations scoped to the existing contact-function ARNs and configured distribution. The policy test checks the exact grants. The README now gives the version 1 comparison before H4, prohibits overlap during origin changes and their rollback, and documents the manual deploy between H4 and H3. See `scripts/backend-deploy.mjs:35–41,153–225`, `infra/bootstrap/toolkit.mjs:73–80,153–171`, `infra/bootstrap/policy.test.mjs:1595–1616`, and `README.md:312–340,509–559`.

`GetDistributionConfig` returns the configuration and has no propagation status. A config read can identify the alias origin while CloudFront is still applying a change at its edges. The documented exclusion and H4 probe supply the operational protection; the API check alone confirms the configured origin. Require CloudFront status `Deployed` in the operator handoff before running H3 or resuming after an origin change. If the script is expected to enforce propagation itself, it can use a scoped `GetDistribution` check with the status and origin returned together. [CloudFront GetDistributionConfig](https://docs.aws.amazon.com/cloudfront/latest/APIReference/API_GetDistributionConfig.html) · [CloudFront distribution status](https://docs.aws.amazon.com/cloudfront/latest/APIReference/API_Distribution.html)

## Verification

- All 290 tooling tests passed, including 30 deployment-script tests and 78 toolkit policy tests.
- `git diff --check e751df9...f021c22` passed. The backend handler and its spec did not change in this follow-up. The review did not execute CloudFront, Lambda, toolkit deployment or GitHub operations.
