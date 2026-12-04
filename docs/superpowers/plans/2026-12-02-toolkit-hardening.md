# Toolkit Hardening and Migration Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Part B is interactive: the operator runs the AWS commands and pastes the output back; the agent parses it, applies the gates and never runs AWS commands itself.

**Goal:** Narrow `PortfolioToolkit`'s wildcard CloudFront and ACM resource IDs to the live physical IDs (ROADMAP #11), bring the custom bootstrap template up to the pinned CDK CLI's standard version without giving up the prepare/execute split or the scoped execution policy (#12), and delete the origin migration code and its `LegacyHttpApiId` toolkit parameter (#13).

**Architecture:** Two toolkit redeploys, then one probe release. **R1** (#11) is a parameter-only update using the live toolkit template and the five physical IDs. Expect changes only to the two policies that reference them. **R2** (#12 + #13 + the wildcard guard) deploys the merged template, retains the narrowed IDs and rejects any remaining wildcard ID. Compare strict synth output before and after #13 to prove that removing migration code preserves templates and asset manifests. Expect an empty probe change set if no other stack or asset changes have landed since the last deploy. The probe exercises the new trust policies, bucket conditions and bootstrap version check.

**Tech Stack:** Hand-written CloudFormation (`infra/bootstrap/toolkit.mjs`, `portfolio-execution-policy.json`), `node:test`, AWS CDK v2 (`aws-cdk-lib` ^2.270, CLI pinned at `2.1149.0`), Vitest, GitHub Actions, AWS CLI v2.

**Spec:** [ROADMAP.md › P3 #11, #12, #13](../../../ROADMAP.md). Context: [infra/bootstrap/README.md](../../../infra/bootstrap/README.md), [README › AWS releases](../../../README.md#aws-releases), [H-01](../../security-audits/PORTFOLIO_DIFFERENTIAL_REVIEW_2026-11-30.md). The rollout follows the house template, [SES configuration-set plan Part B](2026-12-01-ses-configuration-set.md).

## Open questions (operator decides before Part B)

1. **Toolkit update order.** R1 (#11) uses the current live template and can run after Task 0. Its change set can touch only `CloudFormationExecutionRole` and `WorkloadBoundary`. Verify all five physical IDs with the IAM simulator before installing the guarded template in R2.
2. **Add the wildcard guard (Task 4)?** Recommended: yes. It adds `AllowWildcardIds` (default `false`) and a CloudFormation rule that rejects `*` for the five IDs unless that parameter is `true`. Without it, nothing stops a later toolkit deploy (the #9 OIDC roles, a validation rehearsal copied into production) from passing `*` again.
3. **The validation toolkit** (`PortfolioSecurityValidationToolkit`, `Qualifier=portval`, in `PORTFOLIO_VALIDATION_AWS_ACCOUNT`): does it still exist? Verify the legacy HTTP API inventory before applying R2 there. Review the validation parameters separately, including any `AllowWildcardIds=true` needed for a rehearsal. Part B covers the production toolkit.
4. **`aws-cdk:bootstrap-role` role tags** (standard template v6): recommended **not** adopted. Account policies often grant `sts:AssumeRole` on roles carrying that tag (CI pipelines), and our trust policies don't need the tag. Say if you want them anyway.
5. **Probe release after R2** (B5): recommended. Build from `main` and compare with the latest deployed release. If the stack and assets are unchanged, expect an empty change set. If other changes have landed since the latest deployment, B5 becomes a normal release, with freeze, verification and execution. Alternative: skip B5 and let the next real release be the proof.

## Global Constraints

- Account region `us-east-1`; AWS CLI profile `admin` for every toolkit and read-only command; `portfolio-prepare` / `portfolio-execute` only where README › Releasing uses them. Stacks: `PortfolioToolkit` (qualifier `portfolio`), `PortfolioStack`.
- After B1, never pass `*` for `DistributionId`, `OriginRequestPolicyId`, `SiteOacId`, `ContactOacId`, `CertificateId` in production. Pass only the bare ID: no ARN, no `distribution/` prefix.
- Every toolkit update goes through `aws cloudformation deploy … --no-execute-changeset`, an agent review of the change set, then `aws cloudformation execute-change-set` by the operator.
- Start R1, R2 and rollback only when publication is open and no prepared `PortfolioStack` change set is waiting to execute. The normal app release still sets `FreezeAssets` around verification and execution.
- Bootstrap version `34`, the value of `CdkBootstrapVersion` in `cdk bootstrap --show-template` from the pinned CLI `aws-cdk@2.1149.0`. The SSM parameter `/cdk-bootstrap/portfolio/version` and the `BootstrapVersion` output carry the same string.
- The prepare/execute split stays: the prepare role never gets `ExecuteChangeSet`, `CreateStack`, `UpdateStack`, `DeleteStack`, `RollbackStack` or `ContinueUpdateRollback`. The execute role never gets `CreateChangeSet`, `iam:PassRole`, `sts:AssumeRole` or `s3:PutObject`. No new statement has `Resource: "*"`.
- `PortfolioStack` and `PortfolioSecurityValidationStack` synthesize to identical templates and asset manifests before and after #13. Logical IDs don't change.
- Full gate before every implementation commit: `pnpm check` with no AWS or hosted-zone settings. It synthesizes the check-only fixture into `infra/cdk.check.out`. The deploy workflow runs a separate strict `pnpm synth` and packages `infra/cdk.out`.
- Toolkit deployment files, including the live templates kept for rollback, are compact JSON at most 51,200 UTF-8 bytes. Pretty-print copies for review only. The feature-flag release hit the inline size limit and succeeded with a 22,148-byte live template. [Rollout evidence](2026-12-02-synth-fixture-and-feature-flags.md#part-b-evidence-2026-12-03-recorded-by-the-orchestrator).

## Review Focus

1. **A later change set replaces or adds a CloudFront distribution, OAC, origin request policy or certificate.** Its new ID isn't in the narrowed policy, so execution fails with `not authorized` and rolls back. Expected: the change set review catches it first. README documents the re-widen procedure (`AllowWildcardIds=true`, `*`, release, then narrow again). Covered: Task 4 Step 5 (README) and the B5 gate.
2. **An operator's `.env` still says `PORTFOLIO_ORIGIN_STAGE=legacy`.** Expected: the variable is ignored and the stack keeps the signed origin and WAF. It must not fail, and it must not bring back an HTTP API. Covered: Task 1 test.
3. **Someone runs `cdk bootstrap --toolkit-stack-name PortfolioToolkit`** with the standard template. Version 34 is now "equal", so the CLI would overwrite the stack with `AdministratorAccess` unless the variants differ. Expected: refused. Covered: Task 5 `BootstrapVariant` test.
4. **An operator profile sets `external_id`.** After R2, the trust policies deny `AssumeRole` calls that carry an external ID. Expected: B3 smoke checks catch it before any release, and B3 gives the fix. Covered: B3.
5. **The CDK CLI pin moves** (Renovate, #15) and the standard template goes past 34. Expected: CI fails until someone repeats the #12 comparison. Covered: Task 5 version-pin test.

---

## Task 0: Facts (operator runs read-only commands; agent takes snapshots)

### Step 1 (agent, no credentials): baseline snapshots

- [x] Confirm the baselines on `<pre-purge commit>`: settings-free `pnpm check` passed, with 67 tool tests and 69 infra tests.
- [x] Snapshot the strict synth output for both stacks. The worktree snapshots for `<pre-purge commit>` are under `.turbo/toolkit-hardening/<pre-purge commit>/`. For a new run, install the locked dependencies, run `pnpm build` and set `$SNAP` to a fresh absolute scratchpad path outside the formatter's scope. Run from the worktree root with AWS credentials disabled and omit the check-only context. These synthetic account and zone values are for comparing local outputs.

```sh
HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ CDK_DEFAULT_ACCOUNT=123456789012 PORTFOLIO_ORIGIN_STAGE=signed \
  pnpm --filter @portfolio/infra exec cdk synth --quiet --no-lookups --output "$SNAP/before-prod"
PORTFOLIO_VALIDATION=true CDK_DEFAULT_ACCOUNT=123456789012 PORTFOLIO_ORIGIN_STAGE=signed \
  pnpm --filter @portfolio/infra exec cdk synth --quiet --no-lookups --output "$SNAP/before-validation"
```

Expected: `PortfolioStack.template.json`/`.assets.json` and `PortfolioSecurityValidationStack.template.json`/`.assets.json` exist. The local synth uses these logical IDs, which Step 2 maps to physical IDs:

| Toolkit parameter       | Logical ID                                                      | Type                                   |
| ----------------------- | --------------------------------------------------------------- | -------------------------------------- |
| `DistributionId`        | `SiteDistribution390DED28`                                      | `AWS::CloudFront::Distribution`        |
| `OriginRequestPolicyId` | `SiteContactRequestPolicy44DDF3D4`                              | `AWS::CloudFront::OriginRequestPolicy` |
| `SiteOacId`             | `SiteDistributionOrigin1S3OriginAccessControl4F95283E`          | `AWS::CloudFront::OriginAccessControl` |
| `ContactOacId`          | `SiteDistributionOrigin2FunctionUrlOriginAccessControl8BF64721` | `AWS::CloudFront::OriginAccessControl` |
| `CertificateId`         | `Certificate4E7ABB08`                                           | `AWS::CertificateManager::Certificate` |

- [x] Render the standard template from the pinned CLI. Run from a directory without `cdk.json`, with AWS config pointed at nothing:

```sh
cd "$SNAP" && AWS_CONFIG_FILE=/nonexistent AWS_SHARED_CREDENTIALS_FILE=/nonexistent AWS_EC2_METADATA_DISABLED=true \
  node "<worktree>/infra/node_modules/aws-cdk/bin/cdk" bootstrap --show-template --no-notices > cdk-bootstrap-2.1149.0.yaml
```

Expected: `CdkBootstrapVersion` … `Value: "34"` and `Outputs.BootstrapVersion.Value: "34"`. This was checked on 2026-12-02. Task 5's adoption table is based on this file.

- [x] Render the current toolkit template for Task 5's diff: `node infra/bootstrap/toolkit.mjs "$SNAP/toolkit-before.json"`. The snapshot reports version `6` and includes `AlarmProvisioningPolicy`.

### Step 2 (operator, read-only infrastructure preflight): physical IDs, toolkit state, standard template

Run in Git Bash on the workstation from the repo root on up-to-date `main`. Set the working directory for toolkit template files and define these helpers in the operator shell. Repeat this block if using a new shell, and use the same `TMPDIR` so rollback paths still refer to the saved templates.

```sh
: "${TMPDIR:=/tmp}"

write_inline_toolkit() {
  node.exe -e '
    const fs = require("node:fs");
    const body = JSON.parse(fs.readFileSync(0, "utf8"));
    const template = typeof body === "string" ? JSON.parse(body) : body;
    if (!template?.Resources?.WorkloadBoundary) throw new Error("Expected the PortfolioToolkit template");
    const compact = JSON.stringify(template);
    const bytes = Buffer.byteLength(compact, "utf8");
    if (bytes > 51200) throw new Error(`Toolkit template exceeds 51,200 bytes: ${bytes}`);
    fs.writeFileSync(process.argv[1], compact, "utf8");
    console.log(`Toolkit template: ${bytes} bytes`);
  ' "$1"
}

fetch_toolkit_template() (
  set -o pipefail
  aws cloudformation get-template --stack-name PortfolioToolkit --template-stage Original \
    --profile admin --region us-east-1 --query TemplateBody --output json |
    write_inline_toolkit "$1"
)

review_toolkit_change_set() (
  set -o pipefail
  case "$1" in
    arn:aws:cloudformation:us-east-1:*:changeSet/*/*) ;;
    *) printf '%s\n' 'Expected the new change-set ARN from this deploy.' >&2; exit 1 ;;
  esac
  aws cloudformation describe-change-set --change-set-name "$1" --profile admin --region us-east-1 --output json \
    --query '{Arn:ChangeSetId,Stack:StackName,Status:Status,Execution:ExecutionStatus,Params:Parameters[?ParameterKey!=`OwnerEmail` && ParameterKey!=`SenderEmail`],Changes:Changes[].ResourceChange.{A:Action,Id:LogicalResourceId,T:ResourceType,R:Replacement,Scope:Scope}}' |
    node.exe -e '
      const fs = require("node:fs");
      const change = JSON.parse(fs.readFileSync(0, "utf8"));
      if (change.Arn !== process.argv[1] || change.Stack !== "PortfolioToolkit" ||
          change.Status !== "CREATE_COMPLETE" || change.Execution !== "AVAILABLE") {
        throw new Error("Expected that exact PortfolioToolkit change set in CREATE_COMPLETE / AVAILABLE");
      }
      console.log(JSON.stringify(change, null, 2));
    ' "$1"
)
```

Run the checks below and share the labeled output with the AWS account ID masked as `<account>`. Keep the toolkit template and raw policy files local.

```sh
(
set -euo pipefail
umask 077
export AWS_PAGER=""
acct=$(aws sts get-caller-identity --profile admin --query Account --output text)
echo "=== 1 stack resources"
aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output table \
  --query "StackResources[?ResourceType=='AWS::CloudFront::Distribution' || ResourceType=='AWS::CloudFront::OriginRequestPolicy' || ResourceType=='AWS::CloudFront::OriginAccessControl' || ResourceType=='AWS::CertificateManager::Certificate'].[LogicalResourceId,ResourceType,PhysicalResourceId,ResourceStatus]"
echo "=== 2 distribution cross-check"
dist=$(aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output text \
  --query "StackResources[?ResourceType=='AWS::CloudFront::Distribution'].PhysicalResourceId | [0]")
aws cloudfront get-distribution-config --id "$dist" --profile admin --output json \
  --query "{Origins:DistributionConfig.Origins.Items[].[Id,OriginAccessControlId],Api:DistributionConfig.CacheBehaviors.Items[?PathPattern=='/api/*' || PathPattern=='api/*'].OriginRequestPolicyId,Cert:DistributionConfig.ViewerCertificate.ACMCertificateArn}"
echo "=== 3 toolkit parameters and status"
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 --output table \
  --query "Stacks[0].{Status:StackStatus,Parameters:Parameters[?contains(['FreezeAssets','LegacyHttpApiId','DistributionId','OriginRequestPolicyId','SiteOacId','ContactOacId','CertificateId'],ParameterKey)].{Key:ParameterKey,Value:ParameterValue}}"
echo "=== 4 app stack status and pending change sets"
aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 --query 'Stacks[0].StackStatus' --output text
aws cloudformation list-change-sets --stack-name PortfolioStack --profile admin --region us-east-1 --output table \
  --query 'Summaries[].[ChangeSetName,Status,ExecutionStatus,CreationTime]'
echo "=== 5 bootstrap version"
MSYS_NO_PATHCONV=1 aws ssm get-parameter --name /cdk-bootstrap/portfolio/version --profile admin --region us-east-1 --query Parameter.Value --output text
echo "=== 6 live toolkit template vs main"
fetch_toolkit_template "$TMPDIR/toolkit-live-before.json"
node.exe infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit-main.json"
node.exe -e '
  const fs = require("node:fs");
  const { isDeepStrictEqual } = require("node:util");
  const [live, main] = process.argv.slice(1).map(path => JSON.parse(fs.readFileSync(path, "utf8")));
  console.log(isDeepStrictEqual(live, main) ? "live == main" : "live != main");
' "$TMPDIR/toolkit-live-before.json" "$TMPDIR/toolkit-main.json"
echo "=== 7 boundary policy versions (limit 5)"
aws iam list-policy-versions --policy-arn "arn:aws:iam::$acct:policy/portfolio-portfolio-workload-boundary" --profile admin \
  --query 'Versions[].[VersionId,IsDefaultVersion,CreateDate]' --output table
echo "=== 8 HTTP API inventory"
aws apigatewayv2 get-apis --profile admin --region us-east-1 \
  --query "Items[?ProtocolType=='HTTP'].[ApiId,Name]" --output table
echo "=== 9 toolkit drift (detection does not change resources)"
drift=$(aws cloudformation detect-stack-drift --stack-name PortfolioToolkit --profile admin --region us-east-1 --query StackDriftDetectionId --output text)
for attempt in {1..60}; do
  status=$(aws cloudformation describe-stack-drift-detection-status \
    --stack-drift-detection-id "$drift" --profile admin --region us-east-1 \
    --query '[DetectionStatus,StackDriftStatus]' --output text)
  read -r detection stack_drift <<<"$status"
  if [ "$detection" != DETECTION_IN_PROGRESS ]; then break; fi
  sleep 5
done
printf '%s %s\n' "$detection" "$stack_drift"
if [ "$detection" != DETECTION_COMPLETE ]; then
  aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id "$drift" \
    --profile admin --region us-east-1 --query DetectionStatusReason --output text
  exit 1
fi
aws cloudformation describe-stack-resource-drifts --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --stack-resource-drift-status-filters MODIFIED DELETED --query 'StackResourceDrifts[].[LogicalResourceId,StackResourceDriftStatus]' --output table
echo "=== 10 standard template from your verified standalone CLI"
(cd ~/portfolio-cdk-cli && node.exe package/bin/cdk --version && node.exe package/bin/cdk bootstrap --show-template --no-notices | grep -A6 'CdkBootstrapVersion:')
echo "=== end preflight"
)
```

Keep `$TMPDIR/toolkit-live-before.json` as written by the helper. R1 and its rollback use this same compact file.

**Agent checks on the paste (stop on any mismatch):**

- Section 1 has exactly one distribution, one origin request policy, two OACs and one certificate, all `*_COMPLETE`, with the logical IDs from Step 1. Record:
  `DistributionId`, `OriginRequestPolicyId` = the policy's physical ID, `SiteOacId` (logical ID contains `S3OriginAccessControl`), `ContactOacId` (`FunctionUrlOriginAccessControl`), and `CertificateId` = the part after `certificate/` in the certificate ARN.
- Section 2 agrees: the S3 origin uses `SiteOacId`, the function-URL origin uses `ContactOacId`, `/api/*` uses `OriginRequestPolicyId`, and `Cert` ends in `/<CertificateId>`.
- Section 3: `UPDATE_COMPLETE` or `CREATE_COMPLETE`, `FreezeAssets=false`, `LegacyHttpApiId=unused`, and the five IDs are `*`. Skip B1 only if all five values already match the physical IDs cross-checked in sections 1 and 2.
- Section 4: the app stack is `*_COMPLETE`, and no change set is `AVAILABLE` (an older `FAILED` empty one is fine).
- Section 5: `6`. Section 6: at most 51,200 bytes and `live == main`, including the deployed `AlarmProvisioningPolicy`. If it says `live != main`, identify the differences locally before proceeding. B1 must use the live template.
- Section 7: if 5 versions already exist, B1 fails with `LimitExceeded`; delete the oldest non-default version first (B1 known failures).
- Section 8: confirm the environment has no legacy portfolio HTTP API. Check the owning stack if a result could belong to the old deployment. Section 9: `DETECTION_COMPLETE IN_SYNC` and no `MODIFIED`/`DELETED` resources. Section 10: `2.1149.0` and `Value: "34"`, matching Step 1.

### Step 3 (operator, read-only, after the physical IDs are checked): simulator baseline

Set the five ID variables in the current Git Bash shell to the bare physical IDs verified in Step 2. Set `simulator_mode=baseline` before R1 or `simulator_mode=narrowed` after R1. Each run fetches the current inline execution policy and the boundary's current default version. It splits complete IAM statements into compact policies of at most 1,900 characters each, below the 2,000-character per-member limit encountered in R1. It reads `ResourceSpecificResults` for the exact requested ARNs because the top-level result is aggregate. [AWS CLI simulator reference](https://docs.aws.amazon.com/cli/latest/reference/iam/simulate-custom-policy.html).

```sh
node.exe -e '
  const { execFileSync } = require("node:child_process");
  const [mode, ...ids] = process.argv.slice(1);
  if (!["baseline", "narrowed"].includes(mode)) throw new Error("Set simulator_mode to baseline or narrowed");
  if (ids.length !== 5 || ids.some(id => !/^[A-Za-z0-9-]+$/.test(id))) {
    throw new Error("Set all five variables to the verified bare physical IDs");
  }
  const [distribution, requestPolicy, siteOac, contactOac, certificate] = ids;
  const aws = (...args) => execFileSync("aws.exe", [
    ...args, "--profile", "admin", "--region", "us-east-1", "--no-cli-pager"
  ], { encoding: "utf8" }).trim();
  const json = (...args) => JSON.parse(aws(...args, "--output", "json"));

  function policyParts(body, name) {
    const policy = typeof body === "string"
      ? JSON.parse(body.trimStart().startsWith("{") ? body : decodeURIComponent(body))
      : body;
    const statements = [policy?.Statement].flat();
    if (typeof policy?.Version !== "string" || !statements.length ||
        statements.some(statement => !statement || typeof statement !== "object")) {
      throw new Error(`Missing or empty ${name} policy`);
    }
    const encode = Statement => JSON.stringify({ Version: policy.Version, Statement });
    const parts = [];
    let chunk = [];
    for (const statement of statements) {
      if (encode([statement]).length > 1900) throw new Error(`Statement too large in ${name}`);
      if (encode([...chunk, statement]).length > 1900) {
        parts.push(encode(chunk));
        chunk = [];
      }
      chunk.push(statement);
    }
    parts.push(encode(chunk));
    return parts;
  }

  const account = aws("sts", "get-caller-identity", "--query", "Account", "--output", "text");
  if (!/^\d{12}$/.test(account)) throw new Error("Expected a twelve-digit AWS account");
  const role = `cdk-portfolio-cfn-exec-role-${account}-us-east-1`;
  const execution = policyParts(json("iam", "get-role-policy", "--role-name", role,
    "--policy-name", "ApplicationResources", "--query", "PolicyDocument"), "execution");
  const boundaryArn = `arn:aws:iam::${account}:policy/portfolio-portfolio-workload-boundary`;
  const version = aws("iam", "get-policy", "--policy-arn", boundaryArn,
    "--query", "Policy.DefaultVersionId", "--output", "text");
  if (!/^v\d+$/.test(version)) throw new Error("Expected the boundary default version");
  const boundary = policyParts(json("iam", "get-policy-version", "--policy-arn", boundaryArn,
    "--version-id", version, "--query", "PolicyVersion.Document"), "boundary");

  const cf = `arn:aws:cloudfront::${account}`;
  const acm = `arn:aws:acm:us-east-1:${account}:certificate`;
  const fakeUuid = "00000000-0000-0000-0000-000000000000";
  const fakeId = "EFAKEFAKEFAKE0";
  const probes = [
    [execution, "cloudfront:UpdateDistribution", [`${cf}:distribution/${distribution}`],
      `${cf}:distribution/${fakeId}`],
    [execution, "cloudfront:GetOriginRequestPolicy", [`${cf}:origin-request-policy/${requestPolicy}`],
      `${cf}:origin-request-policy/${fakeUuid}`],
    [execution, "cloudfront:GetOriginAccessControl",
      [`${cf}:origin-access-control/${siteOac}`, `${cf}:origin-access-control/${contactOac}`],
      `${cf}:origin-access-control/${fakeId}`],
    [execution, "acm:DescribeCertificate", [`${acm}/${certificate}`], `${acm}/${fakeUuid}`],
    [boundary, "cloudfront:CreateInvalidation", [`${cf}:distribution/${distribution}`],
      `${cf}:distribution/${fakeId}`],
  ];

  let failures = 0;
  for (const [parts, action, real, dummy] of probes) {
    const arns = [...real, dummy];
    if (new Set(arns).size !== arns.length) throw new Error(`Duplicate resource in ${action} probe`);
    const rows = json("iam", "simulate-custom-policy", "--policy-input-list", ...parts,
      "--action-names", action, "--resource-arns", ...arns, "--query",
      "EvaluationResults[].ResourceSpecificResults[].[EvalResourceName,EvalResourceDecision]");
    const decisions = new Map(rows ?? []);
    if (rows?.length !== arns.length || decisions.size !== arns.length ||
        arns.some(arn => !decisions.has(arn))) {
      throw new Error(`Incomplete or unexpected resource-specific results for ${action}`);
    }
    for (const arn of arns) {
      const decision = decisions.get(arn);
      const expected = arn === dummy && mode === "narrowed" ? "implicitDeny" : "allowed";
      if (decision !== expected) failures += 1;
      console.log(action, arn === dummy ? "dummy" : "real", decision, `(expected ${expected})`);
    }
  }
  if (failures) throw new Error(`${failures} simulator decisions differ from expectations`);
' "${simulator_mode:?Set baseline or narrowed}" \
  "${DistributionId:?}" "${OriginRequestPolicyId:?}" "${SiteOacId:?}" \
  "${ContactOacId:?}" "${CertificateId:?}"
```

Expected: all 11 rows are `allowed` in baseline mode. In narrowed mode, the six real rows are `allowed` and the five dummy rows are `implicitDeny`. Share the labeled decisions, which omit account and resource IDs.

---

## Part A — Code changes (this worktree, branch `worktree-toolkit-hardening`)

### Task 1: Remove the origin migration stages from the CDK app (#13)

**Files:**

- Delete: `infra/lib/constructs/services-api.ts`
- Modify: `infra/lib/config.ts` (drop `originStage` from `PortfolioConfig` and `loadConfig` with its `PORTFOLIO_ORIGIN_STAGE` validation. Keep the fixture constants, context test, fixture account and zone selection, and `synthFixture` field.)
- Modify: `infra/lib/portfolio-stack.ts` (drop `ServicesApi`, `HttpOrigin`, `OriginProtocolPolicy`, `HttpMethod`, `legacyApi`, `signedOrigin` and the `ApiEndpoint` output. The contact origin is always `FunctionUrlOrigin.withOriginAccessControl(contact.fn.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM }))`. Keep the `us-east-1` WAF check unconditional.)
- Modify: `infra/lib/constructs/static-site.ts` (drop `signedOrigin` from `StaticSiteProps`; `ContactGuard`, `ContactRequestPolicy` and `contactWebAcl(this)` are unconditional, with the same construct IDs and the same scopes; remove the `ALL_VIEWER_EXCEPT_HOST_HEADER` fallback)
- Modify: `infra/lib/constructs/operational-alarms.ts` (require `webAclName` and always create the WAF alarm). Pass `StaticSite.webAclName`, the explicit name used to construct the ACL, to the alarm.
- Test: `infra/test/portfolio-app.test.ts`, `infra/test/portfolio-stack.test.ts`, `infra/test/operational-alarms.test.ts`, and the shared fixture in `infra/test/support.ts`.

**Interfaces:**

- Produces: `PortfolioConfig` without `originStage` and `StaticSiteProps` without `signedOrigin`. `PortfolioStack` keeps `Metadata.PortfolioSynthFixture` when `config.synthFixture` is set. Preserve `definePortfolioApp` wiring and the CDK feature flags.

- [x] **Step 1: Write the failing test.** In `infra/test/portfolio-app.test.ts`, add `it('ignores a stale PORTFOLIO_ORIGIN_STAGE and always builds the signed origin')`. Set `PORTFOLIO_ORIGIN_STAGE=legacy` with `vi.stubEnv` and reuse the existing strict production account and zone stubs. With `newApp()`, assert that `loadConfig(app)` has no `originStage`. Use the existing `synth(app)` helper through `definePortfolioApp` and assert one `AWS::WAFv2::WebACL`, one `AWS::Lambda::Url`, zero `AWS::ApiGatewayV2::Api` and two `AWS::CloudFront::Function` resources.

- [x] **Step 2: Run it and see it fail.** `pnpm --filter @portfolio/infra test portfolio-app.test.ts` failed on the missing WAF ACL with a stale legacy stage.

- [x] **Step 3: Implement** the file changes above. Replace the two `preserves the original API during %s` cases with a single signed-origin test of the existing 90-day noncurrent message version lifecycle when message expiration is disabled. Delete `omits only the WAF alarm in the legacy origin stage`. Simplify the alarm test helper and shared fixture to remove `originStage`. `rg -n apigatewayv2 infra/lib` should find no imports.

- [x] **Step 4: Run the infra tests.** Run `pnpm --filter @portfolio/infra test && pnpm --filter @portfolio/infra typecheck`. Expected: 68 tests pass against the recorded baseline (69 − 3 + 2).

- [x] **Step 5: Prove the cleanup preserves strict synth output (agent, no credentials).** Repeat the Task 0 Step 1 strict synth commands into `$SNAP/after-prod` and `$SNAP/after-validation` with `PORTFOLIO_ORIGIN_STAGE` unset. Keep the account, zone, flags, app context and built assets identical. Compare those paired local files:

```sh
for s in prod:PortfolioStack validation:PortfolioSecurityValidationStack; do
  for f in template assets; do
    node.exe -e "const fs = require('node:fs'); const [before, after] = process.argv.slice(1).map(path => JSON.parse(fs.readFileSync(path, 'utf8'))); require('node:assert').deepStrictEqual(after, before); console.log('identical', process.argv[2])" \
      "$SNAP/before-${s%%:*}/${s#*:}.$f.json" "$SNAP/after-${s%%:*}/${s#*:}.$f.json"
  done
done
```

Expected: four `identical` lines, which also covers `CDKMetadata` and every logical ID. Any difference blocks the commit. Diagnose it with superpowers:systematic-debugging: the usual cause is a construct created in a different scope or with a different ID.

- [x] **Step 6: Gate and commit.**

```bash
pnpm check
git add -A infra/lib infra/test
git commit -m "refactor(infra): remove the legacy and cutover contact origin stages (#13)"
```

### Task 2: Remove the origin stage from the release workflow, env and docs (#13)

**Files:**

- Modify: `.github/workflows/deploy.yml` (delete the `origin-stage` input, `PORTFOLIO_ORIGIN_STAGE` env line and the `legacy|cutover|signed` check in "Validate release settings". Keep account and zone checks, `pnpm check` followed by strict `pnpm synth`, and release packaging from `infra/cdk.out`.)
- Modify: `turbo.json` (drop `PORTFOLIO_ORIGIN_STAGE` from both `@portfolio/infra#synth.env` and `@portfolio/infra#synth:check.env`; preserve their output directories and other environment entries)
- Modify: `.env.example` (drop the two `PORTFOLIO_ORIGIN_STAGE` lines)
- Modify: `README.md` (Releasing step 1 command loses `-f origin-stage=signed`; rewrite `### Contact origin` to describe the signed origin only and drop the stages, the input and the roadmap pointer)
- Test: `scripts/deploy-workflow.test.mjs`

- [x] **Step 1: Replace the failing test.** Replace `test('the origin stage must be chosen for every release build')` with `test('release builds have no contact origin stage')`. Assert `doesNotMatch(/origin-stage|PORTFOLIO_ORIGIN_STAGE/)` on `workflow('deploy')` and `.env.example`, and assert the variable is absent from both infra synth tasks' `env` arrays. Keep the settings-free check, strict release synth and fixture rejection tests.
- [x] **Step 2:** `node --test scripts/deploy-workflow.test.mjs` failed on the old workflow input.
- [x] **Step 3: Implement** the edits. Run `git grep -niE 'origin-stage|origin_stage|originStage|cutover|ServicesApi' -- . ':!docs'` and review each match. Expect only the explicit regression tests and roadmap history. Preserve the SWC `legacyDecorator` setting.
- [x] **Step 4:** `pnpm test:tools`. Expected: the same number of passing tests as before Step 1, which replaces an existing test.
- [x] **Step 5: Gate and commit.**

```bash
pnpm check
git add .github/workflows/deploy.yml turbo.json .env.example README.md scripts/deploy-workflow.test.mjs
git commit -m "chore(release): drop the origin-stage input and PORTFOLIO_ORIGIN_STAGE (#13)"
```

### Task 3: Remove `LegacyHttpApiId` from the toolkit (#13)

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs` (delete the `LegacyHttpApiId` parameter)
- Modify: `infra/bootstrap/portfolio-execution-policy.json` (delete the `LegacyApiRetirement` statement)
- Modify: `infra/bootstrap/README.md` (parameter table row becomes `HostedZoneId`, `DomainName` only)
- Test: `infra/bootstrap/policy.test.mjs`

- [x] **Step 1: Write failing tests.**
  - `test('the toolkit has no legacy HTTP API parameter or permissions')`: `LegacyHttpApiId` is not in `toolkit.Parameters`, `JSON.stringify(toolkit)` doesn't contain `LegacyHttpApiId`, and no statement anywhere in `toolkit.Resources` (role policies, boundary, bucket policy) has an action starting with `apigateway:`.
  - `test('every template reference names a declared parameter, resource or pseudo parameter')`: walk `toolkit` and collect every `Ref` value and every `${Name}` / `${Name.Attr}` in `Fn::Sub` strings. Each one must be in `toolkit.Parameters`, in `toolkit.Resources`, or start with `AWS::`. This guards R2 against a dangling `${LegacyHttpApiId}`, which CloudFormation would reject only at deploy time.
- [x] **Step 2:** `node --test infra/bootstrap/policy.test.mjs` failed on the old parameter. The reference test passed before and after the deletion.
- [x] **Step 3: Implement** the deletions and the README row.
- [x] **Step 4:** `pnpm test:tools`. Expected: two more passing tests than before Step 1.
- [x] **Step 5: Commit.** Run `pnpm check`, then `git add infra/bootstrap && git commit -m "feat(toolkit): remove the legacy HTTP API parameter and permissions (#13)"`.

### Task 4: Reject wildcard resource IDs unless explicitly allowed (#11)

The narrowing itself is parameter values: no code, applied in B1. This task stops later toolkit deploys from widening them again (open question 2).

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs`
- Modify: `infra/bootstrap/README.md` (parameter table and a new "Replacing a CloudFront or ACM resource" paragraph)
- Modify: `README.md` (`### Toolkit changes and troubleshooting` table: new row)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Produces: parameter `AllowWildcardIds` (`Type: String`, `AllowedValues: ['true', 'false']`, `Default: 'false'`) and rule `Rules.NarrowResourceIds`.

- [x] **Step 1: Write failing tests.**
  - `test('production resource IDs cannot be wildcards unless explicitly allowed')`: `toolkit.Parameters.AllowWildcardIds` deep-equals the shape above. `toolkit.Rules.NarrowResourceIds.RuleCondition` deep-equals `{ 'Fn::Equals': [{ Ref: 'AllowWildcardIds' }, 'false'] }`. Its `Assertions[].Assert` values deep-equal, in order, `{ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: id }, '*'] }] }` for `DistributionId`, `OriginRequestPolicyId`, `SiteOacId`, `ContactOacId`, `CertificateId`. None of the five parameters has a `Default`. The `SeparateOperators` rule is unchanged.
  - `test('CloudFront and ACM management is scoped to the ID parameters')`: the execution statements `Distribution`, `OriginRequestPolicy`, `OriginAccessControls` and `ManageCertificate` have `Fn::Sub` resources ending exactly `distribution/${DistributionId}`, `origin-request-policy/${OriginRequestPolicyId}`, `origin-access-control/${SiteOacId}` + `origin-access-control/${ContactOacId}`, and `certificate/${CertificateId}`. The boundary's `cloudfront:CreateInvalidation` statement ends with `distribution/${DistributionId}`. The only execution statements with `Resource: "*"` are `FindLogGroups`, `RequestCertificate` and `CreateCloudFrontResources`.
- [x] **Step 2:** The focused policy tests failed on the missing guard and passed on the existing ID scoping.
- [x] **Step 3: Implement.** Add the parameter next to the five IDs and the rule next to `SeparateOperators`. Each assertion names its physical ID and documents the explicit override for initial creation or a reviewed replacement. The parameter comment explains the override.
- [x] **Step 4: Docs.**
  - `infra/bootstrap/README.md` parameter table: document physical IDs and the `AllowWildcardIds=true` override for initial creation or a reviewed replacement. Return the override to `false` after narrowing. Record the production date only after B1 succeeds. Step 3 of "Create the toolkit" (validation) uses `AllowWildcardIds=true`.
  - New paragraph, **Replacing a CloudFront or ACM resource**: review an add, removal, or replacement of a distribution, OAC, origin request policy, or certificate. If the change needs access beyond the recorded ID, update the toolkit with `AllowWildcardIds=true` and `*` for that ID before preparing the application change set. After the release, set the new physical ID and return `AllowWildcardIds` to `false`.
  - Root `README.md` troubleshooting table: add the row `` `cdk-portfolio-cfn-exec-role ... not authorized ... cloudfront:...`/`acm:...` on a resource ID you don't recognize `` → "A CloudFront or ACM resource was replaced. See [Replacing a CloudFront or ACM resource](infra/bootstrap/README.md#replacing-a-cloudfront-or-acm-resource)."
- [x] **Step 5:** `pnpm test:tools` (two more passing tests than before Step 1), then `pnpm check`.
- [x] **Step 6: Commit.** `git add infra/bootstrap README.md && git commit -m "feat(toolkit): reject wildcard CloudFront and ACM IDs unless explicitly allowed (#11)"`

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
- Modify: `infra/bootstrap/README.md` (replace the "publishes bootstrap version 6" paragraph with the adoption table and a pointer to the version-pin test; rewrite "Update the toolkit" as B2's `--no-execute-changeset` → review → `execute-change-set` flow, with `--profile admin --region us-east-1` on every AWS command. Document the compact template helper and use it for rollback, freeze and reopen.)
- Modify: `README.md` (troubleshooting row "Bootstrap stack outdated notice" now means the CLI pin moved past `BOOTSTRAP_VERSION`, so repeat the #12 comparison. Notices are cached for a while after B2.)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Produces: `export const BOOTSTRAP_VERSION = '34'` in `toolkit.mjs`.

- [x] **Step 1: Write failing tests** (exact names):
  - `test('publishes the bootstrap version of the pinned CDK CLI standard template')`: `Resources.BootstrapVersion.Properties.Value === BOOTSTRAP_VERSION === Outputs.BootstrapVersion.Value`. Run `execFileSync(process.execPath, [fileURLToPath(new URL('../node_modules/aws-cdk/bin/cdk', import.meta.url)), 'bootstrap', '--show-template', '--no-notices'], { cwd: mkdtempSync(join(tmpdir(), 'bootstrap-')), env: { ...process.env, AWS_CONFIG_FILE: devNull, AWS_SHARED_CREDENTIALS_FILE: devNull, AWS_EC2_METADATA_DISABLED: 'true', AWS_PROFILE: '' }, encoding: 'utf8' })` (`devNull` from `node:os`). Then match `/CdkBootstrapVersion:[\s\S]*?Value: "(\d+)"/`; the captured version must equal `BOOTSTRAP_VERSION`. Also assert that `infra/package.json`'s `devDependencies['aws-cdk']` equals `CDK_CLI_VERSION` from `scripts/prepare-release.mjs`, so the test checks the release CLI.
  - `test('declares a custom bootstrap variant so cdk bootstrap will not overwrite it')`: `BootstrapVariant` is `{ Type: 'String', Default: V, AllowedValues: [V] }` with V from the table, and `V !== 'AWS CDK: Default Resources'`.
  - `test('every human or CDK assumed role rejects external IDs')`: for `PrepareRole`, `ExecuteRole` and `FilePublishingRole`, the trust statement whose `Action` is `sts:AssumeRole` has `Condition` deep-equal to `{ Null: { 'sts:ExternalId': 'true' } }`. `CloudFormationExecutionRole` (service principal) is unchanged.
  - `test('the file publishing role lets only the prepare role tag its session')`: exactly two trust statements, `sts:AssumeRole` and `sts:TagSession`, both with principal `{ AWS: { 'Fn::GetAtt': ['PrepareRole', 'Arn'] } }`.
  - `test('asset bucket access is limited to buckets this account owns')`: every statement in `PrepareRole`, `FilePublishingRole`, `WorkloadBoundary` and the execution policy whose resources include the asset bucket or its objects has `Condition.StringEquals['aws:ResourceAccount']` deep-equal to `{ Ref: 'AWS::AccountId' }`. Match on the `cdk-${Qualifier}-assets-` substring in `Fn::Sub`.
  - `test('the staging bucket expires old versions and incomplete uploads like the standard template')`: `StagingBucket.Properties.LifecycleConfiguration.Rules` deep-equals the two standard rules (`Id`, `Status: 'Enabled'`, `NoncurrentVersionExpiration: { NoncurrentDays: 30 }` / `AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 }`).
  - Extend `test('separates prepare, execute and file publisher trust and permissions')`: the prepare role has `ssm:GetParameter` and `ssm:GetParameters` on the version parameter. For both prepare and execute, assert that none of `cloudformation:RollbackStack`, `ContinueUpdateRollback`, `DeleteStack`, `UpdateTerminationProtection`, `CreateStackRefactor`, `ExecuteStackRefactor` is granted, plus the execute-role list that already exists. Its `principal()` helper keeps reading `Statement[0]`, so the `AssumeRole` statement must stay first.
  - `test('both operator roles can read early-validation events for the app stack only')` pins `DescribeEvents` to `stackArn` and confirms that neither role receives `GetHookResult`.
- [x] **Step 2:** `node --test infra/bootstrap/policy.test.mjs` reproduced eight expected failures before the version 34 changes.
- [x] **Step 3: Implement** the "Adopt" rows. AWS lists `stack` and `changeset` for `DescribeEvents` and no resource type for `GetHookResult`. Grant only `DescribeEvents`, scoped to the existing stack ARN. The pinned CLI uses both `StackName` and `ChangeSetName` when fetching failed events and handles a denied diagnostic call. The implementation commit records the source checked on 2026-12-03. [Service Authorization Reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_awscloudformation.html).
- [x] **Step 4: Render and inspect (agent, no credentials).** Run `node infra/bootstrap/toolkit.mjs "$SNAP/toolkit-r2.json"`. Then `diff "$SNAP/toolkit-before.json" "$SNAP/toolkit-r2.json"` against the Task 0 Step 1 snapshot. Every difference must belong to Tasks 3–5. This is the diff that G2 expects.
- [x] **Step 5: Docs** as listed under Files.
- [x] **Step 6:** `pnpm test:tools`, then `pnpm check`. Expected: all green.
- [x] **Step 7: Commit.** `git add infra/bootstrap README.md && git commit -m "feat(toolkit): adopt bootstrap template v34 changes that keep the prepare/execute split (#12)"`

### Task 6: Roadmap, review, PR

- [x] Mark #11–13 and the Phase 2 entry as next in `ROADMAP.md`. The branch is ready for review. B6 records the rollout.
- [x] Repeat Task 1 Step 5 for the full implementation. Both strict templates and both asset manifests are byte-identical to the `<pre-purge commit>` baseline.
- [ ] Complete an independent review of the whole branch.
- [ ] Open a PR to `main` once authorized. CI must pass before the owner reviews and merges.

**Local implementation evidence:** Tasks 1–5 are committed as `<pre-purge commit>`, `<pre-purge commit>`, `<pre-purge commit>`, `<pre-purge commit>` and `<pre-purge commit>`. The final settings-free `pnpm check` passed with 78 tool tests and 68 infra tests. The reviewed R2 template renders to 24,531 bytes in compact JSON. Fresh synths and the R2 render are saved under `.turbo/toolkit-hardening/<pre-purge commit>/` in the worktree.

---

## Part B — Rollout (operator runs, results pasted back)

**Order:** B0 → B1 (R1, #11) → [Part A merged] → B2 (R2, #12 + #13 + guard) → B3 smoke → B4 rollback (only if needed) → B5 probe release → B6 close-out. B1 doesn't depend on Part A and can run as soon as Task 0 passes.

### Error-resolution protocol (all steps)

1. **Stop.** Run nothing else and don't retry. Paste the full command and its complete output, including any `describe-stack-events` output.
2. The agent **classifies** the failure:

   | Class                  | Signature                                                                                                              | First diagnostic (admin, read-only)                                                                                                                                                                                                                                           |
   | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Narrowed policy denial | `… is not authorized to perform: <action> on resource: <arn>`                                                          | Compare the denied resource ID with the recorded IDs. Re-run Task 0 Step 3 in narrowed mode using freshly fetched policies.                                                                                                                                                   |
   | Change-set failure     | `FAILED` change set, `UPDATE_ROLLBACK_*`, `Waiter StackUpdateComplete failed`                                          | `aws cloudformation describe-stack-events --stack-name <stack> --profile admin --region us-east-1 --output table --query "StackEvents[?contains(ResourceStatus,'FAILED') && !contains(ResourceStatusReason,'cancelled')].[LogicalResourceId,ResourceStatusReason] \| [0:10]"` |
   | Bootstrap version      | `requires bootstrap stack version`, `BootstrapVersionSsmConfirmationFailed`, `CheckBootstrapVersion` rule              | `aws ssm get-parameter --name /cdk-bootstrap/portfolio/version --profile admin --region us-east-1 --query Parameter.Value --output text`                                                                                                                                      |
   | Parameter validation   | `Parameter '<name>' must match pattern`, `Template validation error … Assertion`, `Parameters: [...] must have values` | Section 3 of Task 0 Step 2 (current parameters)                                                                                                                                                                                                                               |
   | Drift                  | Toolkit resource `MODIFIED` or `DELETED`, or an update fails on a resource someone changed by hand                     | Section 9 of Task 0 Step 2, plus `describe-stack-resource-drifts` with `--query 'StackResourceDrifts[].PropertyDifferences'`                                                                                                                                                  |

3. The agent **diagnoses with superpowers:systematic-debugging** (evidence, then hypothesis, then the smallest test) before proposing a fix. A permission fix goes into code with a test (README troubleshooting table) and ships as a new toolkit change set through the same gate. It is never an edit in the console.
4. **Rollback path.** CloudFormation rolls a failed toolkit update back by itself. Wait for `UPDATE_ROLLBACK_COMPLETE`. To undo a _successful_ toolkit update, redeploy the saved previous template with the previous parameters (B4). `UPDATE_ROLLBACK_FAILED` goes to the separate recovery operator ([operator setup](../../../infra/bootstrap/README.md#prepare-freeze-and-execute)).

### B0: Gate before any toolkit redeploy

- [ ] Re-run Task 0 Step 2 sections 3 and 4 before R2, even though this gate passed for R1. Go only if `FreezeAssets=false`, `PortfolioStack` is `*_COMPLETE` and no change set is `AVAILABLE`. That means no release is half-done: a toolkit change between prepare and execute alters what the reviewed change set needs.

### B1: R1 — narrow the five IDs (#11), parameter-only

- [x] **Create the change set** with the exact live template contents from Task 0's compact, size-checked file. Set the five shell variables below to the physical IDs recorded in Task 0:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit-live-before.json" \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1 \
  --parameter-overrides "DistributionId=${DistributionId:?}" "OriginRequestPolicyId=${OriginRequestPolicyId:?}" \
    "SiteOacId=${SiteOacId:?}" "ContactOacId=${ContactOacId:?}" "CertificateId=${CertificateId:?}"
```

Proceed only if that deploy succeeded and printed a new change-set ARN. If it printed no ARN,
stop and verify the five live IDs before declaring B1 a no-op. Copy the ARN from that deploy into
the prompt:

```sh
read -r -p 'Paste the new R1 change-set ARN: ' r1
review_toolkit_change_set "$r1"
```

- [x] **Gate G1 (agent):** `Status: CREATE_COMPLETE`. `Changes` is exactly `Modify` on `CloudFormationExecutionRole` (`AWS::IAM::Role`) and `WorkloadBoundary` (`AWS::IAM::ManagedPolicy`), both with `R: "False"`. `Params` shows the five recorded IDs, `FreezeAssets=false` and everything else unchanged from Task 0. Anything else means delete the change set (`aws cloudformation delete-change-set --change-set-name "$r1" --profile admin --region us-east-1`) and stop.
- [x] **Execute:**

```sh
aws cloudformation execute-change-set --change-set-name "$r1" --profile admin --region us-east-1
aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit --profile admin --region us-east-1 && echo R1 done
```

- [x] **Verify:** set `simulator_mode=narrowed` and re-run Task 0 Step 3, which fetches both live policies again. Expect six real rows `allowed` and five dummy rows `implicitDeny`. For any mismatch, stop and investigate the recorded IDs and live policies before proceeding.

**R1 evidence (operator verified):**

- Task 0 and B0: both production stacks were `UPDATE_COMPLETE`, `FreezeAssets=false`, and there were no available application change sets. Bootstrap version was 6. The compact live toolkit template was 22,148 bytes and matched `main`. The boundary had two policy versions with `v2` as default. The HTTP API inventory was empty and drift reported `DETECTION_COMPLETE IN_SYNC`.
- Baseline simulation: all 11 real and dummy probes were `allowed`.
- The operator confirmed that the executed change-set ARN matched the reviewed ARN. The change set modified only `CloudFormationExecutionRole` and `WorkloadBoundary` in place, with no replacement.
- After R1, freshly fetched policies returned `allowed` for all six real probes and `implicitDeny` for all five dummy probes. `PortfolioToolkit` reached `UPDATE_COMPLETE` with `FreezeAssets=false`.

Known failures in B1:

- `Parameter 'CertificateId' must match pattern [A-Za-z0-9-]+|\*`: a full ARN was pasted. Use only the UUID after `certificate/`.
- `Templates with a size greater than 51,200 bytes must be deployed via an S3 Bucket`: verify that `--template-file` points to the compact file from Task 0. If the helper rejects the compact template as too large, stop before choosing an alternate delivery method.
- `No changes to deploy`: use Task 0 Step 2 section 3 to confirm all five live values match the intended physical IDs. Record a no-op only after they match.
- `LimitExceeded … PolicyVersionsPerPolicy` on `WorkloadBoundary`: set `acct` to the verified production account, then delete the oldest non-default version (`aws iam delete-policy-version --policy-arn arn:aws:iam::$acct:policy/portfolio-portfolio-workload-boundary --version-id <vN> --profile admin`) before creating a new R1 change set.
- The next release fails on `cloudfront:CreateInvalidation` (BucketDeployment, boundary) or `cloudfront:UpdateDistribution` (execution role): the IDs don't match, or that release replaces the resource. Follow Review Focus 1 and the README procedure.

### B2: R2 — deploy the merged template (#12, #13, guard)

- [x] **Precondition:** the PR is merged, B1 is verified, and B0 has been re-run. Re-run Task 0 Step 2 section 8 before R2 and confirm the legacy portfolio HTTP API is absent. Before applying the guarded template to an active validation environment, make the same check in its account and region. If a legacy HTTP API remains, hold R2 for that environment and retain its current toolkit permissions while the operator completes the owning stack's reviewed migration or teardown. Repeat the inventory after cleanup.

Then, on up-to-date `main`:

```sh
(
set -e
git switch main
git pull --ff-only
fetch_toolkit_template "$TMPDIR/toolkit-live-before-r2.json"
node.exe infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit-r2-review.json"
write_inline_toolkit "$TMPDIR/toolkit-r2.json" < "$TMPDIR/toolkit-r2-review.json"
node.exe -e "console.log(JSON.stringify(JSON.parse(require('node:fs').readFileSync(process.argv[1])),null,2))" \
  "$TMPDIR/toolkit-live-before-r2.json" > "$TMPDIR/toolkit-live-before-r2-review.json"
diff "$TMPDIR/toolkit-live-before-r2-review.json" "$TMPDIR/toolkit-r2-review.json" || [ "$?" -eq 1 ]
)
```

Continue after both compact files are written successfully and the diff shows only the reviewed toolkit changes. Use the compact R2 file for the change set:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit-r2.json" \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1
```

Proceed only if that deploy succeeded and printed a new change-set ARN. Stop if it printed no
ARN, even if the command returned success. Copy the ARN from that deploy into the prompt:

```sh
read -r -p 'Paste the new R2 change-set ARN: ' r2
review_toolkit_change_set "$r2"
```

Paste the `diff` and the change set. **No `--parameter-overrides`:** every existing parameter keeps its value, `LegacyHttpApiId` disappears, and `AllowWildcardIds`/`BootstrapVariant` take their defaults.

- [x] **Gate G2 (agent):**
  - The `diff` matches Tasks 3–5 only. The deployed alarm provisioning policy from #10 is already in the baseline.
  - `Params`: the five narrowed IDs, `AllowWildcardIds=false`, `FreezeAssets=false`, no `LegacyHttpApiId`.
  - `Changes`: only `Modify` with `R: "False"` on `CloudFormationExecutionRole`, `PrepareRole`, `ExecuteRole`, `FilePublishingRole`, `WorkloadBoundary`, `StagingBucket` and `BootstrapVersion` (`AWS::SSM::Parameter`). No `Add`, no `Remove`, no `True`/`Conditional`, and nothing on `StagingBucketPolicy`.
  - Otherwise delete the change set and stop.
- [x] **Execute** as in B1, with `$r2`.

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
acct=$(aws sts get-caller-identity --profile admin --region us-east-1 --query Account --output text)
fp="arn:aws:iam::$acct:role/cdk-portfolio-file-publishing-role-$acct-us-east-1"
aws sts assume-role --role-arn "$fp" --role-session-name smoke --profile portfolio-prepare --query AssumedRoleUser.Arn --output text   # succeeds
aws sts assume-role --role-arn "$fp" --role-session-name smoke --external-id probe --profile portfolio-prepare 2>&1 | grep -o AccessDenied   # AccessDenied
```

- [x] **Gate G3 (agent):** all six results as commented. `AccessDenied` on a `portfolio-prepare`/`portfolio-execute` `get-caller-identity` means the profile in `~/.aws/config` sets `external_id`. Remove that line, because the operator roles never needed it. Don't loosen the trust policy.

### B4: Rollback (only on instruction from the agent)

- **R1 → wildcards:** use the compact `"$TMPDIR/toolkit-live-before.json"` captured before R1 and pass `--parameter-overrides DistributionId='*' OriginRequestPolicyId='*' SiteOacId='*' ContactOacId='*' CertificateId='*'`. Review the change set as in G1 and execute.
- **R2 → previous template:** use the compact `"$TMPDIR/toolkit-live-before-r2.json"` captured before R2 with no parameter overrides. `LegacyHttpApiId` returns at its default `unused`, the version goes back to `6` (stacks require ≥ 6), and the IDs stay narrowed. Review it as in G2 with the expected changes reversed, then execute.

### B5: Probe release (open question 5)

- [x] Build and prepare exactly as in [README › Releasing](../../../README.md#releasing) steps 1–2. The build command no longer takes `-f origin-stage=…`. If an old shell history line still passes it, GitHub rejects the dispatch with an unexpected-input error; drop the flag.
- [x] **If `main` has no stack changes since the last release:** expect `No executable change set was prepared for PortfolioStack.` with exit code 1. Query the exact probe run to confirm why:

```sh
aws cloudformation list-change-sets --stack-name PortfolioStack --profile admin --region us-east-1 --output json \
  --query "Summaries[?starts_with(ChangeSetName,'portfolio-${commit:0:12}-${run_id}-')].{Status:Status,Execution:ExecutionStatus,Reason:StatusReason}"
```

Expected: `FAILED` and `UNAVAILABLE` with `The submitted information didn't contain changes…`. This confirms that #13 left the deployed application stack unchanged and that the prepare role could reach change-set creation through the upgraded toolkit. The next prepare can delete the empty change set.

- [ ] **If `main` has stack or asset changes since the latest deployment:** review this as a normal release. For freeze and reopen, use `fetch_toolkit_template` to save a fresh compact template that retains R2. Freeze, run `release:verify`, then review with the execute role as in README step 3. **Gate G5 (agent, on the pasted `describe-change-set` JSON):** stop on any `Remove` or `Replacement: True`. Stop on `Replacement: Conditional` except for the two site asset deployments, `SiteDeployShell…` and `SiteDeployStatic…`, when `SourceObjectKeys` is the only changed property and the new keys match the verified assembly, as in the recorded #17 release. Changes on the four CloudFront/ACM types are limited to an in-place `Modify` of the distribution. Every change must be explained by a commit on `main`. Then execute, run the step 4 smoke checks, and reopen publication.

### B6: Close-out

- [x] Record the R2 change-set ARN, toolkit source commit and B5 result. The R1 evidence above records the operator's exact-ARN confirmation. Mark ROADMAP #11–#13 ✅ (and the Phase 2 line).

### Rollout evidence (2026-12-03)

- R2 used the version-34 toolkit from merge commit `<pre-purge commit>` and change set `arn:aws:cloudformation:us-east-1:<account>:changeSet/awscli-cloudformation-package-deploy-1796345125/c002545a-b415-42c3-b3e5-29c4d94cf11a`.
- The preflight showed no legacy HTTP API and an in-sync production toolkit. R2 retained all five narrowed IDs and set `AllowWildcardIds=false`. CloudFormation applied the seven reviewed in-place updates and returned `UPDATE_COMPLETE` for the exact change set. It reported bootstrap version `34` and `FreezeAssets=false`.
- Admin and prepare both read version `34` from SSM, and both operator profiles resolved to the expected roles. Prepare could assume the file-publishing role without an external ID. STS rejected the same request with `AccessDenied` when an external ID was supplied.
- Probe run `47239934053` built the toolkit merge commit with assembly SHA-256 `3f24d7c1207dd6c9bbd16b254eaa5477c1a96e198426ecfc19f16da25c29f2d6`. CDK reported `PortfolioStack (no changes)`. The exact probe change set was `FAILED` and `UNAVAILABLE` because the submitted information contained no changes. The application stack stayed on its existing release, and publication remained open.

---

## Interactions

**#10 operational alarms** deployed and verified on 2026-12-03. Preserve the existing WAF alarm and alarm provisioning policy. The alarm policy adds no `Resource: "*"` statements. [Rollout evidence](2026-12-01-operational-alarms.md#rollout-evidence-2026-12-03).

**#4, #19 and #20 launch media** released on 2026-12-03 from `<pre-purge commit>`. Use the current builds for synth parity checks. Before B5, compare with the latest deployed release, including the frontend assets. [Rollout evidence](2026-12-02-launch-media-polish.md).

**#16–17 synth fixture and feature flags** are merged and released. `<pre-purge commit>` included the partition-literal batch, and `<pre-purge commit>` recorded its deployment. CloudFormation stored the new literal ARN expressions and reported only two site asset updates. The current flag inventory is decided and has no remaining deployment batch. Preserve the fixture guard, the strict release synth and the recorded flag decisions. [Rollout evidence](2026-12-02-synth-fixture-and-feature-flags.md#part-b-evidence-2026-12-03-recorded-by-the-orchestrator).

**#9 per-component CI/CD (future OIDC roles in the toolkit):** new roles must keep the split (a prepare-like CD role never executes, and approval is the `prod` environment). Their policies reference `${DistributionId}`, never `*`: frontend CD's `cloudfront:CreateInvalidation` gets the narrowed ARN for free. `AssumeRoleWithWebIdentity` is a different action, so the `sts:ExternalId` trust condition doesn't apply to it. If GitHub's token passes session tags, those trust policies need `sts:TagSession` too. Each #9 toolkit deploy keeps `BOOTSTRAP_VERSION` and `BootstrapVariant`, and goes through G2-style review.

**#15 dependency updates:** a Renovate bump of `aws-cdk` fails Task 5's version-pin test whenever the standard template version changes. That is deliberate: repeat the Task 5 adoption table for the new versions.

## Repo facts that differ from the roadmap or the task brief

- `backend/swc.config.mjs` matches a search for "legacy" only because of `legacyDecorator: true`, an SWC decorator option. It isn't migration code and stays.
- #13 also covers `StaticSiteProps.signedOrigin` and its conditional guard, request policy and web ACL (`static-site.ts`), the `HttpOrigin`/`ApiEndpoint` output path (`portfolio-stack.ts`), and the `PORTFOLIO_ORIGIN_STAGE` env pass-through in both synth tasks and `.env.example`.
- #12: the pinned CLI's standard template is **version 34**, not 21. The `< 21` threshold belongs to the CLI notice, not to the version to publish.
- #11 needs no template change to narrow. The IDs are already parameters; only the guard (Task 4) is code.
- The toolkit update snippets in `infra/bootstrap/README.md` and the root README leave out `--profile admin` and execute without a review step. Task 5 fixes both.
- ROADMAP #1 ("Deploy the contact Lambda fix") is still 🔜, but the SES plan's Part B release (2026-12-01/02) ran on a `main` that already contained `<pre-purge commit> fix lambda`, and its B5 verified delivery. #1 is probably done. Confirm and update it separately.
