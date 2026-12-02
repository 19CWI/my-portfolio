# Toolkit Hardening and Migration Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Part B is interactive: the operator runs the AWS commands and pastes the output back; the agent parses it, applies the gates and never runs AWS commands itself.

**Goal:** Narrow `PortfolioToolkit`'s wildcard CloudFront and ACM resource IDs to the live physical IDs (ROADMAP #11), bring the custom bootstrap template up to the pinned CDK CLI's standard version without giving up the prepare/execute split or the scoped execution policy (#12), and delete the origin migration code and its `LegacyHttpApiId` toolkit parameter (#13).

**Architecture:** Two toolkit redeploys, then one probe release. **R1** (#11) is a parameter-only update that reuses the exact live toolkit template and passes the five real IDs, so its change set can only touch the two policies that reference them. **R2** (#12 + #13 + a guard that rejects `*` IDs) deploys the merged template. It keeps every parameter at its previous value, so it can't widen the IDs again, and the new guard rule fails validation if any ID is still `*`. #13's stack-side change synthesizes the deployed stack byte for byte, so the probe release after R2 should produce an empty change set. That proves the stack is unchanged and exercises the new trust policies, the bucket conditions and the bootstrap version check end to end.

**Tech Stack:** Hand-written CloudFormation (`infra/bootstrap/toolkit.mjs`, `portfolio-execution-policy.json`), `node:test`, AWS CDK v2 (`aws-cdk-lib` ^2.270, CLI pinned at `2.1149.0`), Vitest, GitHub Actions, AWS CLI v2.

**Spec:** [ROADMAP.md › P3 #11, #12, #13](../../../ROADMAP.md). Context: [infra/bootstrap/README.md](../../../infra/bootstrap/README.md), [README › AWS releases](../../../README.md#aws-releases), [H-01](../../security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md). The rollout follows the house template, [SES configuration-set plan Part B](2026-12-01-ses-configuration-set.md).

## Open questions (operator decides before Part B)

1. **Two toolkit redeploys or one?** Recommended: two. R1 (#11) can run right after Task 0 and doesn't wait for code review. Its change set can touch only `CloudFormationExecutionRole` and `WorkloadBoundary`, and it's checked with the IAM policy simulator before any release depends on it. R2 then changes trust policies and the bucket. If both ship in one deploy and the next release fails with `not authorized`, nobody can tell which change caused it. Folding them together saves one admin change set. If you choose that, B2 passes the five IDs as `--parameter-overrides` and B1 is skipped.
2. **Add the wildcard guard (Task 4)?** Recommended: yes. It adds `AllowWildcardIds` (default `false`) and a CloudFormation rule that rejects `*` for the five IDs unless that parameter is `true`. Without it, nothing stops a later toolkit deploy (the #9 OIDC roles, a validation rehearsal copied into production) from passing `*` again.
3. **The validation toolkit** (`PortfolioSecurityValidationToolkit`, `Qualifier=portval`, in `PORTFOLIO_VALIDATION_AWS_ACCOUNT`): does it still exist? If it does, R2's template also needs to go there with `AllowWildcardIds=true` before the next rehearsal. Otherwise its parameters no longer match the template. This plan assumes it is idle and leaves it out of Part B. Say if it should be redeployed or deleted.
4. **`aws-cdk:bootstrap-role` role tags** (standard template v6): recommended **not** adopted. Account policies often grant `sts:AssumeRole` on roles carrying that tag (CI pipelines), and our trust policies don't need the tag. Say if you want them anyway.
5. **Probe release after R2** (B5): recommended. Build from `main` and prepare with no stack changes pending. The expected result is an empty change set. If #10 (alarms) or other stack changes are already on `main`, B5 becomes a normal release, with freeze, verification and execution. Alternative: skip B5 and let the next real release be the proof.
6. **Landing order with #10 (alarms).** Either order works (see [Interactions](#interactions)). Recommended: merge whichever is ready first, rebase the other, and never run two toolkit redeploys from different branches. Each redeploy renders the template from up-to-date `main`.

## Global Constraints

- Account region `us-east-1`; AWS CLI profile `admin` for every toolkit and read-only command; `portfolio-prepare` / `portfolio-execute` only where README › Releasing uses them. Stacks: `PortfolioToolkit` (qualifier `portfolio`), `PortfolioStack`.
- After B1, never pass `*` for `DistributionId`, `OriginRequestPolicyId`, `SiteOacId`, `ContactOacId`, `CertificateId` in production. Pass only the bare ID: no ARN, no `distribution/` prefix.
- Every toolkit update goes through `aws cloudformation deploy … --no-execute-changeset`, an agent review of the change set, then `aws cloudformation execute-change-set` by the operator.
- No toolkit redeploy while `FreezeAssets=true` or while a prepared `PortfolioStack` change set is waiting to execute.
- Bootstrap version `34`, the value of `CdkBootstrapVersion` in `cdk bootstrap --show-template` from the pinned CLI `aws-cdk@2.1149.0`. The SSM parameter `/cdk-bootstrap/portfolio/version` and the `BootstrapVersion` output carry the same string.
- The prepare/execute split stays: the prepare role never gets `ExecuteChangeSet`, `CreateStack`, `UpdateStack`, `DeleteStack`, `RollbackStack` or `ContinueUpdateRollback`. The execute role never gets `CreateChangeSet`, `iam:PassRole`, `sts:AssumeRole` or `s3:PutObject`. No new statement has `Resource: "*"`.
- `PortfolioStack` and `PortfolioSecurityValidationStack` synthesize to identical templates and asset manifests before and after #13. Logical IDs don't change.
- Full gate before every commit: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`. Baselines: tool tests 35, infra tests 28.

## Review Focus

1. **A later change set replaces or adds a CloudFront distribution, OAC, origin request policy or certificate.** Its new ID isn't in the narrowed policy, so execution fails with `not authorized` and rolls back. Expected: the change set review catches it first. README documents the re-widen procedure (`AllowWildcardIds=true`, `*`, release, then narrow again). Covered: Task 4 Step 5 (README) and the B5 gate.
2. **An operator's `.env` still says `PORTFOLIO_ORIGIN_STAGE=legacy`.** Expected: the variable is ignored and the stack keeps the signed origin and WAF. It must not fail, and it must not bring back an HTTP API. Covered: Task 1 test.
3. **Someone runs `cdk bootstrap --toolkit-stack-name PortfolioToolkit`** with the standard template. Version 34 is now "equal", so the CLI would overwrite the stack with `AdministratorAccess` unless the variants differ. Expected: refused. Covered: Task 5 `BootstrapVariant` test.
4. **An operator profile sets `external_id`.** After R2, the trust policies deny `AssumeRole` calls that carry an external ID. Expected: B3 smoke checks catch it before any release, and B3 gives the fix. Covered: B3.
5. **The CDK CLI pin moves** (Renovate, #15) and the standard template goes past 34. Expected: CI fails until someone repeats the #12 comparison. Covered: Task 5 version-pin test.

---

## Task 0: Facts (operator runs read-only commands; agent takes snapshots)

### Step 1 (agent, no credentials): baseline snapshots

- [ ] Confirm the baselines: `pnpm test:tools` reports `tests 35`, `pass 35`; `pnpm --filter @portfolio/infra test` reports `Tests 28 passed`.
- [ ] Snapshot the synth output for both stacks into the scratchpad. `$SNAP` is a fresh scratchpad directory; the commands run from the worktree root.

```sh
HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ CDK_DEFAULT_ACCOUNT=123456789012 PORTFOLIO_ORIGIN_STAGE=signed \
  pnpm --filter @portfolio/infra exec cdk synth --quiet --output "$SNAP/before-prod"
PORTFOLIO_VALIDATION=true CDK_DEFAULT_ACCOUNT=123456789012 PORTFOLIO_ORIGIN_STAGE=signed \
  pnpm --filter @portfolio/infra exec cdk synth --quiet --output "$SNAP/before-validation"
```

Expected: `PortfolioStack.template.json`/`.assets.json` and `PortfolioSecurityValidationStack.template.json`/`.assets.json` exist. The local synth uses these logical IDs, which Step 2 maps to physical IDs:

| Toolkit parameter       | Logical ID                                                      | Type                                   |
| ----------------------- | --------------------------------------------------------------- | -------------------------------------- |
| `DistributionId`        | `SiteDistribution390DED28`                                      | `AWS::CloudFront::Distribution`        |
| `OriginRequestPolicyId` | `SiteContactRequestPolicy44DDF3D4`                              | `AWS::CloudFront::OriginRequestPolicy` |
| `SiteOacId`             | `SiteDistributionOrigin1S3OriginAccessControl4F95283E`          | `AWS::CloudFront::OriginAccessControl` |
| `ContactOacId`          | `SiteDistributionOrigin2FunctionUrlOriginAccessControl8BF64721` | `AWS::CloudFront::OriginAccessControl` |
| `CertificateId`         | `Certificate4E7ABB08`                                           | `AWS::CertificateManager::Certificate` |

- [ ] Render the standard template from the pinned CLI. This needs no credentials and makes no AWS call; run it from a directory without `cdk.json`, with AWS config pointed at nothing:

```sh
cd "$SNAP" && AWS_CONFIG_FILE=/nonexistent AWS_SHARED_CREDENTIALS_FILE=/nonexistent AWS_EC2_METADATA_DISABLED=true \
  node "<worktree>/infra/node_modules/aws-cdk/bin/cdk" bootstrap --show-template --no-notices > cdk-bootstrap-2.1149.0.yaml
```

Expected: `CdkBootstrapVersion` … `Value: "34"` and `Outputs.BootstrapVersion.Value: "34"`. This was checked on 2026-12-02. Task 5's adoption table is based on this file.

- [ ] Render the current toolkit template for Task 5's diff: `node infra/bootstrap/toolkit.mjs "$SNAP/toolkit-before.json"`.

### Step 2 (operator, YOU run, read-only): physical IDs, toolkit state, standard template

Run in Git Bash on the workstation from the repo root on up-to-date `main`. Paste back **everything** between the `===` markers.

```sh
: "${TMPDIR:=/tmp}"
acct=$(aws sts get-caller-identity --profile admin --query Account --output text)
echo "=== 1 stack resources"
aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output table \
  --query "StackResources[?ResourceType=='AWS::CloudFront::Distribution' || ResourceType=='AWS::CloudFront::OriginRequestPolicy' || ResourceType=='AWS::CloudFront::OriginAccessControl' || ResourceType=='AWS::CertificateManager::Certificate'].[LogicalResourceId,ResourceType,PhysicalResourceId,ResourceStatus]"
echo "=== 2 distribution cross-check"
dist=$(aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output text \
  --query "StackResources[?ResourceType=='AWS::CloudFront::Distribution'].PhysicalResourceId | [0]")
aws cloudfront get-distribution-config --id "$dist" --profile admin --output json \
  --query '{Origins:DistributionConfig.Origins.Items[].[Id,OriginAccessControlId],Api:DistributionConfig.CacheBehaviors.Items[?PathPattern==`/api/*`].OriginRequestPolicyId,Cert:DistributionConfig.ViewerCertificate.ACMCertificateArn}'
echo "=== 3 toolkit parameters and status"
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 --output table \
  --query "Stacks[0].[StackStatus, Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail'].[ParameterKey,ParameterValue]]"
echo "=== 4 app stack status and pending change sets"
aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 --query 'Stacks[0].StackStatus' --output text
aws cloudformation list-change-sets --stack-name PortfolioStack --profile admin --region us-east-1 --output table \
  --query 'Summaries[].[ChangeSetName,Status,ExecutionStatus,CreationTime]'
echo "=== 5 bootstrap version"
aws ssm get-parameter --name /cdk-bootstrap/portfolio/version --profile admin --region us-east-1 --query Parameter.Value --output text
echo "=== 6 live toolkit template vs main"
aws cloudformation get-template --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query TemplateBody --output json > "$TMPDIR/toolkit-live-before.json"
node infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit-main.json"
node -e "const f=p=>JSON.stringify(JSON.parse(require('fs').readFileSync(p)));console.log(f(process.argv[1])===f(process.argv[2])?'live == main':'live != main')" "$TMPDIR/toolkit-live-before.json" "$TMPDIR/toolkit-main.json"
echo "=== 7 boundary policy versions (limit 5)"
aws iam list-policy-versions --policy-arn "arn:aws:iam::$acct:policy/portfolio-portfolio-workload-boundary" --profile admin \
  --query 'Versions[].[VersionId,IsDefaultVersion,CreateDate]' --output table
echo "=== 8 legacy HTTP APIs (expect none)"
aws apigatewayv2 get-apis --profile admin --region us-east-1 --query 'Items[].[ApiId,Name]' --output table
echo "=== 9 toolkit drift (detection does not change resources)"
drift=$(aws cloudformation detect-stack-drift --stack-name PortfolioToolkit --profile admin --region us-east-1 --query StackDriftDetectionId --output text)
until [ "$(aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id "$drift" --profile admin --region us-east-1 --query DetectionStatus --output text)" != DETECTION_IN_PROGRESS ]; do sleep 5; done
aws cloudformation describe-stack-resource-drifts --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --stack-resource-drift-status-filters MODIFIED DELETED --query 'StackResourceDrifts[].[LogicalResourceId,StackResourceDriftStatus]' --output table
echo "=== 10 standard template from your verified standalone CLI"
(cd ~/portfolio-cdk-cli && node package/bin/cdk --version && node package/bin/cdk bootstrap --show-template --no-notices | grep -A5 'CdkBootstrapVersion:')
```

Keep `$TMPDIR/toolkit-live-before.json`. It's the R1 template and the rollback template.

**Agent checks on the paste (stop on any mismatch):**

- Section 1 has exactly one distribution, one origin request policy, two OACs and one certificate, all `*_COMPLETE`, with the logical IDs from Step 1. Record:
  `DistributionId`, `OriginRequestPolicyId` = the policy's physical ID, `SiteOacId` (logical ID contains `S3OriginAccessControl`), `ContactOacId` (`FunctionUrlOriginAccessControl`), and `CertificateId` = the part after `certificate/` in the certificate ARN.
- Section 2 agrees: the S3 origin uses `SiteOacId`, the function-URL origin uses `ContactOacId`, `/api/*` uses `OriginRequestPolicyId`, and `Cert` ends in `/<CertificateId>`.
- Section 3: `UPDATE_COMPLETE` or `CREATE_COMPLETE`, `FreezeAssets=false`, `LegacyHttpApiId=unused`, and the five IDs are `*`. If they're already narrowed, B1 is a no-op: skip it and record why.
- Section 4: the app stack is `*_COMPLETE`, and no change set is `AVAILABLE` (an older `FAILED` empty one is fine).
- Section 5: `6`. Section 6: `live == main`. If it says `live != main`, someone deployed the toolkit from another branch (for example #10 Task 3). B1 still uses the live template, but tell the operator before B2.
- Section 7: if 5 versions already exist, B1 fails with `LimitExceeded`; delete the oldest non-default version first (B1 known failures).
- Section 8: empty. Section 9: empty table (no `MODIFIED`/`DELETED`). Section 10: `2.1149.0` and `Value: "34"`, matching Step 1.

### Step 3 (operator, read-only, same shell as Step 2): simulator baseline

This proves the simulator check in B1 can tell the two cases apart. With today's `*` IDs, both the real and the fake ARN must come back `allowed`.

```sh
role="cdk-portfolio-cfn-exec-role-$acct-us-east-1"
aws iam get-role-policy --role-name "$role" --policy-name ApplicationResources --profile admin \
  --query PolicyDocument --output json > "$TMPDIR/exec-policy.json"
bver=$(aws iam get-policy --policy-arn "arn:aws:iam::$acct:policy/portfolio-portfolio-workload-boundary" --profile admin --query Policy.DefaultVersionId --output text)
aws iam get-policy-version --policy-arn "arn:aws:iam::$acct:policy/portfolio-portfolio-workload-boundary" --version-id "$bver" \
  --profile admin --query PolicyVersion.Document --output json > "$TMPDIR/boundary.json"
sim() { aws iam simulate-custom-policy --profile admin --policy-input-list "$(cat "$1")" --action-names "$2" \
  --resource-arns "${@:3}" --query 'EvaluationResults[].[EvalActionName,EvalResourceName,EvalDecision]' --output text; }
cf="arn:aws:cloudfront::$acct"
sim "$TMPDIR/exec-policy.json" cloudfront:UpdateDistribution "$cf:distribution/<DistributionId>" "$cf:distribution/EFAKEFAKEFAKE0"
sim "$TMPDIR/exec-policy.json" cloudfront:GetOriginRequestPolicy "$cf:origin-request-policy/<OriginRequestPolicyId>" "$cf:origin-request-policy/00000000-0000-0000-0000-000000000000"
sim "$TMPDIR/exec-policy.json" cloudfront:GetOriginAccessControl "$cf:origin-access-control/<SiteOacId>" "$cf:origin-access-control/<ContactOacId>" "$cf:origin-access-control/EFAKEFAKEFAKE0"
sim "$TMPDIR/exec-policy.json" acm:DescribeCertificate "arn:aws:acm:us-east-1:$acct:certificate/<CertificateId>" "arn:aws:acm:us-east-1:$acct:certificate/00000000-0000-0000-0000-000000000000"
sim "$TMPDIR/boundary.json" cloudfront:CreateInvalidation "$cf:distribution/<DistributionId>" "$cf:distribution/EFAKEFAKEFAKE0"
```

Expected: every line `allowed`. Paste it back.

---

## Part A — Code changes (this worktree, branch `worktree-toolkit-hardening`)

### Task 1: Remove the origin migration stages from the CDK app (#13)

**Files:**

- Delete: `infra/lib/constructs/services-api.ts`
- Modify: `infra/lib/config.ts` (drop `originStage` from `PortfolioConfig` and `loadConfig`, with its `PORTFOLIO_ORIGIN_STAGE` validation)
- Modify: `infra/lib/portfolio-stack.ts` (drop `ServicesApi`, `HttpOrigin`, `OriginProtocolPolicy`, `HttpMethod`, `legacyApi`, `signedOrigin` and the `ApiEndpoint` output. The contact origin is always `FunctionUrlOrigin.withOriginAccessControl(contact.fn.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM }))`. Keep the `us-east-1` WAF check unconditional.)
- Modify: `infra/lib/constructs/static-site.ts` (drop `signedOrigin` from `StaticSiteProps`; `ContactGuard`, `ContactRequestPolicy` and `contactWebAcl(this)` are unconditional, with the same construct IDs and the same scopes; remove the `ALL_VIEWER_EXCEPT_HOST_HEADER` fallback)
- Test: `infra/test/portfolio-stack.test.ts`

**Interfaces:**

- Produces: `interface PortfolioConfig { account?: string; region: string; messageExpiration: boolean; domain?: DomainConfig | null; contactReservedConcurrency?: number }`. `StaticSiteProps` without `signedOrigin`.

- [ ] **Step 1: Write the failing test.** In `describe('loadConfig')`, add `it('ignores a stale PORTFOLIO_ORIGIN_STAGE and always builds the signed origin')`. Set `process.env.PORTFOLIO_ORIGIN_STAGE = 'legacy'` (restore in `finally`, like the existing tests) and call `const loaded = loadConfig(new App())`. Assert `expect(loaded).not.toHaveProperty('originStage')`. Synthesize `new PortfolioStack(new App(), 'Stale', { env: { account: config.account, region: config.region }, config: { ...loaded, account: config.account }, ...fakeBuilds() })` and assert `resourceCountIs('AWS::WAFv2::WebACL', 1)`, `('AWS::Lambda::Url', 1)`, `('AWS::ApiGatewayV2::Api', 0)` and `('AWS::CloudFront::Function', 2)`. Delete the `it.each(['legacy', 'cutover'])('preserves the original API during %s')` test, and remove `originStage: 'signed'` from the `config` fixture.

- [ ] **Step 2: Run it and see it fail.** Run `pnpm --filter @portfolio/infra test`. Expected: the new test fails (`originStage` is present and the stack has no web ACL). Typecheck may also flag the fixture.

- [ ] **Step 3: Implement** the file changes above. Remove the `aws-apigatewayv2` and `aws-apigatewayv2-integrations` imports everywhere (`grep -rn apigatewayv2 infra/lib` must be empty).

- [ ] **Step 4: Run the infra tests.** Run `pnpm --filter @portfolio/infra test && pnpm --filter @portfolio/infra typecheck`. Expected: `Tests 27 passed` (28 − 2 + 1).

- [ ] **Step 5: Prove the deployed templates don't change (agent, no credentials).** Repeat the Task 0 Step 1 synth into `$SNAP/after-prod` and `$SNAP/after-validation`, without `PORTFOLIO_ORIGIN_STAGE`. Then:

```sh
for s in prod:PortfolioStack validation:PortfolioSecurityValidationStack; do
  for f in template assets; do
    node -e "require('node:assert').deepStrictEqual(require(process.argv[2]),require(process.argv[1]));console.log('identical',process.argv[2])" \
      "$SNAP/before-${s%%:*}/${s#*:}.$f.json" "$SNAP/after-${s%%:*}/${s#*:}.$f.json"
  done
done
```

Expected: four `identical` lines, which also covers `CDKMetadata` and every logical ID. Any difference blocks the commit. Diagnose it with superpowers:systematic-debugging: the usual cause is a construct created in a different scope or with a different ID.

- [ ] **Step 6: Gate and commit.**

```bash
HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check
git add -A infra/lib infra/test
git commit -m "refactor(infra): remove the legacy and cutover contact origin stages (#13)"
```

### Task 2: Remove the origin stage from the release workflow, env and docs (#13)

**Files:**

- Modify: `.github/workflows/deploy.yml` (delete the `origin-stage` input, `PORTFOLIO_ORIGIN_STAGE` env line and the `legacy|cutover|signed` check in "Validate release settings")
- Modify: `turbo.json` (drop `PORTFOLIO_ORIGIN_STAGE` from `@portfolio/infra#synth.env`)
- Modify: `.env.example` (drop the two `PORTFOLIO_ORIGIN_STAGE` lines)
- Modify: `README.md` (Releasing step 1 command loses `-f origin-stage=signed`; rewrite `### Contact origin` to describe the signed origin only and drop the stages, the input and the roadmap pointer)
- Test: `scripts/deploy-workflow.test.mjs`

- [ ] **Step 1: Replace the failing test.** Replace `test('the origin stage must be chosen for every release build')` with `test('release builds have no contact origin stage')`. It asserts `doesNotMatch(/origin-stage|PORTFOLIO_ORIGIN_STAGE/)` on `workflow('deploy')`, and the same regex on `readFileSync` of `turbo.json` and `.env.example` (URLs relative to `import.meta.url`, like `workflow()`).
- [ ] **Step 2:** `pnpm test:tools`. Expected: the new test fails.
- [ ] **Step 3: Implement** the edits. Then `grep -rn -i "origin-stage\|ORIGIN_STAGE\|originStage\|cutover\|ServicesApi" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=docs .` must print only `ROADMAP.md` lines; Task 6 updates those. `backend/swc.config.mjs`'s `legacyDecorator` is an SWC decorator option, not migration code. Leave it alone.
- [ ] **Step 4:** `pnpm test:tools`. Expected: `tests 35`, all pass.
- [ ] **Step 5: Gate and commit.**

```bash
HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check
git add .github/workflows/deploy.yml turbo.json .env.example README.md scripts/deploy-workflow.test.mjs
git commit -m "chore(release): drop the origin-stage input and PORTFOLIO_ORIGIN_STAGE (#13)"
```

### Task 3: Remove `LegacyHttpApiId` from the toolkit (#13)

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs` (delete the `LegacyHttpApiId` parameter)
- Modify: `infra/bootstrap/portfolio-execution-policy.json` (delete the `LegacyApiRetirement` statement)
- Modify: `infra/bootstrap/README.md` (parameter table row becomes `HostedZoneId`, `DomainName` only)
- Test: `infra/bootstrap/policy.test.mjs`

- [ ] **Step 1: Write failing tests.**
  - `test('the toolkit has no legacy HTTP API parameter or permissions')`: `LegacyHttpApiId` is not in `toolkit.Parameters`, `JSON.stringify(toolkit)` doesn't contain `LegacyHttpApiId`, and no statement anywhere in `toolkit.Resources` (role policies, boundary, bucket policy) has an action starting with `apigateway:`.
  - `test('every template reference names a declared parameter, resource or pseudo parameter')`: walk `toolkit` and collect every `Ref` value and every `${Name}` / `${Name.Attr}` in `Fn::Sub` strings. Each one must be in `toolkit.Parameters`, in `toolkit.Resources`, or start with `AWS::`. This guards R2 against a dangling `${LegacyHttpApiId}`, which CloudFormation would reject only at deploy time.
- [ ] **Step 2:** `pnpm test:tools`. Expected: the first test fails and the second passes. It must also still pass after Step 3.
- [ ] **Step 3: Implement** the deletions and the README row.
- [ ] **Step 4:** `pnpm test:tools`. Expected: 37 pass.
- [ ] **Step 5: Commit.** Run `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`, then `git add infra/bootstrap && git commit -m "feat(toolkit): remove the legacy HTTP API parameter and permissions (#13)"`.

### Task 4: Reject wildcard resource IDs unless explicitly allowed (#11)

The narrowing itself is parameter values: no code, applied in B1. This task stops later toolkit deploys from widening them again (open question 2).

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs`
- Modify: `infra/bootstrap/README.md` (parameter table and a new "Replacing a CloudFront or ACM resource" paragraph)
- Modify: `README.md` (`### Toolkit changes and troubleshooting` table: new row)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Produces: parameter `AllowWildcardIds` (`Type: String`, `AllowedValues: ['true', 'false']`, `Default: 'false'`) and rule `Rules.NarrowResourceIds`.

- [ ] **Step 1: Write failing tests.**
  - `test('production resource IDs cannot be wildcards unless explicitly allowed')`: `toolkit.Parameters.AllowWildcardIds` deep-equals the shape above. `toolkit.Rules.NarrowResourceIds.RuleCondition` deep-equals `{ 'Fn::Equals': [{ Ref: 'AllowWildcardIds' }, 'false'] }`. Its `Assertions[].Assert` values deep-equal, in order, `{ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: id }, '*'] }] }` for `DistributionId`, `OriginRequestPolicyId`, `SiteOacId`, `ContactOacId`, `CertificateId`. None of the five parameters has a `Default`. The `SeparateOperators` rule is unchanged.
  - `test('CloudFront and ACM management is scoped to the ID parameters')`: the execution statements `Distribution`, `OriginRequestPolicy`, `OriginAccessControls` and `ManageCertificate` have `Fn::Sub` resources ending exactly `distribution/${DistributionId}`, `origin-request-policy/${OriginRequestPolicyId}`, `origin-access-control/${SiteOacId}` + `origin-access-control/${ContactOacId}`, and `certificate/${CertificateId}`. The boundary's `cloudfront:CreateInvalidation` statement ends with `distribution/${DistributionId}`. The only execution statements with `Resource: "*"` are `FindLogGroups`, `RequestCertificate` and `CreateCloudFrontResources`.
- [ ] **Step 2:** `pnpm test:tools`. Expected: the first test fails; the second passes, and it pins today's scoping.
- [ ] **Step 3: Implement.** Add the parameter next to the five IDs and the rule next to `SeparateOperators`. Each assertion gets an `AssertDescription` of the form `` `${id} must be the physical ID from PortfolioStack, not '*' (set AllowWildcardIds=true only to create the stack).` ``. Change the existing comment above the IDs to say that `*` requires `AllowWildcardIds=true`.
- [ ] **Step 4: Docs.**
  - `infra/bootstrap/README.md` parameter table: the ID row says "The physical IDs from the stack resources (production: narrowed on <B1 date>). Only to create a new stack: `*` with `AllowWildcardIds=true`, then narrow and set it back to `false`." Add an `AllowWildcardIds` row. Step 3 of "Create the toolkit" (validation) uses `AllowWildcardIds=true`.
  - New paragraph, **Replacing a CloudFront or ACM resource**: a change set showing `Add`, `Remove` or `Replacement: True` on `AWS::CloudFront::Distribution`, `OriginAccessControl`, `OriginRequestPolicy` or `AWS::CertificateManager::Certificate` will fail at execute under narrowed IDs. Before executing, the toolkit administrator sets `AllowWildcardIds=true` and the affected ID to `*`. After the release, they read the new physical ID and set it, with `AllowWildcardIds=false`.
  - Root `README.md` troubleshooting table: add the row `` `cdk-portfolio-cfn-exec-role ... not authorized ... cloudfront:...`/`acm:...` on a resource ID you don't recognize `` → "A CloudFront or ACM resource was replaced. See [Replacing a CloudFront or ACM resource](infra/bootstrap/README.md#replacing-a-cloudfront-or-acm-resource)."
- [ ] **Step 5:** `pnpm test:tools` (39 pass), then `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`.
- [ ] **Step 6: Commit.** `git add infra/bootstrap README.md && git commit -m "feat(toolkit): reject wildcard CloudFront and ACM IDs unless explicitly allowed (#11)"`

### Task 5: Upgrade the custom bootstrap template to version 34 (#12)

**Adoption table.** Comparison of the standard template from `aws-cdk@2.1149.0` (Task 0 Step 1) with `toolkit.mjs`. Only the "Adopt" rows change code. The whole table goes into `infra/bootstrap/README.md`.

| Standard template (version introduced)                                                                                                                                                  | Decision                       | Change in `toolkit.mjs`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BootstrapVariant` parameter; the CLI only overwrites a stack with the same variant                                                                                                     | Adopt                          | Parameter `BootstrapVariant`, `Default` and sole `AllowedValues` entry `Portfolio: prepare/execute split with scoped execution policy`                                                                                                                                                                                                                                                                                                                      |
| `DenyExternalId` (v29): `AssumeRole` allowed only when `Null: { sts:ExternalId: 'true' }`                                                                                               | Adopt, always on               | That condition on the `sts:AssumeRole` trust statement of `PrepareRole`, `ExecuteRole`, `FilePublishingRole`. No parameter.                                                                                                                                                                                                                                                                                                                                 |
| `sts:TagSession` in trust policies (v22, v28)                                                                                                                                           | Adopt for the role CDK assumes | `FilePublishingRole` trust: a second statement `Action: sts:TagSession`, principal `PrepareRole` ARN. Operator roles are assumed through CLI profiles without tags: not adopted.                                                                                                                                                                                                                                                                            |
| File publishing condition `aws:ResourceAccount` (v21)                                                                                                                                   | Adopt                          | `Condition: { StringEquals: { 'aws:ResourceAccount': { Ref: 'AWS::AccountId' } } }` on every asset-bucket statement (`assetRead`, `assetWrite`) and on `ReadFileAssets` in the execution policy                                                                                                                                                                                                                                                             |
| Staging bucket lifecycle (v24, v25): noncurrent versions 30 days, incomplete multipart uploads 1 day                                                                                    | Adopt                          | `LifecycleConfiguration.Rules` `CleanupOldVersions` and `AbortIncompleteMultipartUploads`, exactly as in the standard template. Release keys are content-addressed current objects, so freezing, verification and rollback are unaffected.                                                                                                                                                                                                                  |
| `ReadVersion`: `ssm:GetParameter` and `ssm:GetParameters` (v20)                                                                                                                         | Adopt                          | Prepare role statement on the version parameter gets both actions                                                                                                                                                                                                                                                                                                                                                                                           |
| Early-validation details `cloudformation:DescribeEvents` (v30), hook details `cloudformation:GetHookResult` (v31)                                                                       | Conditional                    | Add to `readStack` only if the [Service Authorization Reference for CloudFormation](https://docs.aws.amazon.com/service-authorization/latest/reference/list_awscloudformation.html) lists the `stack` resource type for the action. Otherwise don't adopt: they'd need `Resource: "*"`. CLI 2.1149.0 only uses them for diagnostics and catches the error (`fetchDetailsStructured` warns "Make sure you have permissions to call the DescribeEvents API"). |
| `CdkBootstrapVersion` `"34"` and `BootstrapVersion` output                                                                                                                              | Adopt                          | One exported `BOOTSTRAP_VERSION = '34'` used by the SSM parameter and the output                                                                                                                                                                                                                                                                                                                                                                            |
| Deploy role `CreateStack`, `UpdateStack`, `ExecuteChangeSet`, `DeleteStack`, `RollbackStack`, `ContinueUpdateRollback`, `UpdateTerminationProtection`, stack refactor (v23, v28) on `*` | Not adopted                    | Breaks the prepare/execute split; rollback recovery stays with the separate recovery operator                                                                                                                                                                                                                                                                                                                                                               |
| Deploy role `AWSCloudFormationReadOnlyAccess`, `PassRole`, pipeline cross-account S3/KMS statements                                                                                     | Not adopted                    | `readStack` is the scoped equivalent; no pipelines (until #9)                                                                                                                                                                                                                                                                                                                                                                                               |
| `CloudFormationExecutionRole` defaulting to `AdministratorAccess`, `TrustedAccounts*`, `CloudFormationExecutionPolicies`, permissions-boundary parameters                               | Not adopted                    | The scoped policy and the mandatory workload boundary are the point of this toolkit (H-01)                                                                                                                                                                                                                                                                                                                                                                  |
| KMS asset key (v15–v18, v26), ECR repository and image publishing role (v10, v11, v13, v14, v17, v27), lookup role (v6–v8)                                                              | Not adopted                    | No container assets or lookups (`useLookupRoleForStackOperations: false`); SSE-S3 keeps cost at zero                                                                                                                                                                                                                                                                                                                                                        |
| File publishing `s3:DeleteObject*`, `s3:GetBucket*`, `s3:List*` wildcards                                                                                                               | Not adopted                    | The existing test requires no `DeleteObject`; exact actions stay                                                                                                                                                                                                                                                                                                                                                                                            |
| `aws-cdk:bootstrap-role` tags (v6, v8)                                                                                                                                                  | Not adopted                    | Open question 4                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Bucket `AccessControl: Private`, outputs `BucketDomainName`, `ImageRepositoryName`, `FileAssetKeyArn`                                                                                   | Not adopted                    | `BucketOwnerEnforced` already disables ACLs; the CLI reads none of these outputs from a non-default toolkit stack                                                                                                                                                                                                                                                                                                                                           |

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs`, `infra/bootstrap/portfolio-execution-policy.json` (`ReadFileAssets` condition)
- Modify: `infra/bootstrap/README.md` (replace the "publishes bootstrap version 6" paragraph with the adoption table and a pointer to the version-pin test; rewrite "Update the toolkit" as B2's `--no-execute-changeset` → review → `execute-change-set` flow, with `--profile admin --region us-east-1` on every command)
- Modify: `README.md` (troubleshooting row "Bootstrap stack outdated notice" now means the CLI pin moved past `BOOTSTRAP_VERSION`, so repeat the #12 comparison. Notices are cached for a while after B2.)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Produces: `export const BOOTSTRAP_VERSION = '34'` in `toolkit.mjs`.

- [ ] **Step 1: Write failing tests** (exact names):
  - `test('publishes the bootstrap version of the pinned CDK CLI standard template')`: `Resources.BootstrapVersion.Properties.Value === BOOTSTRAP_VERSION === Outputs.BootstrapVersion.Value`. Run `execFileSync(process.execPath, [fileURLToPath(new URL('../node_modules/aws-cdk/bin/cdk', import.meta.url)), 'bootstrap', '--show-template', '--no-notices'], { cwd: mkdtempSync(join(tmpdir(), 'bootstrap-')), env: { ...process.env, AWS_CONFIG_FILE: devNull, AWS_SHARED_CREDENTIALS_FILE: devNull, AWS_EC2_METADATA_DISABLED: 'true', AWS_PROFILE: '' }, encoding: 'utf8' })` (`devNull` from `node:os`). Then match `/CdkBootstrapVersion:[\s\S]*?Value: "(\d+)"/`; the captured version must equal `BOOTSTRAP_VERSION`. Also assert that `infra/package.json`'s `devDependencies['aws-cdk']` equals `CDK_CLI_VERSION` from `scripts/prepare-release.mjs`, so the test checks the release CLI.
  - `test('declares a custom bootstrap variant so cdk bootstrap will not overwrite it')`: `BootstrapVariant` is `{ Type: 'String', Default: V, AllowedValues: [V] }` with V from the table, and `V !== 'AWS CDK: Default Resources'`.
  - `test('every human or CDK assumed role rejects external IDs')`: for `PrepareRole`, `ExecuteRole` and `FilePublishingRole`, the trust statement whose `Action` is `sts:AssumeRole` has `Condition` deep-equal to `{ Null: { 'sts:ExternalId': 'true' } }`. `CloudFormationExecutionRole` (service principal) is unchanged.
  - `test('the file publishing role lets only the prepare role tag its session')`: exactly two trust statements, `sts:AssumeRole` and `sts:TagSession`, both with principal `{ AWS: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] } }`.
  - `test('asset bucket access is limited to buckets this account owns')`: every statement in `PrepareRole`, `FilePublishingRole`, `WorkloadBoundary` and the execution policy whose resources include the asset bucket or its objects has `Condition.StringEquals['aws:ResourceAccount']` deep-equal to `{ Ref: 'AWS::AccountId' }`. Match on the `cdk-${Qualifier}-assets-` substring in `Fn::Sub`.
  - `test('the staging bucket expires old versions and incomplete uploads like the standard template')`: `StagingBucket.Properties.LifecycleConfiguration.Rules` deep-equals the two standard rules (`Id`, `Status: 'Enabled'`, `NoncurrentVersionExpiration: { NoncurrentDays: 30 }` / `AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 }`).
  - Extend `test('separates prepare, execute and file publisher trust and permissions')`: the prepare role has `ssm:GetParameter` and `ssm:GetParameters` on the version parameter. For both prepare and execute, assert that none of `cloudformation:RollbackStack`, `ContinueUpdateRollback`, `DeleteStack`, `UpdateTerminationProtection`, `CreateStackRefactor`, `ExecuteStackRefactor` is granted, plus the execute-role list that already exists. Its `principal()` helper keeps reading `Statement[0]`, so the `AssumeRole` statement must stay first.
  - If the conditional row is adopted: `test('both operator roles can read early-validation and hook details for the app stack only')`, which pins the two actions to `stackArn`.
- [ ] **Step 2:** `pnpm test:tools`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the "Adopt" rows. Resolve the conditional row now. Record the Service Authorization Reference evidence (resource types column, date checked) in the commit message body.
- [ ] **Step 4: Render and inspect (agent, no credentials).** Run `node infra/bootstrap/toolkit.mjs "$SNAP/toolkit-r2.json"`. Then `diff "$SNAP/toolkit-before.json" "$SNAP/toolkit-r2.json"` against the Task 0 Step 1 snapshot. Every difference must belong to Tasks 3–5. This is the diff that G2 expects.
- [ ] **Step 5: Docs** as listed under Files.
- [ ] **Step 6:** `pnpm test:tools`, then `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`. Expected: all green.
- [ ] **Step 7: Commit.** `git add infra/bootstrap README.md && git commit -m "feat(toolkit): adopt bootstrap template v34 changes that keep the prepare/execute split (#12)"`

### Task 6: Roadmap, review, PR

- [ ] `ROADMAP.md`: #11, #12 and #13 → 🔜 with "merged; rollout per docs/superpowers/plans/2026-12-02-toolkit-hardening.md". Update the Phase 2 line for #11/#12. B6 marks them ✅.
- [ ] Whole-branch review with superpowers:requesting-code-review. Re-run Task 1 Step 5: the synth must still be identical.
- [ ] Push and open a PR to `main`. CI must pass. The owner reviews and merges; the agent never merges.

---

## Part B — Rollout (operator runs, results pasted back)

**Order:** B0 → B1 (R1, #11) → [Part A merged] → B2 (R2, #12 + #13 + guard) → B3 smoke → B4 rollback (only if needed) → B5 probe release → B6 close-out. B1 doesn't depend on Part A and can run as soon as Task 0 passes.

### Error-resolution protocol (all steps)

1. **Stop.** Run nothing else and don't retry. Paste the full command and its complete output, including any `describe-stack-events` output.
2. The agent **classifies** the failure:

   | Class                  | Signature                                                                                                              | First diagnostic (admin, read-only)                                                                                                                                                                                                                                           |
   | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Narrowed policy denial | `… is not authorized to perform: <action> on resource: <arn>`                                                          | Compare `<arn>`'s ID with the recorded IDs. Re-run the matching Task 0 Step 3 `sim` line against the live policy.                                                                                                                                                             |
   | Change-set failure     | `FAILED` change set, `UPDATE_ROLLBACK_*`, `Waiter StackUpdateComplete failed`                                          | `aws cloudformation describe-stack-events --stack-name <stack> --profile admin --region us-east-1 --output table --query "StackEvents[?contains(ResourceStatus,'FAILED') && !contains(ResourceStatusReason,'cancelled')].[LogicalResourceId,ResourceStatusReason] \| [0:10]"` |
   | Bootstrap version      | `requires bootstrap stack version`, `BootstrapVersionSsmConfirmationFailed`, `CheckBootstrapVersion` rule              | `aws ssm get-parameter --name /cdk-bootstrap/portfolio/version --profile admin --region us-east-1 --query Parameter.Value --output text`                                                                                                                                      |
   | Parameter validation   | `Parameter '<name>' must match pattern`, `Template validation error … Assertion`, `Parameters: [...] must have values` | Section 3 of Task 0 Step 2 (current parameters)                                                                                                                                                                                                                               |
   | Drift                  | Toolkit resource `MODIFIED` or `DELETED`, or an update fails on a resource someone changed by hand                     | Section 9 of Task 0 Step 2, plus `describe-stack-resource-drifts` with `--query 'StackResourceDrifts[].PropertyDifferences'`                                                                                                                                                  |

3. The agent **diagnoses with superpowers:systematic-debugging** (evidence, then hypothesis, then the smallest test) before proposing a fix. A permission fix goes into code with a test (README troubleshooting table) and ships as a new toolkit change set through the same gate. It is never an edit in the console.
4. **Rollback path.** CloudFormation rolls a failed toolkit update back by itself. Wait for `UPDATE_ROLLBACK_COMPLETE`. To undo a _successful_ toolkit update, redeploy the saved previous template with the previous parameters (B4). `UPDATE_ROLLBACK_FAILED` goes to the separate recovery operator ([operator setup](../../../infra/bootstrap/README.md#prepare-freeze-and-execute)).

### B0: Gate before any toolkit redeploy

- [ ] Re-run Task 0 Step 2 sections 3 and 4. Go only if `FreezeAssets=false`, `PortfolioStack` is `*_COMPLETE` and no change set is `AVAILABLE`. That means no release is half-done: a toolkit change between prepare and execute alters what the reviewed change set needs.

### B1: R1 — narrow the five IDs (#11), parameter-only

- [ ] **Create the change set** with the exact live template, so the template can't change. Use the values recorded in Task 0:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit-live-before.json" \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1 \
  --parameter-overrides DistributionId=<DistributionId> OriginRequestPolicyId=<OriginRequestPolicyId> \
    SiteOacId=<SiteOacId> ContactOacId=<ContactOacId> CertificateId=<CertificateId>
r1=$(aws cloudformation list-change-sets --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query "Summaries[?Status=='CREATE_COMPLETE'] | sort_by(@,&CreationTime)[-1].ChangeSetId" --output text)
aws cloudformation describe-change-set --change-set-name "$r1" --profile admin --region us-east-1 --output json \
  --query '{Status:Status,Params:Parameters[?ParameterKey!=`OwnerEmail` && ParameterKey!=`SenderEmail`],Changes:Changes[].ResourceChange.{A:Action,Id:LogicalResourceId,T:ResourceType,R:Replacement,Scope:Scope}}'
```

- [ ] **Gate G1 (agent):** `Status: CREATE_COMPLETE`. `Changes` is exactly `Modify` on `CloudFormationExecutionRole` (`AWS::IAM::Role`) and `WorkloadBoundary` (`AWS::IAM::ManagedPolicy`), both with `R: "False"`. `Params` shows the five recorded IDs, `FreezeAssets=false` and everything else unchanged from Task 0. Anything else means delete the change set (`aws cloudformation delete-change-set --change-set-name "$r1" --profile admin --region us-east-1`) and stop.
- [ ] **Execute:**

```sh
aws cloudformation execute-change-set --change-set-name "$r1" --profile admin --region us-east-1
aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit --profile admin --region us-east-1 && echo R1 done
```

- [ ] **Verify:** re-fetch `exec-policy.json` and `boundary.json`, then re-run the five `sim` lines (Task 0 Step 3). Expected: every real ID is `allowed`, and every `FAKE`/`0000…` resource is `implicitDeny`. A real ID that comes back `implicitDeny` means an ID was recorded wrong: take the B4 rollback for R1 and fix the value.

Known failures in B1:

- `Parameter 'CertificateId' must match pattern [A-Za-z0-9-]+|\*`: a full ARN was pasted. Use only the UUID after `certificate/`.
- `No changes to deploy`: the IDs were already narrowed. Record it and go on.
- `LimitExceeded … PolicyVersionsPerPolicy` on `WorkloadBoundary`: delete the oldest non-default version (`aws iam delete-policy-version --policy-arn arn:aws:iam::$acct:policy/portfolio-portfolio-workload-boundary --version-id <vN> --profile admin`), then create a new R1 change set.
- The next release fails on `cloudfront:CreateInvalidation` (BucketDeployment, boundary) or `cloudfront:UpdateDistribution` (execution role): the IDs don't match, or that release replaces the resource. Follow Review Focus 1 and the README procedure.

### B2: R2 — deploy the merged template (#12, #13, guard)

- [ ] **Precondition:** the PR is merged, B1 is verified, and B0 has been re-run. Then, on up-to-date `main`:

```sh
git switch main && git pull --ff-only
node infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit-r2.json"
aws cloudformation get-template --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query TemplateBody --output json > "$TMPDIR/toolkit-live-before-r2.json"
diff <(node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(process.argv[1])),null,2))" "$TMPDIR/toolkit-live-before-r2.json") "$TMPDIR/toolkit-r2.json"
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit-r2.json" \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1
r2=$(aws cloudformation list-change-sets --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query "Summaries[?Status=='CREATE_COMPLETE'] | sort_by(@,&CreationTime)[-1].ChangeSetId" --output text)
aws cloudformation describe-change-set --change-set-name "$r2" --profile admin --region us-east-1 --output json \
  --query '{Status:Status,Params:Parameters[?ParameterKey!=`OwnerEmail` && ParameterKey!=`SenderEmail`],Changes:Changes[].ResourceChange.{A:Action,Id:LogicalResourceId,T:ResourceType,R:Replacement}}'
```

Paste the `diff` and the change set. **No `--parameter-overrides`:** every existing parameter keeps its value, `LegacyHttpApiId` disappears, and `AllowWildcardIds`/`BootstrapVariant` take their defaults.

- [ ] **Gate G2 (agent):**
  - The `diff` matches Tasks 3–5 only. If #10 merged first, the `AlarmTopic`/`OperationalAlarms`/`ContactConfigurationSetEvents` Sids may also appear, but only if #10's B1 hasn't run yet.
  - `Params`: the five narrowed IDs, `AllowWildcardIds=false`, `FreezeAssets=false`, no `LegacyHttpApiId`.
  - `Changes`: only `Modify` with `R: "False"` on `CloudFormationExecutionRole`, `PrepareRole`, `ExecuteRole`, `FilePublishingRole`, `WorkloadBoundary`, `StagingBucket` and `BootstrapVersion` (`AWS::SSM::Parameter`). No `Add`, no `Remove`, no `True`/`Conditional`, and nothing on `StagingBucketPolicy`.
  - Otherwise delete the change set and stop.
- [ ] **Execute** as in B1, with `$r2`.

Known failures in B2:

- `Template validation error … NarrowResourceIds` / an `AssertDescription` naming an ID: that ID is still `*`, so B1 didn't take effect. Check Task 0 section 3, then repeat B1.
- `Template format error: Unresolved resource dependencies` or `Fn::Sub` naming an unknown variable: a reference survived a removal. The Task 3 reference test should have caught it: add the case to the test, fix, and go through the PR again.
- `MalformedPolicyDocument` on a role: a trust-condition shape error. CloudFormation rolls back by itself. Fix it in code with a test.

### B3: Smoke checks after R2 (operator, no stack changes)

```sh
aws ssm get-parameter --name /cdk-bootstrap/portfolio/version --profile admin --region us-east-1 --query Parameter.Value --output text   # 34
aws sts get-caller-identity --profile portfolio-prepare --query Arn --output text   # …assumed-role/portfolio-portfolio-prepare-us-east-1/…
aws sts get-caller-identity --profile portfolio-execute --query Arn --output text   # …assumed-role/portfolio-portfolio-execute-us-east-1/…
aws ssm get-parameter --name /cdk-bootstrap/portfolio/version --profile portfolio-prepare --query Parameter.Value --output text   # 34
fp="arn:aws:iam::$acct:role/cdk-portfolio-file-publishing-role-$acct-us-east-1"
aws sts assume-role --role-arn "$fp" --role-session-name smoke --profile portfolio-prepare --query AssumedRoleUser.Arn --output text   # succeeds
aws sts assume-role --role-arn "$fp" --role-session-name smoke --external-id probe --profile portfolio-prepare 2>&1 | grep -o AccessDenied   # AccessDenied
```

- [ ] **Gate G3 (agent):** all six results as commented. `AccessDenied` on a `portfolio-prepare`/`portfolio-execute` `get-caller-identity` means the profile in `~/.aws/config` sets `external_id`. Remove that line, because the operator roles never needed it. Don't loosen the trust policy.

### B4: Rollback (only on instruction from the agent)

- **R1 → wildcards:** the B1 command with `--template-file "$TMPDIR/toolkit-live-before.json"` and `--parameter-overrides DistributionId='*' OriginRequestPolicyId='*' SiteOacId='*' ContactOacId='*' CertificateId='*'`, then the G1-style review and execute.
- **R2 → previous template:** the B2 deploy command with `--template-file "$TMPDIR/toolkit-live-before-r2.json"` and no overrides. `LegacyHttpApiId` returns at its default `unused`, the version goes back to `6` (stacks require ≥ 6), and the IDs stay narrowed. Review it like G2 with the expected changes reversed, then execute.

### B5: Probe release (open question 5)

- [ ] Build and prepare exactly as in [README › Releasing](../../../README.md#releasing) steps 1–2. The build command no longer takes `-f origin-stage=…`. If an old shell history line still passes it, GitHub rejects the dispatch with an unexpected-input error; drop the flag.
- [ ] **If `main` has no stack changes since the last release:** expected `release:prepare` output: no `not authorized`, and no `Bootstrap stack outdated` notice. The CLI caches notices, so a notice that still appears right after B2 is only noted, not treated as a failure. Then `No executable change set was prepared for PortfolioStack.` with exit code 1. Confirm that the empty change set is why:

```sh
aws cloudformation list-change-sets --stack-name PortfolioStack --profile admin --region us-east-1 --output table \
  --query 'sort_by(Summaries,&CreationTime)[-1].[ChangeSetName,Status,StatusReason]'
```

Expected: `FAILED` with `The submitted information didn't contain changes…`. This proves #13 left the deployed stack unchanged. It also shows that the prepare role, file publishing (new trust and `aws:ResourceAccount`) and the bootstrap version check all work. The next prepare deletes the empty change set (the prepare role may delete change sets).

- [ ] **If `main` has stack changes** (for example #10): this is a normal release. Freeze, `release:verify`, then review with the execute role as in README step 3. **Gate G5 (agent, on the pasted `describe-change-set` JSON):** no `Remove`, no `Replacement: True`/`Conditional`. No `Add`/`Modify` on the four CloudFront/ACM types except an in-place `Modify` of the distribution. Every change is explained by a commit on `main`. Then execute, run the step 4 smoke checks, and reopen publication.

### B6: Close-out

- [ ] Record in this plan the B1/B2 change-set ARNs, the deployed commit and the B5 result. Mark ROADMAP #11–#13 ✅ (and #12's Phase 2 line). Drop the "Bootstrap stack outdated: expected" wording if any survived.

---

## Interactions

**#10 operational alarms** ([plan](../../../.claude/worktrees/operational-alarms/docs/superpowers/plans/2026-12-01-operational-alarms.md), not yet executed):

- **If #10 merges first:** Task 1 also makes `webAclMetricName` required in `OperationalAlarmsProps` (or passes `contactWebAclMetricName` directly) and makes `StaticSite.webAcl` non-optional. It deletes `it('omits the WAF alarm without a web ACL')` and removes `originStage` from the fixture, which then lives in `infra/test/support.ts`. Infra test counts shift by #10's additions. Task 3's README row and policy tests rebase onto #10's new Sids. #10's Task 3 is `ContactLogs`, `AlarmTopic` and the rest, with no wildcard ID parameters, so Task 4's `Resource: "*"` allow-list test must also allow any `*`-resource Sid that #10's Task 0 justified.
- **If this plan merges first:** amend #10 before it runs. Task 2 drops the `webAclMetricName?` optionality and the "omits the WAF alarm" test, and its `support.ts` fixture has no `originStage`. #10's B1 renders the toolkit from `main`, so it carries R2's changes: if R2 hasn't run yet, #10's B1 _is_ R2, and G2's expected-change list applies plus #10's Sids. Either way, never pass `--parameter-overrides` for the five IDs in #10's B1. `aws cloudformation deploy` keeps them, and the guard rejects `*`.

**#9 per-component CI/CD (future OIDC roles in the toolkit):** new roles must keep the split (a prepare-like CD role never executes, and approval is the `prod` environment). Their policies reference `${DistributionId}`, never `*`: frontend CD's `cloudfront:CreateInvalidation` gets the narrowed ARN for free. `AssumeRoleWithWebIdentity` is a different action, so the `sts:ExternalId` trust condition doesn't apply to it. If GitHub's token passes session tags, those trust policies need `sts:TagSession` too. Each #9 toolkit deploy keeps `BOOTSTRAP_VERSION` and `BootstrapVariant`, and goes through G2-style review.

**#15 dependency updates:** a Renovate bump of `aws-cdk` fails Task 5's version-pin test whenever the standard template version changes. That is deliberate: repeat the Task 5 adoption table for the new versions.

## Repo facts that differ from the roadmap or the task brief

- `backend/swc.config.mjs` matches a search for "legacy" only because of `legacyDecorator: true`, an SWC decorator option. It isn't migration code and stays.
- #13 also covers code the roadmap doesn't name: `StaticSiteProps.signedOrigin` and its conditional guard, request policy and web ACL (`static-site.ts`), the `HttpOrigin`/`ApiEndpoint` output path (`portfolio-stack.ts`), and the `PORTFOLIO_ORIGIN_STAGE` env pass-through (`turbo.json`, `.env.example`).
- #12: the pinned CLI's standard template is **version 34**, not 21. The `< 21` threshold belongs to the CLI notice, not to the version to publish.
- #11 needs no template change to narrow. The IDs are already parameters; only the guard (Task 4) is code.
- The toolkit update snippets in `infra/bootstrap/README.md` and the root README leave out `--profile admin` and execute without a review step. Task 5 fixes both.
- ROADMAP #1 ("Deploy the contact Lambda fix") is still 🔜, but the SES plan's Part B release (2026-12-01/02) ran on a `main` that already contained `<pre-purge commit> fix lambda`, and its B5 verified delivery. #1 is probably done. Confirm and update it separately.
