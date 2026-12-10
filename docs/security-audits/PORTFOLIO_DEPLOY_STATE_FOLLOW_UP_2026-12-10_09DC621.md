# Deployment state security review follow-up

**Date** 2026-12-10

**Branch** `feat/deploy-state`

**Reviewed range** `95745cdb39bb78fa37650fcfcf47c96527b8a6b2..09dc621057f6e7cef4f3ed818e6a089cf05ee1a3`

## Disposition

**Recommendation** Conditional approval for the preparatory branch. Resolve the remaining CSP interpretation gap before I4 uses the reader to certify a release. The follow-up covers all five changed files. There is one open medium finding, DS-01, and no remaining high or low findings from the original review. [Original review](PORTFOLIO_DEPLOY_STATE_DIFFERENTIAL_REVIEW_2026-12-10_95745CD.md)

| Item | Disposition | Evidence |
| --- | --- | --- |
| DS-01 | **Partially fixed. Medium remains open.** | Redirects, errors, report-only responses and multiple enforcing policies now read as pending. The reader also checks the recorded sources, beacon connectivity and unsafe keywords. One enforced policy can still be interpreted differently by the guard and the browser. |
| DS-02 | **Closed.** | Backend history now uses `--first-parent` with the existing backend pathspecs. The real-Git test checks that the mainline merge is reported and flags the backend as pending. |
| DS-03 | **Closed.** | The reader distinguishes the pending marker and complete record, checks their keys and field types, and rejects invalid pending values and unexpected fields. An existing complete record from the publisher still fits the accepted shape. |
| F-04 | **Interruption coverage verified.** | A linked test starts with a completed record, interrupts a subsequent publication during the page copy and passes the resulting marker to the reader. |
| I4 completion queue | **Recorded in the plan.** | The future completion job uses `prod-write` after the chained jobs finish. It will serialize reads with workflow jobs using the same group once implemented. |

## DS-01 · Browser and release gate can apply different CSP directives

**Medium · High source confidence.** In `09dc621`, `requirementProblems` adopts the shared `directives` map. The map overwrites earlier directives with later occurrences of the same name. Browsers keep the first occurrence within a serialized policy. The state reader's previous helper also used the first occurrence. A single enforcing header can therefore contain a restrictive first `script-src` or `connect-src` and still satisfy the state check based on a later directive the browser ignores. Splitting comma-separated policies addresses distinct policies and leaves this case in a single policy. The publisher and checks of synthesized policies already used this map, whose behavior dates to `b980eed`. The follow-up extends that behavior to the release-state reader. [Shared directive parser](../../scripts/csp-coverage.mjs#L58) · [State policy requirements](../../scripts/csp-coverage.mjs#L155) · [Reader header normalization](../../scripts/deploy-state.mjs#L85) · [CSP3 policy parsing](https://www.w3.org/TR/CSP3/#parse-serialized-policy)

There is also an inherited effective-directive gap. The reader and publisher check `script-src` for the required script sources. A browser gives `script-src-elem` precedence for script elements when present. The checked-in generator emits one `script-src` and one `connect-src`, and omits `script-src-elem`. The finding concerns a live policy that differs from that generated shape. The planned impact is a wrong frontend decision in both the I4 plan and completion jobs. [Publisher coverage](../../scripts/csp-coverage.mjs#L100) · [Generated policy](../../infra/lib/csp.ts#L90) · [CSP3 effective-directive fallback](https://www.w3.org/TR/CSP3/#directive-fallback-list)

**Required before I4.** Align both consumers with first-occurrence semantics or fail closed on repeated directives. Check the effective script-element directive, or reject overrides outside the supported generated policy shape. Add coverage for those cases in both the reader and publisher. The new regression tests cover repeated policies at the header level, status and report-only handling, missing requirements and unsafe policy keywords. [New reader tests](../../scripts/deploy-state.test.mjs#L247)

## Verified changes and rollout

- The first-parent merge test reaches the production reader and checks the pending reason. The schema tests check both record shapes and exercise an invalid pending value through the reader. The linked publication test exercises the writer's actual marker format. [Merge coverage](../../scripts/deploy-state.test.mjs#L516) · [Schema coverage](../../scripts/deploy-state.test.mjs#L580) · [Interruption coverage](../../scripts/deploy-state.test.mjs#L617)
- `cd-infra.yml` is absent at this head. The read-only plan role, execution checks and shared completion queue remain integration evidence from the plan. The existing frontend push filter includes both `frontend-deploy.mjs` and `csp-coverage.mjs`, and its publishing job uses the `prod` environment. Actual environment approval settings were outside this local review. [I4 plan](../superpowers/plans/2026-12-02-publication-and-cicd.md#L3063) · [Push paths](../../.github/workflows/cd-frontend.yml#L7) · [Frontend publishing job](../../.github/workflows/cd-frontend.yml#L90)

## Verification and limits

- Independently ran all **387 tooling tests**, with **387 passed**, zero failed and zero skipped. Oxlint and the repository Prettier command exited 0. The source and plan diff passed `git diff --check`. The prior audit report committed in this range has Markdown hard-break whitespace and a blank line at EOF that the full-range whitespace check flags. The repository's Prettier configuration excludes the audit directory.
- Git reported a good ED25519 signature for `09dc621`. The sandbox denied reads of the configured allowed-signers file, so Git could not verify the signing principal.
- The remaining CSP finding follows from code inspection, blame and the published browser algorithm. The review used local tests and documentation. Production HTTP responses, live IAM and GitHub environment settings remain unverified.
