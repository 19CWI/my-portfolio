# Settings-Free `pnpm check` and CDK Feature Flags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `pnpm check` passes on a fresh clone with no `.env` and no shell variables, without a real release ever being able to use fixture values (roadmap #16). Every CDK feature flag that `aws-cdk-lib` recommends gets a recorded, tested decision, and the flags change the deployed template only in one small, separately released batch (roadmap #17).

**Architecture:** A new check-only target, `synth:check`, passes the CDK context `portfolio-synth-fixture=true` and writes to `infra/cdk.check.out`. Only in that mode does `loadConfig` fill a missing hosted zone ID with a fixture and pin the account to `000000000000`. The stack also stamps `Metadata.PortfolioSynthFixture: true` into the template, and `verifyRelease` refuses any assembly with that marker or the fixture zone ID. `pnpm check` runs `synth:check`. `pnpm synth` stays strict, and the release workflow runs it explicitly before packaging `infra/cdk.out`. The stack wiring moves from `bin/app.ts` into `definePortfolioApp()` so tests synthesize exactly what the CLI does. A flag-decision record (`infra/test/flag-decisions.ts`) and a template-diff helper pin each batch's exact template change for the production and validation stacks.

**Tech Stack:** AWS CDK (`aws-cdk-lib` 2.278.0 installed for `^2.270.0`; CLI `aws-cdk` 2.1149.0), `aws-cdk-lib/cx-api` (`CURRENTLY_RECOMMENDED_FLAGS`), Vitest, `node:test`, Turborepo 2 (strict env mode), GitHub Actions.

**Spec:** [ROADMAP.md › P3 #16 and #17](../../../ROADMAP.md). There's no separate design doc: the decisions and the measured flag inventory below complete the spec.

## Open questions (operator decides; recommendation first)

1. **How should `pnpm check` synthesize without settings?** **Recommended: a check-only target** (`synth:check`, explicit CDK context `portfolio-synth-fixture=true`, separate output `cdk.check.out`, template marker plus release guard). Alternatives:
   - Use the fixture automatically when no real account is set. Rejected: the CDK CLI fills `CDK_DEFAULT_ACCOUNT` from whatever AWS credentials the machine has, so the result would depend on the host.
   - Use an env var, `PORTFOLIO_SYNTH_FIXTURE=true`. Rejected: `bin/app.ts` loads the root `.env`, so one stray line there would apply to every synth, including an operator's strict one. A CLI context flag on a dedicated script can't leak that way.
2. **Should `pnpm synth` stay strict (fail without `HOSTED_ZONE_ID`)?** **Recommended: yes.** It's the command whose output the release packages. Only `pnpm check` and `pnpm synth:check` use the fixture.
3. **`@aws-cdk/core:enableAdditionalMetadataCollection` (recommended `true`).** It only changes `CDKMetadata.Analytics`: CDK then reports L2 property keys and BOOL/ENUM values to AWS. **Recommended: reject** (set `false` explicitly). It has no functional benefit, and it would add a `Modify AWS::CDK::Metadata` row to every release's change set. If you accept it, move it to Batch 2 and add its `~ /Resources/CDKMetadata/Properties/Analytics` change to that batch's expected list.
4. **`@aws-cdk/core:enablePartitionLiterals` (the only adoptable flag that changes the template).** It replaces `arn:${AWS::Partition}` joins with `arn:aws` literals in two IAM roles' `PermissionsBoundary`, one IAM policy and the alarms SNS topic policy's `aws:SourceArn`. The resolved values are identical. **Recommended: adopt it as Batch 2, in its own release** (Part B), after the read-only B0 check of the IAM handler permissions. If B0 shows a risk, reject it instead of widening the execution policy.
5. **`@aws-cdk/aws-lambda:useCdkManagedLogGroup` (recommended `true`).** **Recommended: reject** (`false`). It would add an `AWS::Logs::LogGroup` named `/aws/lambda/<BucketDeployment function>`. That group already exists, because the function has run, so the create fails. The execution policy also only allows log groups named `${AppStackName}-*`, so the release would fail with `is not authorized to perform logs:CreateLogGroup` and roll back. A later option is an explicit `logGroup` for the `BucketDeployment`s, as a separately reviewed change.
6. **Landing order with the other infra work.** **Recommended:**
   1. #16, this plan's Tasks 1–2. It changes no deployed resource and unblocks local checks for every other plan.
   2. Flag Batches 1a–1c (Tasks 3–6). These change the deployed template zero bytes (pinned by tests), so they need no release. Land them early, so #10's alarms and the toolkit work (#11–#13) are reviewed under the final flag set.
   3. #11–#13 follow their own plans (#10 is deployed, 2026-12-03).
   4. Batch 2 (Task 7 and Part B): release it with nothing else except PR #8's frontend change (owner decision 2026-12-03: the `<meta name="author">` tag ships in the same release). #10's topic policy is part of the reviewed diff.

### Decisions (2026-12-03, owner; recorded by the orchestrator)

1. Check-only `synth:check` target as recommended. 2. `pnpm synth` stays strict. 3. Reject
   `enableAdditionalMetadataCollection`. 4. **Adopt `enablePartitionLiterals`, following CDK's
   recommended flags**, as Batch 2 released alone with four rows (two role boundaries, the
   BucketDeployment policy and the alarms topic policy). 5. Reject `useCdkManagedLogGroup`. 6. Landing
   order as recommended, except that PR #8's unreleased author meta ships **in** the Batch 2 release instead of before it, and Task 7 lands on this branch with Tasks 1–6 (one PR, one release).

Re-review (2026-12-03, after merging `<pre-purge commit>` as `<pre-purge commit>`): `aws-cdk-lib` is still 2.278.0; the 86
undecided flags and the 82 `<unset>` count are unchanged; per-flag synths on the current stack (alarms
and media included) confirmed 83 template-neutral flags, the two rejected flags' diffs, and the fourth
partition-literals row. The alarms policy (`AlarmTopic`) already allows `sns:SetTopicAttributes`.

### Part A implementation notes (Tasks 1–6, 2026-12-03, recorded by the orchestrator)

Commits <pre-purge commit> (Task 1), <pre-purge commit> (2), <pre-purge commit> (3), <pre-purge commit> (4), <pre-purge commit> (5), <pre-purge commit> (6). Tests: infra
37 → 44 → 62, tools 63 → 66, frontend 107, backend 21. From Task 2 on, `env -u HOSTED_ZONE_ID -u
CDK_DEFAULT_ACCOUNT pnpm check` passes with no `.env`; `release-assembly.mjs create` refuses real
check-only output. Per batch, both configs: template `No changes.`, manifest differs only in
`feature-flag-report` `userValue`; `cdk flags` `<unset>` went 82 → 72 → 60 → 1 (partition literals).
Whole branch vs `main` `<pre-purge commit>`: templates and stack manifest identical in both configs.

Deviations: Task 1's gate still needed the `HOSTED_ZONE_ID` prefix (strict synth until Task 2); one
test reads `artifact.environment.name` (the assembly API returns an object); the "undecided flags stay
unconfigured" test pins the four flags `cdk.json` already set (`checkSecretUsage`, `minimizePolicies`,
`createDefaultLoggingPolicy`, `recognizeLayerVersion`) as `PRE_EXISTING_FLAGS`; `.gitignore` uses
`cdk.check.out/`; `bin/app.ts` checks the builds exist before the qualifier; the harness stubs
`PORTFOLIO_BOOTSTRAP_QUALIFIER` and `HOSTED_ZONE_ID` empty. Observed: with AWS credentials on the host,
the CDK CLI writes the credential account into a strict synth's asset URLs even with
`CDK_DEFAULT_ACCOUNT=000000000000`; the fixture account pin keeps `synth:check` host-independent.

### Review fixes and Task 7 (2026-12-03, recorded by the orchestrator)

Differential review of <pre-purge commit>..<pre-purge commit>: no security regressions; two low notes, both fixed in
<pre-purge commit>. L-1: `release-assembly.mjs` exports `SYNTH_FIXTURE_HOSTED_ZONE_ID`, and "release guards refuse
exactly the check-only synth fixture values" pins it, plus the fixture-account refusals in
`prepare-release.mjs` and deploy.yml, to `config.ts` (mutation-tested). L-2: `synth:check`'s turbo env no
longer lists `CDK_DEFAULT_ACCOUNT` (fixture synths with two different accounts were byte-identical);
the workflow test pins that and keeps it on strict `synth`.

Task 7 (<pre-purge commit>): exactly the four approved `~` rows in both configs; resolving every partition join in
those four properties of the before-template reproduces the after-template exactly. `cdk flags`: 0
`<unset>`. ROADMAP #17 stays 📋 until Part B is verified. Tests: tools 67, infra 63, frontend 107,
backend 21; settings-free gate passes.

## Measured flag inventory (2026-12-02, this worktree)

Commands (no AWS credentials: `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` pointed at nothing):
`HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ CDK_DEFAULT_ACCOUNT=000000000000 npx cdk flags --unstable=flags` (in `infra/`) lists **82** `<unset>` flags. `aws-cdk-lib`'s `CURRENTLY_RECOMMENDED_FLAGS` has **86** that `cdk.json` doesn't set. The CLI hides four whose recommended value is `false`, because they already behave as recommended.

Method: one synth per flag at its recommended value, plus a baseline and an all-at-once run. Each synth ran the real `bin/app.ts` with the real builds, version reporting on (`CDKMetadata` included, as with the CLI), the production config and the validation config (`PORTFOLIO_VALIDATION=true`). The template and `manifest.json` were diffed against the baseline.

| Class                                                                                                             | Count | Flags                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **No-op for this stack** (template and stack manifest identical; only the `feature-flag-report` artifact changes) | 82    | 61 for modules the stack doesn't use (Batch 1c list in Task 6), 12 for used or planned modules (Batch 1b, Task 5), and 9 core flags (Batch 1a, Task 4). Also no-op together: the all-82 synth matches the baseline in both configs.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Safe after a code change** (stack manifest only)                                                                | 1     | `@aws-cdk/core:explicitStackTags`: drops the `project` stack tag from the manifest, so CloudFormation would remove a propagated stack tag. Passing `tags: { project: 'portfolio' }` to the stack restores an identical manifest (verified), so it joins Batch 1a.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Changes the template without replacement**                                                                      | 2     | `@aws-cdk/core:enablePartitionLiterals` (Batch 2: `~` on `ContactFunctionServiceRole191540C4/Properties/PermissionsBoundary`, `CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRole89A01265/Properties/PermissionsBoundary` and `CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRoleDefaultPolicy88902FDF/Properties/PolicyDocument/Statement` and `OperationalAlarmsTopicPolicyF3EB4FEC/Properties/PolicyDocument/Statement` (re-measured 2026-12-03 after #10, value-identical `aws:SourceArn`), the same in both configs), and `@aws-cdk/core:enableAdditionalMetadataCollection` (`~ CDKMetadata/Properties/Analytics`; reject, open question 3). |
| **Adds a resource that would fail to deploy**                                                                     | 1     | `@aws-cdk/aws-lambda:useCdkManagedLogGroup`: `+ CustomCDKBucketDeployment…LogGroup817B64E9` (`/aws/lambda/…`, retention 731 days, `Retain`). Reject (open question 5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Replacement or removal**                                                                                        | 0     | None. Bootstrap, asset publishing and role ARNs in the manifest (`assumeRoleArn`, `cloudFormationExecutionRoleArn`, asset destinations) are unchanged for every flag, so the custom `PortfolioToolkit` needs no change. `verifyRelease` already allows the `cdk:feature-flag-report` artifact.                                                                                                                                                                                                                                                                                                                                                                                         |

Totals over the 86: 83 adopted with zero template change (82 no-op + `explicitStackTags`), 1 adopted with a template change (`enablePartitionLiterals`, pending open question 4), and 2 rejected (`useCdkManagedLogGroup`, `enableAdditionalMetadataCollection`).

## Global Constraints

- Check-only switch: CDK context key `portfolio-synth-fixture`. Only `'true'` or `true` enables it; any other value, including `'false'`, means strict. The fixture zone is `Z0123456789ABCDEFGHIJ` (the value CI already uses), the fixture account is `000000000000`, the template marker is `Metadata.PortfolioSynthFixture: true`, and the output directory is `infra/cdk.check.out`.
- `pnpm synth` and `infra/cdk.out` keep today's strict behavior: a production synth without a zone ID still throws `domain.hostedZoneId is required: set it in cdk.json or the HOSTED_ZONE_ID env var.`
- Flags change only in `infra/cdk.json`, and each batch is its own commit with its expected template changes pinned in `infra/test/flag-decisions.ts`. A batch with a non-empty expected change ships in a release containing nothing else (one owner-approved exception: PR #8's frontend change rides with Batch 2).
- Never widen `infra/bootstrap/portfolio-execution-policy.json` to make a flag deploy. Never grant `iam:DeleteRolePermissionsBoundary`. If a flag needs a new permission, reject it.
- The agent runs no AWS command, pushes nothing and opens no PR. Operator commands use profiles `admin`, `portfolio-prepare` and `portfolio-execute`, and region `us-east-1`.
- Full gate before each commit, from the repo root: `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` (Git Bash). Baselines at `<pre-purge commit>` (origin/main `<pre-purge commit>` merged): infra 37 tests, tools 63 tests, frontend 107.

## Review Focus

1. **A release packaged from fixture output.** `deploy.yml` must package a strict `pnpm synth`, and `verifyRelease` must refuse the marker and the fixture zone ID. That guard runs at create (CI), prepare and verify. Covered: Task 2 (`deploy-assembly.test.mjs`, `deploy-workflow.test.mjs`).
2. **A developer machine with credentials or a real `CDK_DEFAULT_ACCOUNT`.** `pnpm check` must still produce the same template, because the fixture pins the account. Covered: Task 1, "pins the fixture account even when CDK_DEFAULT_ACCOUNT is set".
3. **A later `aws-cdk-lib` upgrade (#15) adds recommended flags.** The check must fail until each new flag has a decision, instead of the list silently growing again. Covered: Task 7, "leaves no recommended flag undecided".
4. **#10 (or other infra work) lands before Batch 2.** Partition literals then also rewrite the new resources' ARNs, and an unreviewed wider diff must not ship. Covered: the Task 7 pinned diff fails until it is re-reviewed.
5. **The validation stack (`PortfolioSecurityValidationStack`, no domain, `portval` qualifier) diverges.** Covered: every batch test diffs both configs (Task 3 harness).

---

## Error-resolution protocol (all tasks and Part B)

When any command (agent or operator) gives output that differs from the step's **Expected**:

1. **Stop.** Don't retry, don't run the next step, don't execute a change set.
2. **Operator:** paste the **full** output, including the command and its exit code (`echo "exit=$?"`). Don't summarize, and don't trim stack traces or warnings.
3. **Agent:** classify it before proposing anything:
   - **Synth or test error** (`cdk synth`, Vitest, `tsc`). This includes `validateAgainstDefaultRules` findings, which become errors after Batch 1a.
   - **Unexpected change-set content:** any row not in the step's expected list, any `Replacement: True`/`Conditional`, any `Remove`, `Add` or `Import`, or `release:prepare` exit code 2 (SES identity).
   - **Toolkit permission:** `cdk-portfolio-cfn-exec-role… is not authorized to perform …` or `portfolio-portfolio-prepare-… is not authorized to perform …`, caused by new flag behavior.
   - **Stack failure:** `UPDATE_ROLLBACK_COMPLETE`, `UPDATE_ROLLBACK_FAILED`, or `ROLLBACK_*`.
   - **Environment:** expired session, wrong profile or account, `FreezeAssets` in the wrong state, stale download.
4. **Agent:** diagnose with superpowers:systematic-debugging (evidence, hypothesis, a minimal check, read-only where it needs AWS) before proposing a fix. Each proposed command gets its expected output and the stop condition.
5. **Never blindly retry.** A retry is allowed only after the diagnosis names the cause and the cause is gone (for example, a refreshed session).
6. **Rollback for a flag:** set the flag back in `infra/cdk.json`. Move it to `REJECTED_FLAGS` with the reason, so the tests keep it decided, then release again through Part B. Never fix a flag problem by editing the execution policy.
7. **`UPDATE_ROLLBACK_FAILED`:** follow [README › Toolkit changes and troubleshooting](../../../README.md#toolkit-changes-and-troubleshooting) and [operator setup](../../../infra/bootstrap/README.md#prepare-freeze-and-execute): find the denied rollback action, and continue the rollback with the recovery operator. Don't start a new release until the stack is `UPDATE_ROLLBACK_COMPLETE`.

---

## Part A — Code changes (this worktree, branch `worktree-synth-feature-flags`)

### Task 1: `definePortfolioApp()` and the check-only fixture in config

**Files:**

- Create: `infra/lib/portfolio-app.ts`
- Modify: `infra/bin/app.ts` (everything after `const app = new App();` moves out, except the build-existence check)
- Modify: `infra/lib/config.ts` (fixture constants, `synthFixture`, the `messageExpiration` comment at lines 23–24)
- Modify: `infra/lib/portfolio-stack.ts` (marker metadata)
- Reuse: `infra/test/support.ts` (`fakeBuilds()` and `config` already live there since #10)
- Create: `infra/test/portfolio-app.test.ts`

**Interfaces:**

- Produces (`config.ts`): `export const SYNTH_FIXTURE_CONTEXT = 'portfolio-synth-fixture'`, `export const SYNTH_FIXTURE_HOSTED_ZONE_ID = 'Z0123456789ABCDEFGHIJ'`, `export const SYNTH_FIXTURE_ACCOUNT = '000000000000'`. `PortfolioConfig.synthFixture?: boolean`.
- Produces (`portfolio-app.ts`): `export function definePortfolioApp(app: App, builds: { siteDistPath: string; contactCodePath: string }): PortfolioStack`. It reads `PORTFOLIO_VALIDATION` and `PORTFOLIO_BOOTSTRAP_QUALIFIER` from `process.env`, and keeps the qualifier check, boundary, synthesizer, stack id and `Tags.of(app).add('project', 'portfolio')` exactly as `bin/app.ts` has them today. It doesn't load `.env` (that stays in `bin/app.ts`).

- [x] **Step 1: Write the failing tests** in `infra/test/portfolio-app.test.ts`. Use `vi.stubEnv` for `HOSTED_ZONE_ID`, `CDK_DEFAULT_ACCOUNT`, `PORTFOLIO_VALIDATION` and `PORTFOLIO_BOOTSTRAP_QUALIFIER` in each test, with `afterEach(() => vi.unstubAllEnvs())`. The context is `{ portfolio: <cdk.json context.portfolio> }`, read from `resolve(__dirname, '../cdk.json')`, plus each test's extras. Assemble with `app.synth().getStackByName(id)`.
  - `it('synthesizes the production stack through the toolkit roles with the project tag')`: `HOSTED_ZONE_ID=ZREALZONE0000000000`, `CDK_DEFAULT_ACCOUNT=123456789012`. Expect `artifact.assumeRoleArn` to be `'arn:${AWS::Partition}:iam::123456789012:role/portfolio-portfolio-prepare-us-east-1'`, `artifact.tags` to equal `{ project: 'portfolio' }`, `artifact.environment` to be `'aws://123456789012/us-east-1'`, and `artifact.template.Metadata?.PortfolioSynthFixture` to be undefined.
  - `it('still requires a hosted zone ID without the check-only context')`: `HOSTED_ZONE_ID=''`. Expect `definePortfolioApp` to throw `/hostedZoneId is required/`.
  - `it('fills a missing hosted zone ID and marks the template in check-only synth')`: context `'portfolio-synth-fixture': 'true'`, `HOSTED_ZONE_ID=''`. Expect `loadConfig(app).domain?.hostedZoneId` to be `SYNTH_FIXTURE_HOSTED_ZONE_ID` and `template.Metadata.PortfolioSynthFixture` to be `true`. The `AWS::Route53::RecordSet` `HostedZoneId` is `'Z0123456789ABCDEFGHIJ'`.
  - `it('pins the fixture account even when CDK_DEFAULT_ACCOUNT is set')`: fixture context, `CDK_DEFAULT_ACCOUNT=123456789012`. Expect `artifact.environment` to be `'aws://000000000000/us-east-1'`.
  - `it('keeps a configured hosted zone ID in check-only synth')`: fixture context, `HOSTED_ZONE_ID=ZREALZONE0000000000`. Expect the record set `HostedZoneId` to be `'ZREALZONE0000000000'`.
  - `it('treats only true as the check-only switch')`: context value `'false'`, then `'yes'`, with `HOSTED_ZONE_ID=''`. Both throw `/hostedZoneId is required/`.
  - `it('builds the isolated validation stack with the portval qualifier')`: `PORTFOLIO_VALIDATION=true`, no zone. Expect stack id `PortfolioSecurityValidationStack`, no `AWS::Route53::RecordSet`, and `assumeRoleArn` ending in `role/portfolio-portval-prepare-us-east-1`.

- [x] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra exec vitest run test/portfolio-app.test.ts`
Expected: FAIL, cannot resolve `../lib/portfolio-app`.

- [x] **Step 3: Implement**
  - `config.ts`: `synthFixture = [true, 'true'].includes(app.node.tryGetContext(SYNTH_FIXTURE_CONTEXT))`. `account: synthFixture ? SYNTH_FIXTURE_ACCOUNT : env.CDK_DEFAULT_ACCOUNT`. `hostedZoneId: env.HOSTED_ZONE_ID || ctx.domain.hostedZoneId || (synthFixture ? SYNTH_FIXTURE_HOSTED_ZONE_ID : '')`. Return `synthFixture`. Replace the two conflicting JSDoc blocks on `messageExpiration` (lines 23–24) with one: `/** Expire contact messages under messages/ after 180 days and noncurrent versions after 7 (default on; PORTFOLIO_MESSAGE_EXPIRATION=false keeps them). */`. Document the three constants: "check-only synth (`pnpm check`); never in a release, see verifyRelease".
  - `portfolio-stack.ts`: when `config.synthFixture`, set `this.templateOptions.metadata = { ...this.templateOptions.metadata, PortfolioSynthFixture: true }`.
  - `portfolio-app.ts` and `bin/app.ts` as in Interfaces. `bin/app.ts` keeps the `.env` load, the `repoRoot` paths and the missing-build error, then calls `definePortfolioApp(app, { siteDistPath, contactCodePath })`.

- [x] **Step 4: Run them and see them pass**

Run: `pnpm --filter @portfolio/infra test`
Expected: PASS, 44 tests (37 + 7).

- [x] **Step 5: The strict synth still works (local)**

Run: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ CDK_DEFAULT_ACCOUNT=000000000000 pnpm synth`
Expected: success, with no `PortfolioSynthFixture` in `infra/cdk.out/PortfolioStack.template.json`. Byte equality with `main`'s template is checked in Task 3 Step 4, once the diff tool exists.

- [x] **Step 6: Commit**

```bash
git add infra/lib/portfolio-app.ts infra/bin/app.ts infra/lib/config.ts infra/lib/portfolio-stack.ts infra/test/portfolio-app.test.ts
git commit -m "refactor(infra): define the app in lib and add a check-only synth fixture"
```

### Task 2: `pnpm check` uses `synth:check`; releases stay strict and refuse fixtures

**Files:**

- Modify: `infra/package.json` (add `"synth:check": "cdk synth --quiet --output cdk.check.out --context portfolio-synth-fixture=true"`)
- Modify: `turbo.json` (add `@portfolio/infra#synth:check`: same `dependsOn` and `env` as `@portfolio/infra#synth`, `outputs: ["cdk.check.out/**"]`)
- Modify: `package.json` (`check` runs `turbo run typecheck test build synth:check`; add `"synth:check": "turbo run synth:check"`)
- Modify: `.gitignore`, `.prettierignore` (`**/cdk.check.out`), `.oxlintrc.json` (`"**/cdk.check.out/**"`)
- Modify: `.github/workflows/ci.yml` (remove the `env:` block with `CDK_DEFAULT_ACCOUNT` and `HOSTED_ZONE_ID` from "Check repository")
- Modify: `.github/workflows/deploy.yml` (add `- run: pnpm synth` between `- run: pnpm check` and "Package and fingerprint the release assembly")
- Modify: `scripts/release-assembly.mjs` (`verifyRelease`, after the transform check)
- Modify: `scripts/deploy-assembly.test.mjs`, `scripts/deploy-workflow.test.mjs`
- Modify: `README.md` (Development table rows for `pnpm synth` and `pnpm check`; new row `pnpm synth:check`; Releasing step 1: 'runs `pnpm check` before packaging' becomes 'runs `pnpm check`, then a strict `pnpm synth`, before packaging'), `.env.example` (`HOSTED_ZONE_ID` comment), `ROADMAP.md` (#16 ✅)

**Interfaces:**

- Consumes: Task 1's context key, fixture zone and marker.
- Produces: `verifyRelease` throws `Error('Release assembly was synthesized by the check-only fixture target.')` when `template.Metadata?.PortfolioSynthFixture` is truthy or the serialized template contains `Z0123456789ABCDEFGHIJ`. Keep the constant in the script with a comment pointing at `SYNTH_FIXTURE_HOSTED_ZONE_ID`.

- [x] **Step 1: Write the failing tests**
  - `deploy-assembly.test.mjs`, `test('refuses assemblies synthesized by the check-only fixture target')`: build `fixture(t)`, overwrite `source/stack.template.json` with `{ Metadata: { PortfolioSynthFixture: true }, Resources: {} }`, `createRelease`, then `assert.throws(() => verifyRelease(release, expected), /check-only fixture/)`. Repeat with a fresh fixture whose template is `{ Resources: { R: { Type: 'AWS::Route53::RecordSet', Properties: { HostedZoneId: 'Z0123456789ABCDEFGHIJ' } } } }`.
  - `deploy-workflow.test.mjs`, `test('pnpm check synthesizes only the check-only target, and CI needs no synth settings')`: the root `package.json` `scripts.check` matches `/\bsynth:check\b/` and doesn't match `/\bsynth(?!:)\b/`. `infra/package.json` `scripts['synth:check']` contains `--context portfolio-synth-fixture=true` and `--output cdk.check.out`. `scripts.synth` doesn't match `/fixture/`. `ci.yml` doesn't match `/HOSTED_ZONE_ID|CDK_DEFAULT_ACCOUNT/`.
  - `deploy-workflow.test.mjs`, `test('release builds package a strict synth, never check-only output')`: in `deploy.yml`, `indexOf('run: pnpm check') < indexOf('run: pnpm synth\n')` (allow `\r\n`) `< indexOf('release-assembly.mjs create infra/cdk.out')`, and the source doesn't match `/synth-fixture|synth:check|cdk\.check\.out/`.

- [x] **Step 2: Run them and see them fail**

Run: `pnpm test:tools`
Expected: the three new tests FAIL, and the other 63 pass.

- [x] **Step 3: Implement** the file changes listed above. README: `pnpm synth` "Strict synth to `infra/cdk.out` (the release input); needs `HOSTED_ZONE_ID` when a domain is configured". `pnpm check` "… synth via `synth:check`: fixture zone and account, output `infra/cdk.check.out`; releases refuse it". `.env.example`: `# Needed by pnpm synth for the custom domain. pnpm check uses a fixture when empty.`

- [x] **Step 4: Run them and see them pass, then the settings-free check**

```sh
pnpm test:tools                                                   # 66 pass
env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check           # passes; no .env in the worktree
grep -c PortfolioSynthFixture infra/cdk.check.out/PortfolioStack.template.json   # 1
env -u HOSTED_ZONE_ID pnpm synth; echo "exit=$?"                  # exit=1, "domain.hostedZoneId is required"
HOSTED_ZONE_ID=ZREALZONE0000000000 CDK_DEFAULT_ACCOUNT=123456789012 pnpm synth
grep -c PortfolioSynthFixture infra/cdk.out/PortfolioStack.template.json         # 0
```

Known failure: if Turbo replays a cached `synth:check` that is missing `cdk.check.out`, the `outputs` glob is wrong. Fix `turbo.json`, don't add `--force` to scripts.

- [x] **Step 5: Commit**

```bash
git add infra/package.json turbo.json package.json .gitignore .prettierignore .oxlintrc.json .github/workflows/ci.yml .github/workflows/deploy.yml scripts/release-assembly.mjs scripts/deploy-assembly.test.mjs scripts/deploy-workflow.test.mjs README.md .env.example ROADMAP.md
git commit -m "build: run a settings-free check-only synth and keep release synth strict"
```

### Task 3: Template-diff tool and the flag-decision harness (no flag changes)

**Files:**

- Create: `infra/scripts/template-diff.ts`, `infra/test/template-diff.test.ts`
- Create: `infra/test/flag-decisions.ts`, `infra/test/feature-flags.test.ts`
- Modify: `infra/tsconfig.json` (`"include": ["bin", "lib", "scripts", "test"]`)

**Interfaces:**

- Produces (`scripts/template-diff.ts`): `export interface TemplateChange { op: '+' | '-' | '~'; path: string; before?: unknown; after?: unknown }`, `export function templateDiff(before: unknown, after: unknown): TemplateChange[]`, `export function formatChange(change: TemplateChange): string` (returns `` `${op} ${path}` ``). Plain objects recurse. Arrays and scalars compare as whole values (one `~` at the array's path). Paths are JSON Pointers: `/`-joined, with `~` escaped as `~0` and `/` as `~1`. Results are sorted by path. CLI (`tsx scripts/template-diff.ts <before.json> <after.json>`): prints `No changes.`, or for each change `formatChange(c)` followed by indented `before:`/`after:` JSON. Always exits 0 on valid input.
- Produces (`test/flag-decisions.ts`): `export type FlagBatch = 'core' | 'used-modules' | 'unused-modules' | 'partition-literals'`. `export const FLAG_BATCHES: Record<FlagBatch, string[]>` (all empty in this task). `export const REJECTED_FLAGS: Record<string, { value: false; reason: string }>` (empty). `export const EXPECTED_CHANGES: Record<FlagBatch | 'rejected', string[]>` (all `[]`). `export function decidedValue(flag: string): unknown` returns `REJECTED_FLAGS[flag].value` or `CURRENTLY_RECOMMENDED_FLAGS[flag]`.
- Produces (`feature-flags.test.ts`): `synthPortfolio(context: Record<string, unknown>, validation: boolean): { template: unknown; tags: Record<string, string> }`. It uses `definePortfolioApp(new App({ context: { ...context, 'portfolio-synth-fixture': 'true' }, analyticsReporting: true }), fakeBuilds())` (`fakeBuilds` imported from `./support`), with `vi.stubEnv('PORTFOLIO_VALIDATION', String(validation))`.

- [x] **Step 1: Write the failing tests**
  - `template-diff.test.ts`: `it('reports added, removed and changed paths')` with `{a:1,b:{c:2}}` → `{b:{c:3},d:4}` gives `['- /a', '~ /b/c', '+ /d']`. `it('treats arrays as whole values')`: `{s:[1,2]}` → `{s:[2,1]}` gives `['~ /s']`. `it('escapes keys as JSON Pointer')`: key `'@aws-cdk/core:x'` gives the path `/@aws-cdk~1core:x`. `it('returns nothing for equal documents')`.
  - `feature-flags.test.ts`. Use `cdkContext`, the parsed `infra/cdk.json` `context`.
    - `it('decides each flag at most once, and only flags aws-cdk-lib recommends')`: the batch lists and the `REJECTED_FLAGS` keys don't overlap, and each is a key of `CURRENTLY_RECOMMENDED_FLAGS`.
    - `it('configures every decided flag in cdk.json at its decided value')`.
    - `it('leaves undecided recommended flags unconfigured')`.
    - `it.each` over every `FlagBatch` plus `'rejected'`, × `[false, true]` validation: `'%s batch changes the template exactly as reviewed (validation=%s)'`. `formatChange` over `templateDiff(synthPortfolio(withoutBatch, v).template, synthPortfolio(cdkContext, v).template)` equals `EXPECTED_CHANGES[batch]`, where `withoutBatch` is `cdkContext` minus the batch's keys.
    - `it('keeps the project tag on the stack')`: `tags` equals `{ project: 'portfolio' }` in both configs.

- [x] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra exec vitest run test/template-diff.test.ts test/feature-flags.test.ts`
Expected: FAIL, cannot resolve `../scripts/template-diff`.

- [x] **Step 3: Implement** the three modules as in Interfaces.

- [x] **Step 4: Run them and see them pass, then the refactor parity check from Task 1**

Run: `pnpm --filter @portfolio/infra test`
Expected: PASS (44 from Task 1, plus 4 diff tests and the harness tests).

The parity check: `git diff main --stat -- infra/cdk.json` is empty at this point. Compare the strict template from `main`'s build with this branch's. To get `main`'s template, synthesize it once in a temporary detached worktree in the scratch directory (`git worktree add --detach "$TMPDIR/main-wt" main && (cd "$TMPDIR/main-wt" && pnpm install --frozen-lockfile --prefer-offline && pnpm build && cd infra && HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ CDK_DEFAULT_ACCOUNT=000000000000 npx cdk synth --quiet)`). `--detach` because the main checkout has `main` checked out; `npx cdk synth` after a clean `pnpm build` because Turbo can replay a stale cached `cdk.out` when `frontend/dist` has leftover files. Run the same `npx cdk synth --quiet` in this branch's `infra/` after a clean `pnpm build`, then `pnpm --filter @portfolio/infra exec tsx scripts/template-diff.ts "$TMPDIR/main-wt/infra/cdk.out/PortfolioStack.template.json" "$PWD/infra/cdk.out/PortfolioStack.template.json"`.
Expected: `No changes.` Remove the temporary worktree afterwards with `git worktree remove --force "$TMPDIR/main-wt"` (it has untracked builds).

- [x] **Step 5: Commit**

```bash
git add infra/scripts/template-diff.ts infra/test/template-diff.test.ts infra/test/flag-decisions.ts infra/test/feature-flags.test.ts infra/tsconfig.json
git commit -m "test(infra): pin feature-flag template changes per batch"
```

### Batch procedure (Tasks 4–7)

Each batch task follows these steps. The agent runs all of them locally; none needs credentials.

1. **Before snapshot** (real builds, both configs):

```sh
pnpm synth:check && cp infra/cdk.check.out/PortfolioStack.template.json "$TMPDIR/before.prod.json" && cp infra/cdk.check.out/manifest.json "$TMPDIR/before.prod.manifest.json"
PORTFOLIO_VALIDATION=true pnpm synth:check && cp infra/cdk.check.out/PortfolioSecurityValidationStack.template.json "$TMPDIR/before.val.json"
```

2. **Failing test:** add the batch's flags to `FLAG_BATCHES[<batch>]` (and any rejections to `REJECTED_FLAGS`) and its `EXPECTED_CHANGES`. Run `pnpm --filter @portfolio/infra test`. Expected: FAIL in "configures every decided flag in cdk.json at its decided value".
3. **Edit `infra/cdk.json`:** add each flag at `decidedValue(flag)`, keeping the existing keys first.
4. **Tests pass:** run `pnpm --filter @portfolio/infra test`.
5. **After snapshot and diff:**

```sh
pnpm synth:check
pnpm --filter @portfolio/infra exec tsx scripts/template-diff.ts "$TMPDIR/before.prod.json" "$PWD/infra/cdk.check.out/PortfolioStack.template.json"
pnpm --filter @portfolio/infra exec tsx scripts/template-diff.ts "$TMPDIR/before.prod.manifest.json" "$PWD/infra/cdk.check.out/manifest.json"
PORTFOLIO_VALIDATION=true pnpm synth:check
pnpm --filter @portfolio/infra exec tsx scripts/template-diff.ts "$TMPDIR/before.val.json" "$PWD/infra/cdk.check.out/PortfolioSecurityValidationStack.template.json"
```

Expected: both template diffs print exactly the batch's `EXPECTED_CHANGES`, or `No changes.` for an empty list. The manifest diff only shows `/artifacts/aws-cdk-lib~1feature-flag-report/…` paths, plus `stackTemplateAssetObjectUrl` and the template asset key when the template changed. Anything else means stop and follow the protocol.

6. **CLI cross-check:** `pnpm --filter @portfolio/infra exec cdk flags --unstable=flags -c portfolio-synth-fixture=true | grep -c '<unset>'` must print the task's expected count.
7. **Gate and commit:** `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`, then commit `infra/cdk.json` and `infra/test/flag-decisions.ts` (and any code the task names).

### Task 4: Batch 1a, core flags (zero template change)

**Files:** `infra/cdk.json`, `infra/test/flag-decisions.ts`, `infra/lib/portfolio-app.ts` (stack `tags`)

- `FLAG_BATCHES.core`: `@aws-cdk/core:annotationsInValidationReport`, `@aws-cdk/core:aspectPrioritiesMutating`, `@aws-cdk/core:cfnIncludeRejectComplexResourceUpdateCreatePolicyIntrinsics`, `@aws-cdk/core:defaultCrossStackReferences` (`"weak"`), `@aws-cdk/core:explicitStackTags`, `@aws-cdk/core:includePrefixInUniqueNameGeneration`, `@aws-cdk/core:target-partitions` (`["aws","aws-cn"]`), `@aws-cdk/core:validateAgainstDefaultRules`, `@aws-cdk/core:validateSnapshotRemovalPolicy`. `EXPECTED_CHANGES.core = []`.
- `REJECTED_FLAGS['@aws-cdk/core:enableAdditionalMetadataCollection'] = { value: false, reason: 'Expands CDK usage telemetry; no functional benefit; would modify CDKMetadata in every release.' }` (open question 3).
- Code: in `definePortfolioApp`, pass `tags: { project: 'portfolio' }` to `PortfolioStack` and keep `Tags.of(app).add('project', 'portfolio')` for resources. Without it, "keeps the project tag on the stack" fails as soon as `explicitStackTags` is on. That's the intended red step.
- Step 6 expected `<unset>` count: **72**.
- Known failure: `validateAgainstDefaultRules` makes CloudFormation rule findings synth errors. If synth fails, paste the finding. Fix the resource, not the flag. If it's a false positive, raise it as a new open question.
- Commit: `feat(infra): adopt the core CDK feature flags with explicit stack tags`

### Task 5: Batch 1b, flags for modules this stack uses or #10 will use (zero template change)

**Files:** `infra/cdk.json`, `infra/test/flag-decisions.ts`

- `FLAG_BATCHES['used-modules']`: `@aws-cdk/aws-cloudfront:defaultFunctionRuntimeV2_0`, `@aws-cdk/aws-cloudfront:defaultViewerProtocolPolicyRedirectToHttps`, `@aws-cdk/aws-cloudwatch-actions:changeLambdaPermissionLogicalIdForLambdaAction`, `@aws-cdk/aws-iam:importedRoleStackSafeDefaultPolicyName`, `@aws-cdk/aws-iam:importedUserAndGroupStackSafeDefaultPolicyName`, `@aws-cdk/aws-iam:oidcRejectUnauthorizedConnections`, `@aws-cdk/aws-lambda:createNewPoliciesWithAddToRolePolicy` (`false`), `@aws-cdk/aws-route53-targets:userPoolDomainNameMethodWithoutCustomResource`, `@aws-cdk/aws-s3:keepNotificationInImportedBucket` (`false`), `@aws-cdk/aws-s3:publicAccessBlockedByDefault`, `@aws-cdk/aws-s3:serverAccessLogsUseBucketPolicy`, `@aws-cdk/aws-s3:setUniqueReplicationRoleName`, `@aws-cdk/aws-sns-subscriptions:restrictSqsDescryption`. `EXPECTED_CHANGES['used-modules'] = []`.
- `REJECTED_FLAGS['@aws-cdk/aws-lambda:useCdkManagedLogGroup'] = { value: false, reason: 'Adds /aws/lambda/<BucketDeployment fn> log group: already exists, and outside the execution policy\'s ${AppStackName}-* log-group scope.' }` (open question 5). `EXPECTED_CHANGES.rejected = []`.
- Step 6 expected `<unset>` count: **60**.
- Commit: `feat(infra): adopt CDK feature flags for the modules the stack uses`

### Task 6: Batch 1c, flags for modules the stack doesn't use (zero template change)

**Files:** `infra/cdk.json`, `infra/test/flag-decisions.ts`

- `FLAG_BATCHES['unused-modules']`, all `true` except the two marked: `@aws-cdk-containers/ecs-service-extensions:enableDefaultLogDriver`, `@aws-cdk/aws-apigateway:authorizerChangeDeploymentLogicalId`, `@aws-cdk/aws-apigateway:disableCloudWatchRole`, `@aws-cdk/aws-apigateway:logGroupDestinationArnWithoutWildcard`, `@aws-cdk/aws-apigateway:requestValidatorUniqueId`, `@aws-cdk/aws-appsync:appSyncGraphQLAPIScopeLambdaPermission`, `@aws-cdk/aws-appsync:useArnForSourceApiAssociationIdentifier`, `@aws-cdk/aws-autoscaling:generateLaunchTemplateInsteadOfLaunchConfig`, `@aws-cdk/aws-batch:defaultToAL2023`, `@aws-cdk/aws-codedeploy:removeAlarmsFromDeploymentGroup`, `@aws-cdk/aws-codepipeline-actions:useNewDefaultBranchForCodeCommitSource`, `@aws-cdk/aws-codepipeline:crossAccountKeyAliasStackSafeResourceName`, `@aws-cdk/aws-codepipeline:crossAccountKeysDefaultValueToFalse`, `@aws-cdk/aws-codepipeline:defaultPipelineTypeToV2`, `@aws-cdk/aws-dynamodb:resourcePolicyPerReplica`, `@aws-cdk/aws-dynamodb:retainTableReplica`, `@aws-cdk/aws-ec2:bastionHostUseAmazonLinux2023ByDefault`, `@aws-cdk/aws-ec2:ebsDefaultGp3Volume`, `@aws-cdk/aws-ec2:ec2SumTImeoutEnabled`, `@aws-cdk/aws-ec2:launchTemplateDefaultUserData`, `@aws-cdk/aws-ec2:requirePrivateSubnetsForEgressOnlyInternetGateway`, `@aws-cdk/aws-ec2:restrictDefaultSecurityGroup`, `@aws-cdk/aws-ec2:uniqueImdsv2TemplateName`, `@aws-cdk/aws-ecs-patterns:secGroupsDisablesImplicitOpenListener`, `@aws-cdk/aws-ecs-patterns:uniqueTargetGroupId`, `@aws-cdk/aws-ecs:arnFormatIncludesClusterName`, `@aws-cdk/aws-ecs:disableExplicitDeploymentControllerForCircuitBreaker`, `@aws-cdk/aws-ecs:reduceEc2FargateCloudWatchPermissions`, `@aws-cdk/aws-ecs:removeDefaultDeploymentAlarm`, `@aws-cdk/aws-ecs:removeEmptyLoadBalancers`, `@aws-cdk/aws-efs:denyAnonymousAccess`, `@aws-cdk/aws-efs:mountTargetOrderInsensitiveLogicalId`, `@aws-cdk/aws-eks:defaultToAL2023`, `@aws-cdk/aws-eks:nodegroupNameAttribute`, `@aws-cdk/aws-eks:useNativeOidcProvider`, `@aws-cdk/aws-elasticloadbalancingV2:albDualstackWithoutPublicIpv4SecurityGroupRulesDefault`, `@aws-cdk/aws-elasticloadbalancingv2:networkLoadBalancerWithSecurityGroupByDefault`, `@aws-cdk/aws-elasticloadbalancingv2:usePostQuantumTlsPolicy`, `@aws-cdk/aws-events:eventsTargetQueueSameAccount`, `@aws-cdk/aws-events:requireEventBusPolicySid`, `@aws-cdk/aws-kms:aliasNameRef`, `@aws-cdk/aws-kms:applyImportedAliasPermissionsToPrincipal`, `@aws-cdk/aws-kms:reduceCrossAccountRegionPolicyScope`, `@aws-cdk/aws-lambda-nodejs:sdkV3ExcludeSmithyPackages`, `@aws-cdk/aws-lambda-nodejs:useLatestRuntimeVersion`, `@aws-cdk/aws-opensearchservice:enableOpensearchMultiAzWithStandby`, `@aws-cdk/aws-rds:auroraClusterChangeScopeOfInstanceParameterGroupWithEachParameters`, `@aws-cdk/aws-rds:databaseProxyUniqueResourceName`, `@aws-cdk/aws-rds:preventRenderingDeprecatedCredentials`, `@aws-cdk/aws-rds:setCorrectValueForDatabaseInstanceReadReplicaInstanceResourceId`, `@aws-cdk/aws-redshift:columnId`, `@aws-cdk/aws-route53-patterns:useDistribution`, `@aws-cdk/aws-route53-patters:useCertificate`, `@aws-cdk/aws-secretsmanager:useAttachedSecretResourcePolicyForSecretTargetAttachments`, `@aws-cdk/aws-signer:signingProfileNamePassedToCfn`, `@aws-cdk/aws-stepfunctions-tasks:enableEmrServicePolicyV2`, `@aws-cdk/aws-stepfunctions-tasks:fixRunEcsTaskPolicy`, `@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2`, `@aws-cdk/custom-resources:logApiResponseDataPropertyTrueDefault` (`false`), `@aws-cdk/customresources:installLatestAwsSdkDefault` (`false`), `@aws-cdk/s3-notifications:addS3TrustKeyPolicyForSnsSubscriptions`. That's 61. `EXPECTED_CHANGES['unused-modules'] = []`.
- Step 6 expected `<unset>` count: **1** (`enablePartitionLiterals`).
- Commit: `feat(infra): adopt CDK feature flags for modules the stack doesn't use`

**After Task 6:** Batches 1a–1c can merge as one PR (with Tasks 1–3) with no release: the deployed template is unchanged. Record this in the PR description, together with the Step 5 outputs.

### Task 7: Batch 2, partition literals (template change; released via Part B with PR #8's frontend change)

**Precondition:** open question 4 is answered "adopt" (owner decision 2026-12-03, including the alarms topic-policy row). If it's "reject", add the flag to `REJECTED_FLAGS` (value `false`, with the reason) instead. The expected changes are then `[]`, there's no release, and Part B is skipped.

**Branching (owner decision 2026-12-03):** Task 7 lands on `worktree-synth-feature-flags` after Task 6, so Tasks 1–7 are one PR and Part B is one release that also carries PR #8's frontend change. The PR description records the per-batch `No changes.` outputs for Tasks 4–6 and the four approved partition-literal pairs. Before merging, re-run the pinned diff on the PR rebased/merged with current `main`: any line beyond the four approved ones (for example from #6, #13 or #14 if they merged meanwhile) means stop and get approval. Merge the PR only right before Part B, and nothing else merges to `main` between its merge and B5.

**Files:** `infra/cdk.json`, `infra/test/flag-decisions.ts`, `infra/test/feature-flags.test.ts`, `README.md`, `ROADMAP.md`

- `FLAG_BATCHES['partition-literals'] = ['@aws-cdk/core:enablePartitionLiterals']`.
- `EXPECTED_CHANGES['partition-literals']` (same in both configs; measured 2026-12-03 with #10 merged):
  - `~ /Resources/ContactFunctionServiceRole191540C4/Properties/PermissionsBoundary`
  - `~ /Resources/CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRole89A01265/Properties/PermissionsBoundary`
  - `~ /Resources/CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRoleDefaultPolicy88902FDF/Properties/PolicyDocument/Statement`
  - `~ /Resources/OperationalAlarmsTopicPolicyF3EB4FEC/Properties/PolicyDocument/Statement`
- Value test (review I-1, <pre-purge commit>): `partition-literals batch only turns partition joins into arn:aws literals`, in both configs. The before-template with pure-string partition joins resolved **only at the four `EXPECTED_CHANGES` paths** (`resolvePartitionJoinsAt` in `flag-decisions.ts`) must deep-equal the after-template. Scoped, not whole-template: the flag leaves the AWS-managed `AWSLambdaBasicExecutionRole` ARNs in `ManagedPolicyArns` as joins. A mutation (`s3:PutObject` added inside an approved statement) passes the path-list test and fails this one.
- New test: `it('leaves no recommended flag undecided')`. Every key of `CURRENTLY_RECOMMENDED_FLAGS` is in a batch, in `REJECTED_FLAGS`, or in `PRE_EXISTING_FLAGS` (the four flags `cdk.json` already set before this plan: move it from `feature-flags.test.ts` to `flag-decisions.ts` and export it).
- In the Step 5 diff, each `after:` value must equal the `before:` value with `{"Fn::Join":["",["arn:",{"Ref":"AWS::Partition"},…]]}` resolved to `arn:aws…`, and no other text changed. The agent checks this by eye on the printed JSON and quotes the four before/after pairs in the PR description.
- #10's topic policy line is included (owner-approved on re-review, 2026-12-03). Any other extra line (for example from #6 or #14) means stop and get explicit approval.
- Docs: README gets a short "CDK feature flags" note under Notes & decisions: decisions live in `infra/test/flag-decisions.ts`, a new recommended flag fails `pnpm check` until it's decided, and the batch procedure is in this plan. ROADMAP #17 is ✅ after Part B (or after this task if rejected).
- Step 6 expected `<unset>` count: **0** (the default view lists no flags; `cdk flags --all --unstable=flags` shows the two rejected flags with User `false`).
- Commit: `feat(infra): adopt CDK partition literals (template change; releases with PR #8 via Part B)`

---

## Part B — Release Batch 2 (operator runs and pastes results back; agent validates)

Run this only if Task 7 adopted the flag, its PR merged, and `main` has no other unreleased change except PR #8's frontend change. The agent checks the last condition from the pasted change set in B3. Each step lists **Operator commands**, **What to paste**, the **Agent check** and **Known failure modes**. Steps marked GATE need an explicit "GO" from the operator after the agent's check passes.

### B0: Pre-flight (read-only, admin)

**Operator commands:**

```sh
aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 \
  --query 'Stacks[0].[StackStatus,LastUpdatedTime]' --output text
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query "Stacks[0].Parameters[?ParameterKey=='FreezeAssets'].ParameterValue" --output text
for t in AWS::IAM::Role AWS::IAM::Policy AWS::SNS::TopicPolicy; do
  f="schema-${t//::/-}.json"   # a file, not a pipe: Git Bash's winpty node alias can't read stdin
  aws cloudformation describe-type --type RESOURCE --type-name "$t" --profile admin --region us-east-1 \
    --query Schema --output text > "$f"
  node.exe -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log(process.argv[2],JSON.stringify(j.handlers?.update?.permissions??null))" "$f" "$t"
  rm -f "$f"
done
```

**Paste:** all output.

**Agent check:** the stack is `UPDATE_COMPLETE` or `CREATE_COMPLETE`, and `FreezeAssets` is `false`. Compare each update-handler action with `portfolio-execution-policy.json` (`BoundedWorkloadRoles`, `WorkloadRolePolicies`, `LambdaBasicLoggingPolicy`), and the TopicPolicy handler actions against `portfolio-alarms-policy.json` (`AlarmTopic`). The resolved property values don't change, so the handlers should only read and re-put. List any handler action the policy lacks, and assess whether an identical-value update would call it. If it plausibly could, and that includes `iam:DeleteRolePermissionsBoundary`: **STOP**, and switch to rejecting the flag. A failed update's rollback would make the same call and end in `UPDATE_ROLLBACK_FAILED`.

### B1: Build the release

**Operator commands:** README › Releasing step 1, unchanged:

```sh
gh workflow run deploy.yml --ref main -f target=production -f origin-stage=signed -f expire-messages=true
sleep 10
run_id=$(gh run list --workflow deploy.yml --limit 1 --json databaseId -q '.[0].databaseId')
gh run watch "$run_id" --exit-status
commit=$(gh run view "$run_id" --json headSha -q .headSha)
assembly_sha256=$(gh run view "$run_id" --log | grep -o 'Assembly SHA-256: [a-f0-9]\{64\}' | head -1 | cut -d' ' -f3)
release_dir=~/portfolio-releases/$run_id
gh run download "$run_id" -n "portfolio-assembly-$commit" -D "$release_dir"
echo "$run_id $commit $assembly_sha256 $release_dir"
grep -c PortfolioSynthFixture "$release_dir"/assembly/PortfolioStack.template.json
```

**Paste:** the `echo` line, the `grep -c` result and the `gh run watch` tail.

**Agent check:** `commit` is the Task 7 merge commit on `main`, the run succeeded, and `grep -c` printed `0`.
**Known failure modes:** the workflow fails at `pnpm synth` with `hostedZoneId is required` (the `HOSTED_ZONE_ID` repository variable is missing): set it with `gh variable set`, and don't change code. It fails at "Package and fingerprint" with `check-only fixture`: a fixture got into strict synth, so stop and debug Task 2.

### B2: Prepare the change set (prepare profile)

**Operator commands:** README › Releasing step 2:

```sh
eval "$(aws configure export-credentials --profile portfolio-prepare --format env)"
pnpm release:prepare "$release_dir" "$commit" "$run_id" "$assembly_sha256"; echo "exit=$?"
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_CREDENTIAL_EXPIRATION
```

**Paste:** the full output, including `Prepared change set: <arn>` and `exit=`. Then set `change_set_arn=<arn>`.
**Agent check:** `exit=0`. The `current credentials could not be used to assume … Proceeding anyway` and `Bootstrap stack outdated` notices are expected (README troubleshooting table). `exit=2` (SES identity) means STOP.

### B3: Change-set review (GATE)

**Operator commands:**

```sh
aws cloudformation describe-change-set --change-set-name "$change_set_arn" --profile portfolio-execute --region us-east-1 \
  --output json --query '{Status:Status,ExecutionStatus:ExecutionStatus,Changes:Changes}' > "$release_dir/change-set.json"
cat "$release_dir/change-set.json"
```

**Paste:** the whole JSON.

**Agent check:** save it to the scratchpad, then list the rows:

```sh
node -e "const c=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log(c.Status,c.ExecutionStatus);for(const {ResourceChange:r} of c.Changes)console.log([r.Action,r.ResourceType,r.LogicalResourceId,r.Replacement,(r.Details||[]).map(d=>d.Target.Attribute+':'+(d.Target.Name||'')+':'+d.Target.RequiresRecreation).join(',')].join(' '))" change-set.json
```

Expected: `CREATE_COMPLETE AVAILABLE` and exactly six rows, in any order: the four partition-literal rows, plus PR #8's two site deployments:

- `Modify AWS::IAM::Role ContactFunctionServiceRole191540C4 False Properties:PermissionsBoundary:Never`
- `Modify AWS::IAM::Role CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRole89A01265 False Properties:PermissionsBoundary:Never`
- `Modify AWS::IAM::Policy CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRoleDefaultPolicy88902FDF False Properties:PolicyDocument:Never`
- `Modify AWS::SNS::TopicPolicy OperationalAlarmsTopicPolicyF3EB4FEC False Properties:PolicyDocument:Never`
- `Modify Custom::CDKBucketDeployment SiteDeployShellCustomResource35592FBE Conditional …` and `Modify Custom::CDKBucketDeployment SiteDeployStaticCustomResource6BD5764C Conditional …`, whose details name only source properties (`SourceObjectKeys`, `SourceMarkers` and similar), never `DestinationBucketName`. These match the 2026-12-03 media release.

Any other row means STOP and classify it per the protocol:

- Other `Custom::CDKBucketDeployment` rows, a destination change on the two above, or `AWS::Lambda::*` / `AWS::CloudFront::*` rows mean `main` carries other unreleased changes.
- An `AWS::CDK::Metadata` row means `aws-cdk-lib` changed since the last release.
- Any `Replacement` other than `False`, any `Remove`/`Add`/`Import`, or a missing row are all stops.

The agent then asks the operator for GO.

### B4: Freeze and verify assets (GATE)

**Operator commands** (admin). These use the live toolkit template, so a `toolkit.mjs` change on `main` that isn't deployed yet (#11–#13) can't ride along:

```sh
f="$release_dir/toolkit-live.json"   # $TMPDIR is usually unset in Git Bash
aws cloudformation get-template --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query TemplateBody --output json > "$f"
# get-template pretty-prints (> 51,200 bytes, too big to deploy inline); minify first
node.exe -e "const fs=require('fs');const p=process.argv[1];fs.writeFileSync(p,JSON.stringify(JSON.parse(fs.readFileSync(p,'utf8'))))" "$f"
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$f" \
  --capabilities CAPABILITY_NAMED_IAM --parameter-overrides FreezeAssets=true --profile admin --region us-east-1
AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"; echo "exit=$?"
```

**Paste:** all output.
**Agent check:** the deploy prints `Successfully created/updated stack - PortfolioToolkit`, and verify prints `Verified … frozen objects … change-set asset references for <arn>` with `exit=0`. Anything else means don't execute: unfreeze (B7 command) and prepare a fresh release. The agent asks for GO.

### B5: Execute (execute profile)

**Operator commands:**

```sh
export AWS_PROFILE=portfolio-execute AWS_REGION=us-east-1
aws cloudformation describe-change-set --change-set-name "$change_set_arn" --output table \
  --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]'
aws cloudformation execute-change-set --change-set-name "$change_set_arn"
aws cloudformation wait stack-update-complete --stack-name PortfolioStack; echo "exit=$?"
unset AWS_PROFILE AWS_REGION
```

**Paste:** all output.
**Agent check:** the table matches B3, and `exit=0`.
**Known failure modes:** if `wait` fails, paste the README step 3 failed-events query output (`describe-stack-events … --profile admin`).

- `cdk-portfolio-cfn-exec-role … is not authorized to perform: iam:<Action>` means the IAM handler needs an action the scoped policy doesn't allow. Check whether the stack reached `UPDATE_ROLLBACK_COMPLETE`. Don't widen the policy: revert the flag (protocol step 6) and release again.
- `UPDATE_ROLLBACK_FAILED`: protocol step 7.

### B6: Verify (admin, read-only, then the smoke checks)

**Operator commands:**

```sh
for id in ContactFunctionServiceRole191540C4 CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756CServiceRole89A01265; do
  role=$(aws cloudformation describe-stack-resource --stack-name PortfolioStack --logical-resource-id "$id" --profile admin --region us-east-1 \
    --query StackResourceDetail.PhysicalResourceId --output text)
  aws iam get-role --role-name "$role" --profile admin --query 'Role.PermissionsBoundary.PermissionsBoundaryArn' --output text
done
```

```sh
aws sns get-topic-attributes --topic-arn "$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 --query "Stacks[0].Outputs[?OutputKey=='AlarmTopicArn'].OutputValue" --output text)" --profile admin --region us-east-1 --query Attributes.Policy --output text
```

Then run the README › Releasing step 4 checks (`curl` the site, the IAM-only function URL returns `403`) and send one message through the live contact form.

**Paste:** all output and whether exactly one owner email arrived.
**Agent check:** both roles print `arn:aws:iam::<account>:policy/portfolio-portfolio-workload-boundary`, the topic policy contains `"aws:SourceArn":"arn:aws:cloudwatch:us-east-1:<account>:alarm:PortfolioStack-*"`, the site returns `200 …/about`, the function URL `403`, and exactly one email arrived.

### B7: Reopen publication (admin)

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$release_dir/toolkit-live.json" \
  --capabilities CAPABILITY_NAMED_IAM --parameter-overrides FreezeAssets=false --profile admin --region us-east-1
```

**Paste:** the output. **Agent check:** `Successfully created/updated stack - PortfolioToolkit`. Then record the run ID, commit, assembly SHA-256 and change-set ARN in the PR or ROADMAP #17 entry, and mark #17 ✅.

**Rollback after a successful execute:** if B6 fails, follow protocol step 6 (revert the flag via a PR) and repeat B1–B7. As the release showed, CloudFormation reports no rows for the partition-literal properties in either direction.

### Part B evidence (2026-12-03, recorded by the orchestrator)

- **B0:** `PortfolioStack` `UPDATE_COMPLETE` (last updated by the media release), `FreezeAssets=false`. Update-handler actions: `AWS::IAM::Role` lists `UpdateRole`, `UpdateRoleDescription` and `DeleteRolePermissionsBoundary`, which the execution policy doesn't grant; none applies to an identical boundary with unchanged description and session duration. `AWS::IAM::Policy` needs only `PutRolePolicy`/`DeleteRolePolicy` (granted); `AWS::SNS::TopicPolicy` needs `sns:SetTopicAttributes` (granted by `AlarmTopic`). The Git Bash `node` alias (winpty) can't read a pipe; the working form saves each schema to a file and calls `node.exe`.
- **B1:** run `47205574546`, commit `<pre-purge commit>`, assembly SHA-256 `9c4e32e04f3f39a24848474146484bd3badca1151fc0303226dc747372d361b9`; `PortfolioSynthFixture` count `0`. First release built by `pnpm check` then strict `pnpm synth`.
- **B2:** `exit=0`; change set `arn:aws:cloudformation:us-east-1:<account>:changeSet/portfolio-<pre-purge commit>-47205574546-a8090149/2e60fb60-1c6a-4b1d-8529-0becfd86f385`. Only the two site assets and the template were published.
- **B3 (deviation, accepted):** the change set had **two** rows, `Modify Custom::CDKBucketDeployment` `SiteDeployShell…` and `SiteDeployStatic…` (Conditional, `SourceObjectKeys` only), and **none** of the four partition-literal rows. The release template did contain the literal ARNs at all four paths. CloudFormation resolves static pseudo-parameters (`AWS::Partition`) before comparing (`"Evaluation":"Static"`), so a value-identical rewrite is not a change: executing stores the new template and makes no IAM or SNS call. The owner accepted the two-row change set as a strict subset of the approved six.
- **B4:** the first freeze attempt failed with `Templates with a size greater than 51,200 bytes must be deployed via an S3 Bucket` (`get-template` pretty-prints); `release:verify` correctly refused ("asset freeze is not in effect"). Minified to 22,148 bytes, the toolkit update succeeded and verify printed "Verified 6 frozen objects … and 6 change-set asset references". B4 and B7 now minify.
- **B5:** executed the reviewed ARN; the table matched B3; `stack-update-complete`.
- **B6:** both roles' boundary `arn:aws:iam::<account>:policy/portfolio-portfolio-workload-boundary`; topic policy `aws:SourceArn` `arn:aws:cloudwatch:us-east-1:<account>:alarm:PortfolioStack-*`; the stored stack template has the literal boundary ARN twice (flag adopted); `/` → `200 https://iwamototech.ca/about`; `<meta name="author" content="Christopher Iwamoto"/>` live (PR #8); function URL `403`; one contact message → one owner email.
- **B7:** `FreezeAssets=false`. ROADMAP #17 ✅.

---

## Repo facts that refine the roadmap

- `cdk flags` lists 82 unconfigured flags, as the ROADMAP says, but `aws-cdk-lib` 2.278.0 recommends 86 that `cdk.json` doesn't set. The CLI hides four whose recommended value (`false`) is already the default. This plan decides all 86.
- The existing infra tests construct `new App()` without the `cdk.json` context, so no current test has ever exercised the configured flags. Task 3's harness is the first one that does.
- `cdk.json` still sets `@aws-cdk/aws-cloudfront:defaultSecurityPolicyTLSv1.2_2021`, a v1-era flag that is no longer in the recommended set (v2 already behaves as `true`). It's harmless and left alone.
- Taking every recommended value blindly would break a release: `useCdkManagedLogGroup` adds a log group that already exists and that the execution policy doesn't allow.
- Only the production release path needs `HOSTED_ZONE_ID`. The validation target synthesizes with `domain: null`, and `deploy.yml` already refuses a production build without it.
