# Infrastructure CD differential security review

## Decision

**Conditional approval. Overall risk is Medium.** Before enabling production execution, make infra control changes invalidate older plans, keep the workstation's release identity outside GitHub Actions, and explicitly guard changes to the contact archive's lifecycle. The archive verification order is a lower-priority hardening item.

| Severity | Findings |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 3 |
| Low | 1 |

Reviewed all 19 changed files at `27bb7dd4bc9b0fa00ce2433f1b1dbe959fd4fe30` against the local `origin/main` merge base `dd91b4bdd8e8931fe0d996198798383e1cf60f9e`. The worktree was on `feat/fetch-cdk-cli`. The diff contains 1,667 insertions and 117 deletions across five workflows, six runtime scripts, six test files and two documents. Four findings identify missing behavior-level coverage. The new infrastructure workflow is the production entry point affected by all four.

## Findings

### ICD-01 · Medium · Older plans survive infra-only deployment control fixes

The execute job calls `cd-freshness --refuse` after the `prod` gate, using the script checked out at the run's original commit. The infra path set includes application files, shared inputs and both component workflows' controls. It omits `cd-infra.yml`, `release-build.yml`, `prepare-release.mjs`, `verify-release-assets.mjs`, `fetch-cdk-cli.mjs` and `deploy-state.mjs`. A later commit that fixes only the frozen-release verifier or guard can therefore leave an earlier plan eligible for ordinary approval and execution under the old control. The approval and frozen-byte checks still apply as implemented in that earlier revision. A prior security fix, `d9456ea` (M-03), established that deployment control changes should supersede queued or rerun deploys. This branch adds a new execute caller without including its own controls in that policy. [Execute freshness check](../../.github/workflows/cd-infra.yml#L140-L147) · [Infra path set and history lookup](../../scripts/cd-freshness.mjs#L36-L119) · [Existing freshness tests](../../scripts/cd-freshness.test.mjs#L253-L301) · [GitHub rerun behavior](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)

Add explicit infra control paths and check them both before CloudFormation execution and before chaining from an empty plan. Cover control-only commits in the existing history tests. Since older runs carry their own path set, cancel runs queued under the previous revision when rolling out this change or a security-critical control fix.

**Confidence** High for the source behavior. **Introduced by** `8b2bbe2` at the new production call site.

### ICD-02 · Medium · The no-review plan environment receives the workstation's release identity

The runbook asks the operator to place the owner's age identity in `prod-plan` and the same identity in `prod`. Both consumers decrypt the artifact encrypted with the shared recipient. GitHub grants environment secrets to eligible jobs that reference that environment. The exact AWS OIDC workflow trust applies to role assumption. An eligible job can receive the age identity before a `prod` reviewer approves anything, and the identity can decrypt any retained manual release encrypted to its recipient. Before this branch, `5ad191e` encrypted release artifacts for decryption on the workstation. The direct impact here is release-artifact confidentiality, including the AWS account identifier targeted by the earlier encryption change. The key carries no AWS permissions. [Runbook configuration](../../README.md#L216-L233) · [Plan decryption](../../.github/workflows/cd-infra.yml#L41-L47) · [Identity use](../../.github/workflows/cd-infra.yml#L96-L106) · [Shared recipient](../../.github/workflows/release-build.yml#L119-L130) · [GitHub environment secret scope](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#environment-secrets)

Use a dedicated pipeline recipient and identity for Infra CD artifacts. Keep the manual release recipient and its identity independent and keep the latter on the workstation. Scope the pipeline identity to the artifacts needing automated decryption. If the workstation identity has already been installed in Actions, remove it there and rotate it for new manual releases.

**Confidence** High for the documented configuration and GitHub behavior. Live key placement is unverified. **Introduced by** `8b2bbe2`.

### ICD-03 · Medium · An ordinary infra release can enable irreversible message expiration

The previous manual workflow allowed the operator to select `expire-messages=false`, and the manual wrapper still forwards that choice. Every new Infra CD run synthesizes production with `expire-messages: true`. This value is resolved at synth time into the S3 bucket lifecycle, so the prepare role's use of previous CloudFormation parameter values cannot preserve an existing retention override. On a stack currently using the supported off setting, an ordinary infra release can add expiration for current message objects at 180 days and reduce noncurrent retention under `messages/` from 90 to 7 days. The guard does not classify a plain lifecycle modification on `AWS::S3::Bucket` as guarded. A routine `prod` approval can therefore authorize a retention change without the extra acknowledgement for destructive changes. S3 applies the rules to matching existing objects, and noncurrent expiration permanently deletes eligible versions. The live setting and data age are unverified. [Fixed Infra CD input](../../.github/workflows/cd-infra.yml#L28-L38) · [Manual input](../../.github/workflows/deploy.yml#L5-L16) · [Synth configuration](../../infra/lib/config.ts#L123-L134) · [Bucket lifecycle](../../infra/lib/constructs/contact-service.ts#L51-L69) · [Guard rules](../../scripts/prepare-release.mjs#L161-L195) · [S3 expiration behavior](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html)

Keep the effective production retention choice in a reviewed configuration shared by manual and automated releases, or require a distinct acknowledgement for lifecycle changes. Make the plan summary identify the affected bucket and the retention change. Add coverage for a stack using the off setting and for shortened retention on an existing bucket.

**Confidence** High for the source behavior and conditional impact. **Introduced by** `8b2bbe2`. The configurable lifecycle first appeared in security remediation `4273b17` (L-01).

### ICD-04 · Low · Both infra jobs extract the release before validating its contents

Each consumer pipes decrypted bytes directly to `tar -xf`. The independently passed assembly SHA-256 is checked after extraction when prepare or execute opens the release. The plan job already has prepare credentials in scope during extraction. The execute job extracts before assuming its AWS roles. Same-run artifact retrieval and the download action's digest check protect the transport. Validation of the decrypted archive's entry types and paths is absent at the extraction boundary. Component CD already checks both before extracting. [Plan extraction](../../.github/workflows/cd-infra.yml#L67-L117) · [Execute extraction and verification](../../.github/workflows/cd-infra.yml#L159-L202) · [Post-extraction release verification](../../scripts/release-assembly.mjs#L204-L216) · [Component archive checks](../../scripts/artifact-archive.mjs#L18-L39) · [Download action digest behavior](https://github.com/actions/download-artifact/releases/tag/v8.0.0)

Pass the encrypted archive's digest from the build to both consumers and check it before decryption. Decrypt to a private temporary file and check archive paths and entry types before extracting into an empty directory. Move plan credential setup for the prepare role after archive validation, and retain the assembly and frozen-object checks. Cover an integrity failure and a rejected archive entry at the extraction boundary.

**Confidence** High for the ordering. Impact requires unexpected bytes to reach the same-run artifact consumer. **Introduced by** `8b2bbe2`.

## What changed

```text
dd91b4b  local origin/main, including the infra guard and deploy-state follow-up fixes
   |
5b29fb4  fetch and verify the pinned CDK CLI
   |
8b2bbe2  reusable release build, infra plan and execute, chained deploys and completion
   |
27bb7dd  ShellCheck annotation for the reopen reminder
```

| Changed path | Added | Removed | Review focus |
| --- | ---: | ---: | --- |
| `.github/workflows/cd-backend.yml` | 16 | 0 | OIDC caller, role and freshness |
| `.github/workflows/cd-frontend.yml` | 16 | 0 | OIDC caller, role and freshness |
| `.github/workflows/cd-infra.yml` | 288 | 0 | Plan, approval, execute, chaining and recovery |
| `.github/workflows/deploy.yml` | 11 | 81 | Manual trigger, settings and reusable call |
| `.github/workflows/release-build.yml` | 141 | 0 | Inputs, artifact and outputs |
| `README.md` | 55 | 13 | Secret placement and operator procedure |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 58 | 6 | Rollout decisions and verification |
| `scripts/cd-freshness.mjs` | 2 | 0 | Inputs that supersede a deploy |
| `scripts/cd-freshness.test.mjs` | 2 | 0 | Component file lists |
| `scripts/deploy-assembly.test.mjs` | 1 | 1 | Strict target validation |
| `scripts/deploy-state.mjs` | 6 | 1 | Recovery message and exit status |
| `scripts/deploy-state.test.mjs` | 13 | 1 | Pending and complete outcomes |
| `scripts/deploy-workflow.test.mjs` | 478 | 13 | Static workflow contract |
| `scripts/fetch-cdk-cli.mjs` | 134 | 0 | Integrity and extraction |
| `scripts/fetch-cdk-cli.test.mjs` | 212 | 0 | Lock pin, byte mismatch and archive checks |
| `scripts/oidc-claims.mjs` | 88 | 0 | Direct and reusable caller verification |
| `scripts/oidc-claims.test.mjs` | 135 | 0 | Accepted and rejected claims |
| `scripts/release-assembly.mjs` | 5 | 0 | Build digest output |
| `scripts/verify-release-assets.mjs` | 6 | 1 | Verified ARN handoff |

## Baseline and blast radius

The baseline manual build ran on `main`, synthesized the selected target, checked CSP coverage, fingerprinted the assembly, and uploaded the ciphertext. The workstation held the age identity. Separate prepare and execute roles handled CloudFormation, and the toolkit enforced the staging asset freeze. Frontend and backend CD already had a shared production-write queue and independent publication checks. Git blame of the replaced build steps traced the `main` restriction and retention switch to `4273b17`, encryption to `5ad191e`, and the `prod-build` configuration to `586f372`. The reusable workflow carries forward those steps and the manual caller's `main` restriction. [Baseline toolkit grant definitions](../../infra/bootstrap/toolkit.mjs#L85-L135) · [Freeze policy](../../infra/bootstrap/toolkit.mjs#L275-L280)

Infra CD adds this trust flow.

```text
reusable build, contents read only
  -> same-run ciphertext, assembly digest, frontend digest
  -> prod-plan, gh-infra-plan -> prepare role -> guard outputs
  -> prod approval, gh-infra-execute -> execute role
     -> freeze, template, parameter and asset verification -> exact change-set ARN
  -> frontend and backend deploys, each with its own prod approval
  -> prod-plan completion reads the live component state under prod-write
```

The verifier retains the baseline checks for the exact template, stack, live parameters and staged bytes. Its new output holds the verified ARN within the execute job. A missing ARN stops execution. The component roles retain their workflow-and-environment AWS trust, and the job-side claim checker adds a caller check before their role assumptions. The standalone CDK helper compares the tarball's bytes to the reviewed lockfile and checks package identity before returning its entry point. [Frozen-release checks](../../scripts/verify-release-assets.mjs#L247-L304) · [Verified ARN handoff](../../.github/workflows/cd-infra.yml#L194-L213) · [AWS role trusts](../../infra/bootstrap/toolkit.mjs#L536-L563) · [CLI integrity check](../../scripts/fetch-cdk-cli.mjs#L86-L122)

| Control | Direct production call sites | Downstream impact |
| --- | ---: | --- |
| Reusable release build | 2 workflow callers | Manual encrypted artifact and automated infra artifact |
| Infra freshness gate | 1 execute job | Stack changes and two conditional component deploys |
| CDK CLI fetch and prepare | 1 workflow job each, plus one documented manual entry point each | One staging bucket and one application stack change set |
| Frozen verifier | 1 workflow step and 1 operator command | One stack-execution step consumes its ARN output |
| OIDC caller check | 2 workflow steps, 4 mutually exclusive calls across direct and chained modes | Two component AWS roles |
| Deploy-state CLI | 2 infrastructure jobs | Two chain decisions and the final release status |

Each direct caller count is within the skill's 1–5 range. The central infra gate still warrants close review because its one caller reaches the full application stack. The freeze denies staging bucket object writes, while the GitHub execute and prepare roles lack toolkit update permissions. [Plan and execute role grants](../../infra/bootstrap/toolkit.mjs#L172-L180) · [Role separation](../../infra/bootstrap/toolkit.mjs#L508-L525)

## Test coverage and verification

`node --test scripts/*.test.mjs infra/bootstrap/policy.test.mjs` passed **415 of 415 tests**, with zero skips. The installed Oxlint and Prettier checks and `git diff --check origin/main...HEAD` passed. The full `pnpm check` stopped at startup because the local pnpm launcher could not fetch and verify the pinned `pnpm@11.23.0`. Local Docker access also prevented a fresh `actionlint` run.

The 19-file scope was classified by risk, with close review of workflow, credentials and deploy-control changes and one-hop tracing into the toolkit, CloudFormation prepare and verify logic, S3 lifecycle and deployment-state checks. Coverage is based on inspected tests. Caller counts cover workflow and operator entry points.

| Area | Evidence in the suite | Remaining verification |
| --- | --- | --- |
| Freshness | Temporary Git history tests cover first-parent merges and component control paths | Each infra-only control supersedes a plan, including the empty-change chain path |
| Retention | Synth tests cover disabling expiration and workflow tests pin the automation input | An existing off setting and newly shortened lifecycle windows receive explicit treatment |
| Release artifact | Static tests verify encrypted upload and decryption order. Assembly tests check digest and content contracts | Both consumers validate ciphertext and archive entries before extraction |
| Secret scope and OIDC | Policy and mocked-token tests cover direct and chained claims, exact subject, rejected claims and role separation | Confirm real chained claims and prove manual artifacts cannot be opened with the pipeline identity |
| Production execution | Fixtures and unit tests cover replacements, hidden parameters, template drift, freeze policy and changed asset bytes | Confirm the no-op path, freeze refusal and approved execution on a designated validation stack or equivalent safe rollout environment |

The reviewed plan records direct-dispatch OIDC evidence and earlier guard and deploy-state reviews. The new chained OIDC claims and reusable build's environment-secret delivery remain hosted integration checks. AWS live settings, the currently deployed lifecycle, environment configuration and approval timing were outside local verification. Confidence is high for source-level findings and medium for hosted integration behavior. [Prior direct-dispatch evidence](../superpowers/plans/2026-12-02-publication-and-cicd.md#L1592-L1607) · [Prior infra guard review](PORTFOLIO_INFRA_GUARD_FOLLOW_UP_2026-12-10_83BA388.md) · [Prior deploy-state review](PORTFOLIO_DEPLOY_STATE_FOLLOW_UP_2026-12-10_09DC621.md)
