# Operational Alarms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Email the owner when the contact service, the site or SES delivery breaks, so a failure
like the 502 that only a manual smoke test caught gets noticed within minutes (roadmap #10).

**Architecture:** A new `OperationalAlarms` construct owns one SNS topic (`<stack>-alarms`). The
topic has an email subscription to the existing `OwnerEmail` parameter. CloudWatch alarms on that
topic watch Lambda errors and throttles, a log metric filter for caught SES send failures, the
CloudFront 5xx rate, WAF blocked requests, and SES bounces/complaints. The bounce and complaint
counts come from a CloudWatch event destination on the stack-owned configuration set. Explicit
`<stack>-` names scope the alarm and topic grants in the `PortfolioToolkit` execution policy. The
metric filter and SES event destination use grants scoped to their log group and configuration set.

**Tech Stack:** AWS CDK (`aws-cdk-lib` ^2.270: `aws-cloudwatch`, `aws-cloudwatch-actions`,
`aws-sns`, `aws-sns-subscriptions`, `aws-logs`, `aws-ses`), Vitest + `aws-cdk-lib/assertions`, and
`node:test` for the toolkit policy.

**Spec:** [ROADMAP.md › P3 #10](../../../ROADMAP.md) ("Alarms → SNS email: Lambda errors,
CloudFront 5xx rate, WAF block spikes, SES bounces and complaints"). The design decisions below
complete that spec.

## Design decisions

| Decision             | Choice                                                                                                                                                             | Why                                                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recipient            | Reuse the `OwnerEmail` stack parameter                                                                                                                             | No new parameter or toolkit input. The owner already receives contact mail.                                                                                                      |
| Topic encryption     | None (SSE off), `enforceSSL: true`                                                                                                                                 | CloudWatch can't publish to a topic encrypted with the AWS-managed `alias/aws/sns` key. A customer key costs $1/month to protect alarm names and states, which aren't sensitive. |
| Topic policy         | `enforceSSL` statement plus an explicit `cloudwatch.amazonaws.com` `sns:Publish` allow, conditioned on `aws:SourceAccount` and `aws:SourceArn` = `alarm:<stack>-*` | An `AWS::SNS::TopicPolicy` replaces the default policy. Granting the publisher explicitly avoids depending on undocumented same-account behavior.                                |
| SES signal           | Configuration-set CloudWatch event destination, events `SEND`, `BOUNCE`, `COMPLAINT`                                                                               | `BOUNCE`/`COMPLAINT` are the spec. `SEND` gives a live check that the destination works (B5). No IAM role is needed.                                                             |
| Caught send failures | Metric filter on the contact log group for `Owner notification failed`                                                                                             | `ContactService` catches SES errors and still returns 2xx (`backend/apps/contact/src/contact.service.ts:52`), so Lambda `Errors` never sees them.                                |
| Missing data         | `NOT_BREACHING` on every alarm                                                                                                                                     | Traffic and error metrics can be sparse. Verify the source dimensions and signal separately from alarm state.                                                                    |
| Recovery mail        | OK actions on every alarm                                                                                                                                          | The owner learns when an incident ends without checking the console.                                                                                                             |
| Cost                 | 7 standard metric alarms and up to 4 custom metric time series                                                                                                     | Charges depend on total account usage. [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/)                                                                          |

## Plan status (2026-12-02 review)

Reviewed after the authoring session crashed. The plan was committed complete (`<pre-purge commit>`), and no
task had started. Verified against the code:

- Infra baseline is 28 tests and tools baseline is 35. `aws-cdk-lib` 2.278 has
  `metric5xxErrorRate`, `Topic.enforceSSL` and `EventDestination.cloudWatchDimensions`.
- The web ACL's visibility metric is named `ContactWebAcl`. The deployed CloudWatch aggregate uses
  the ACL's physical name. The `contact.service.ts:52` log line is current.
- `ses:configuration-set` is the documented auto-tag dimension for a message-tag source.

Changes from the review:

- Task 3 adds the subscription-ARN resource (`:*`).
- Task 2's formatting is fixed, with a note for #13.
- Task 4 no longer merges.

PR #4 merged the [security release closeout](2026-12-01-security-audit-remediation.md#close-out-evidence-2026-12-02).
It verified the active Lambda, stack-owned configuration set, contact delivery, attached WAF and
open publication. The 28 infrastructure tests and 35 tooling tests passed on the merged baseline.
Task 1 is committed as `<pre-purge commit>`. The two new infrastructure tests failed for the missing resources
before implementation. The full `pnpm check` then passed with synthetic CI settings. The operator
completed Task 0. The WAF alarm uses the same planned whole-ACL signal, with the observed dimensions.
The available permissions scope to the named resources. Re-review if rollout produces evidence that
an account-wide read, an additional role grant, or a different signal is required.

Task 2 is committed as `<pre-purge commit>` and Task 3 as `<pre-purge commit>`. The full local gate passed with 37
infrastructure and 42 tooling tests. Local synthesis compared with the saved closeout template
found exactly the 12 planned resource additions and no existing logical resources removed or
retyped. The toolkit template preserves all prior resources and adds the scoped managed policy.
Live change-set and delivery verification remain in Part B.

## Global Constraints

- Explicit physical names start with `${Stack.of(this).stackName}-`: topic `<stack>-alarms`, alarms `<stack>-contact-errors`, `<stack>-contact-throttles`, `<stack>-owner-notification-failures`, `<stack>-site-5xx-rate`, `<stack>-waf-blocks`, `<stack>-ses-bounces`, `<stack>-ses-complaints`, log filter `<stack>-owner-notification-failures`, and SES event destination `<stack>-mail-metrics`. Keep the SES suffix within the existing configuration set's 64-character name budget.
- The custom metric namespace is `Portfolio/<stack>`, and the metric filter's metric name is `OwnerNotificationFailures` (value `1`, default none).
- The SES event destination's dimension is `ses:configuration-set`, with source `MESSAGE_TAG` and default value = the configuration set name.
- Thresholds (all periods 5 minutes): Lambda `Errors` ≥ 1; `Throttles` ≥ 1; `OwnerNotificationFailures` ≥ 1; CloudFront `5xxErrorRate` (Average) ≥ 5 for 2 of 2 periods; WAF `BlockedRequests` ≥ 100; SES `Bounce` ≥ 1; SES `Complaint` ≥ 1. All other alarms evaluate 1 of 1 periods.
- The workload permissions boundary doesn't change. No new resource creates an IAM role.
- The toolkit execution policy adds no `*` action and no `Resource: "*"` beyond what a CloudFormation handler requires for a `list`/describe call. Each such exception gets its own Sid and a test.
- Toolkit changes deploy **before** the stack release (Part B order). A stack release prepared against the old toolkit fails at execute.

## Review Focus

1. **The CloudWatch → SNS publish is actually allowed.** If the topic policy omits CloudWatch, alarms fire silently, which defeats the feature. Task 2 asserts the statement, and B5 proves it with `set-alarm-state`.
2. **The alarm subscription must remain active.** B5 uses the email token in a signed `ConfirmSubscription` request with `AuthenticateOnUnsubscribe=true`. It checks the exact returned subscription so an anonymous unsubscribe from a forwarded email cannot remove delivery.
3. **The WAF metric dimensions don't match what AWS emits.** A dimension mismatch can leave the alarm `OK` under `NOT_BREACHING`. Task 0 checks the published metric dimensions, Task 2 pins the aggregate in a test, and B5 compares the deployed alarm dimensions with the evidence.
4. **The SES dimension doesn't match.** Same failure mode as the WAF metrics. The B5 test message must produce a `Send` datapoint under the exact dimension the alarms use.
5. **The validation stack (`PortfolioSecurityValidationStack`) gets the same names.** Names come from `stackName`, never a literal. Task 2 synthesizes the stack under a second id and asserts the prefix.

---

## Task 0 (operator, read-only) — CloudFormation schemas and WAF dimensions

Run both blocks in Git Bash with the `admin` profile. `node.exe` reads the pipes directly on Windows,
including when the shell aliases `node` to `winpty node.exe`. Share only the printed action lists and
dimension summaries. The commands exclude account IDs, resource ARNs and email addresses.

- [x] **Step 1: Read CloudFormation handler permissions** for each new resource type in `us-east-1`.

```sh
(
  set -o pipefail
  for type in AWS::SNS::Topic AWS::SNS::Subscription AWS::SNS::TopicPolicy AWS::CloudWatch::Alarm \
              AWS::Logs::MetricFilter AWS::SES::ConfigurationSetEventDestination; do
    printf '\n%s\n' "$type"
    aws cloudformation describe-type --type RESOURCE --type-name "$type" --region us-east-1 \
      --profile admin --no-cli-pager --query Schema --output json \
      | node.exe -e '
        const schema = JSON.parse(JSON.parse(require("node:fs").readFileSync(0, "utf8")));
        for (const handler of ["create", "read", "update", "delete"]) {
          const permissions = schema.handlers[handler]?.permissions;
          console.log(handler, permissions ? JSON.stringify(permissions.toSorted()) : "absent");
        }
      ' || exit 1
  done
)
```

Task 3 uses the create, read, update and delete handler permissions. A list API called by one of
those handlers still counts. [CloudFormation `describe-type`](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-type.html)

Observed handler grants are reflected in the exact action lists in `infra/bootstrap/policy.test.mjs`.
The SNS topic/subscription schemas also list `iam:GetRole` and `iam:PassRole`, and the SES destination
schema lists `iam:PassRole`. Those cover role-bearing configurations such as SNS delivery status
logging, Firehose subscriptions and SES Firehose destinations. The synthesized email subscription
and SES CloudWatch destination use no role. The SES schema also lists the legacy
`ses:DescribeConfigurationSet` read. The existing set statement already contains that action;
the v2 event destination permission `ses:GetConfigurationSetEventDestinations` is scoped to the
contact set. If rollout actually invokes the legacy read and fails, return for review before
widening the scope. [SNS topic logging](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-sns-topic.html#cfn-sns-topic-deliverystatuslogging) · [SNS subscriptions](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-sns-subscription.html#cfn-sns-subscription-subscriptionrolearn) · [SES v2 authorization](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sesv2.html)

- [x] **Step 2: Identify live WAF metric dimensions** for the contact ACL.

```sh
(
  set -o pipefail
  for metric in BlockedRequests AllowedRequests; do
    for acl in ContactWebAcl PortfolioStack-contact; do
      printf '\n%s WebACL=%s\n' "$metric" "$acl"
      aws cloudwatch list-metrics --namespace AWS/WAFV2 --metric-name "$metric" \
        --dimensions "Name=WebACL,Value=$acl" --region us-east-1 --profile admin \
        --no-cli-pager --query 'Metrics[].Dimensions' --output json \
        | node.exe -e '
          const dimensions = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
          const rows = dimensions.filter(row => row.some(({ Name }) => Name === "Rule"));
          const knownValues = new Set(["ContactWebAcl", "PortfolioStack-contact", "ALL",
            "Default_Action", "ContactRateIP", "ContactRateCONSTANT"]);
          const summary = rows.map(row => JSON.stringify(Object.fromEntries(row
            .toSorted((left, right) => left.Name.localeCompare(right.Name))
            .map(({ Name, Value }) => [Name, knownValues.has(Value) ? Value : "<redacted>"]))));
          console.log([...new Set(summary)].sort().join("\n") || "(no WebACL/Rule rows)");
        ' || exit 1
    done
  done
)
```

The operator observed no `BlockedRequests` rows for either candidate. `AllowedRequests` returned
`WebACL: PortfolioStack-contact` with `Rule: ALL` and a separate `Rule: ContactWebAcl` row. Both
had no `Region` dimension. The query for `WebACL: ContactWebAcl` returned no allowed rows. The
alarm uses the observed `Rule: ALL` aggregate with the physical ACL name. AWS only reports
`BlockedRequests` for nonzero counts, so the allowed series corroborates the dimension shape.
No blocked datapoint was observed. [AWS WAF dimensions](https://docs.aws.amazon.com/waf/latest/developerguide/waf-metrics.html) · [CloudWatch `list-metrics`](https://docs.aws.amazon.com/cli/latest/reference/cloudwatch/list-metrics.html)

---

## Task 1: `ContactService` publishes the failure signals

**Files:**

- Modify: `infra/lib/constructs/contact-service.ts`
- Test: `infra/test/portfolio-stack.test.ts` (new `describe('contact signals')` block)

**Interfaces:**

- Produces on `ContactService`: `readonly ownerEmail: string` (the `OwnerEmail` parameter value), `readonly mailConfigurationSetName: string`, and `readonly ownerNotificationFailures: cloudwatch.Metric` (namespace `Portfolio/<stack>`, name `OwnerNotificationFailures`, statistic `Sum`, period 5 min).

- [x] **Step 1: Write failing tests**

- `it('counts caught owner-notification failures from the contact log')`: exactly one `AWS::Logs::MetricFilter`. `FilterName` is `TestStack-owner-notification-failures`, `FilterPattern` is `'"Owner notification failed"'`, `LogGroupName` refs the contact log group used by the function, and `MetricTransformations` = `[{ MetricNamespace: 'Portfolio/TestStack', MetricName: 'OwnerNotificationFailures', MetricValue: '1' }]`.
- `it('publishes bounces and complaints from the contact configuration set to CloudWatch')`: one `AWS::SES::ConfigurationSetEventDestination` with `ConfigurationSetName` = the set's ref, `EventDestination.Name` = `TestStack-mail-metrics` and `MatchingEventTypes` (sorted) = `['bounce', 'complaint', 'send']`. `Enabled` is `true`, and `CloudWatchDestination.DimensionConfigurations` = `[{ DimensionName: 'ses:configuration-set', DimensionValueSource: 'messageTag', DefaultDimensionValue: 'TestStack-contact-mail' }]`.

- [x] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra test`
Expected: the two new tests fail; the 28 existing ones pass.

- [x] **Step 3: Implement** in `contact-service.ts`

Keep a reference to the `LogGroup` under the same construct ID. Call `logGroup.addMetricFilter('OwnerNotificationFailures', …)` with `FilterPattern.literal('"Owner notification failed"')`, and obtain the public metric with `filter.metric({ statistic: 'Sum', period: Duration.minutes(5) })`. Use `mailConfig.addEventDestination('Metrics', { destination: EventDestination.cloudWatchDimensions([...]), events: [EmailSendingEvent.SEND, EmailSendingEvent.BOUNCE, EmailSendingEvent.COMPLAINT] })`. Retain the literal configuration set name for the CloudWatch dimension and use the existing set reference for the Lambda environment, sending grant and destination. Expose `ownerEmail` from `mailbox('Owner')`. Comment on the filter because the service catches SES errors and still returns 2xx.

- [x] **Step 4: Run them and see them pass**

Run: `pnpm --filter @portfolio/infra test`
Expected: 30 passed.

- [x] **Step 5: Commit**

```bash
git add infra/lib/constructs/contact-service.ts infra/test/portfolio-stack.test.ts
git commit -m "feat(infra): publish contact send failures, bounces and complaints as metrics"
```

---

## Task 2: `OperationalAlarms` construct, wired into the stack

**Files:**

- Create: `infra/lib/constructs/operational-alarms.ts`
- Create: `infra/test/support.ts` (move `config` and `fakeBuilds()` out of `portfolio-stack.test.ts` unchanged; that file imports them)
- Create: `infra/test/operational-alarms.test.ts`
- Modify: `infra/lib/portfolio-stack.ts` (construct after `site`, before the outputs; new `AlarmTopicArn` output)
- Modify: `infra/lib/constructs/static-site.ts` (expose `readonly webAcl?: CfnWebACL` and reuse it for the distribution association.)

**Interfaces:**

- Consumes (Task 1): `contact.fn`, `contact.ownerEmail`, `contact.mailConfigurationSetName`, `contact.ownerNotificationFailures`.
- Produces:

```ts
export interface OperationalAlarmsProps {
  contactFunction: lambda.IFunction;
  ownerNotificationFailures: cloudwatch.IMetric;
  distribution: cloudfront.IDistribution;
  /** undefined on the legacy origin stage (no web ACL), so the WAF alarm is omitted */
  webAclName?: string;
  mailConfigurationSetName: string;
  notificationEmail: string;
}
export class OperationalAlarms extends Construct {
  readonly topic: sns.Topic;
}
```

- [x] **Step 1: Write failing tests** in `operational-alarms.test.ts` (synthesize `PortfolioStack` from `support.ts`)

- `it('creates one SSL-only alarm topic with an email subscription to the owner')`: one `AWS::SNS::Topic` named `TestStack-alarms` with no `KmsMasterKeyId`. One `AWS::SNS::Subscription`, `Protocol: 'email'`, `Endpoint: { Ref: 'OwnerEmail' }`.
- `it('lets only this stack's CloudWatch alarms publish to the topic')`: the `AWS::SNS::TopicPolicy` has a statement with `Principal: { Service: 'cloudwatch.amazonaws.com' }`, `Action: 'sns:Publish'`, `Condition.StringEquals['aws:SourceAccount']` = the account, and `Condition.ArnLike['aws:SourceArn']` ending `:alarm:TestStack-*`. It also has the `aws:SecureTransport` deny.
- `it('defines the seven alarms with the agreed names and thresholds')`: a table-driven test over the seven names in Global Constraints. For each, assert `MetricName`, `Namespace`, `Statistic` (`Average` for CloudFront and `Sum` for event counts), `Threshold`, `EvaluationPeriods`, `DatapointsToAlarm`, `Period: 300`, `ComparisonOperator: 'GreaterThanOrEqualToThreshold'` and `TreatMissingData: 'notBreaching'`. `AlarmActions` and `OKActions` each equal `[{ Ref: <topic logical id> }]`.
- The site alarm's dimensions are `DistributionId` (ref) and `Region: 'Global'`. The WAF alarm uses `WebACL: 'TestStack-contact'` and `Rule: 'ALL'` with no `Region`, matching the aggregate shape from Task 0.
- `it('watches SES events under the configuration-set dimension')`: the bounce and complaint alarms use namespace `AWS/SES`, metric `Bounce`/`Complaint`, and dimension `ses:configuration-set` = `TestStack-contact-mail`.
- `it('prefixes every name with the stack name')`: synthesize again with id `PortfolioSecurityValidationStack`. Every alarm name and the topic name start with `PortfolioSecurityValidationStack-`.
- `it('omits the WAF alarm without a web ACL')`: with `originStage: 'legacy'`, there are six alarms and none ends in `-waf-blocks`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra test`
Expected: the seven new assertions fail for missing alarms and topic, and the existing tests pass after the `support.ts` move.

- [x] **Step 3: Implement `OperationalAlarms`**

Use ``new sns.Topic(this, 'Topic', { topicName: `${stackName}-alarms`, enforceSSL: true })``, then
`topic.addToResourcePolicy(...)` for the CloudWatch grant and
`topic.addSubscription(new EmailSubscription(props.notificationEmail))`. Build each alarm through
one private helper `addAlarm(name, metric, threshold, evaluationPeriods)` that applies the shared
settings and adds `SnsAction` to both alarm and OK actions. Use `fn.metricErrors()`, `fn.metricThrottles()`,
and plain `cloudwatch.Metric` for CloudFront, WAF and SES. Define the CloudFront dimensions
explicitly because CDK 2.278's convenience metric omits `Region`. In `PortfolioStack`, pass
`site.webAcl?.name` and add the `AlarmTopicArn` output. [CloudFront metrics](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/programming-cloudwatch-metrics.html)

`webAclName?` and the "omits the WAF alarm" test exist only for the `legacy` origin stage.
ROADMAP #13 deletes that stage, and it should delete them along with it.

- [x] **Step 4: Run the infra tests and synth**

Run: `pnpm --filter @portfolio/infra test && HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm synth`
Expected: all infra tests pass, and synth succeeds.

- [x] **Step 5: Commit** (`<pre-purge commit>`).

```bash
git add infra/lib infra/test
git commit -m "feat(infra): email the owner on contact, site, WAF and SES alarms"
```

---

## Task 3: `PortfolioToolkit` allows the new resources

**Files:**

- Create: `infra/bootstrap/portfolio-alarms-policy.json` (four grants used only to provision the alarms and their signals)
- Modify: `infra/bootstrap/toolkit.mjs` (attach `AlarmProvisioningPolicy` to the existing `CloudFormationExecutionRole`)
- Modify: `infra/bootstrap/README.md` (document the resources covered by the execution policy)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Consumes: the Global Constraints names, and the Task 0 Step 1 handler permissions.

Keep the existing application inline policy intact. With the alarm grants added there, a resolved
validation policy was 10,192 characters with short example addresses, close to IAM's 10,240-character
aggregate inline role limit. The new customer-managed policy has a separate 6,144-character limit.
CloudFormation attaches it only to the existing execution role using its `Roles` property.
[IAM policy quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html)

- [x] **Step 1: Write failing tests** in `policy.test.mjs`, one per grant, in the existing `ContactConfigurationSet` style. Each asserts the exact sorted applicable actions from Task 0 and the exact `Fn::Sub` resources.

- `AlarmTopic`: SNS topic/subscription/topic-policy actions on exactly two resources, `arn:${AWS::Partition}:sns:${AWS::Region}:${AWS::AccountId}:${AppStackName}-alarms` and the same ARN followed by `:*`. The second resource is needed because `sns:Unsubscribe`, `sns:GetSubscriptionAttributes` and `sns:SetSubscriptionAttributes` are authorized against the subscription ARN (`<topic arn>:<uuid>`). Without it, a stack update or delete that touches the subscription fails at execute. Every SNS action supports the `topic` resource type (Service Authorization Reference, checked 2026-12-02), so this Sid needs no `Resource: "*"`.
- `OperationalAlarms`: exact CloudWatch metric alarm and tag actions from the Task 0 handlers on `arn:${AWS::Partition}:cloudwatch:${AWS::Region}:${AWS::AccountId}:alarm:${AppStackName}-*`.
- `ContactConfigurationSetEvents`: the four new SES v2 event-destination handler actions authorized on the existing `configuration-set/${AppStackName}-contact-mail` ARN. Reuse existing configuration set permissions. The CloudWatch-only path passes no role. Update the configuration-set isolation assertion to permit this Sid while pinning its action list and resource.
- `ContactMetricFilters`: the three metric-filter actions from Task 0 on the same log-group ARN patterns as `ContactLogs`.
- `cloudwatch:DescribeAlarms` supports alarm ARNs for metric alarms, and `logs:DescribeMetricFilters` supports its log group ARN. No new account-wide grants are indicated. Return for review if a required action or role grant exceeds scope. [CloudWatch actions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudwatch.html) · [CloudWatch Logs actions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_logs.html) · [SES v2 actions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sesv2.html)
- The workload boundary contains no permissions for provisioning the alarms or their signals. The execution role's existing role passing remains limited to Lambda.
- Check the exact managed-policy attachment and verify its compact, resolved validation document fits the policy limit.

- [x] **Step 2: Run them and see them fail**

Run: `pnpm test:tools`
Expected: the four grant tests fail on the missing permissions. The attachment and size tests also fail before the managed policy exists.

- [x] **Step 3: Implement** the policy, attachment and toolkit README.

- [x] **Step 4: Run the full gate**

Run: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`
Expected: lint, format, tool tests, typecheck, tests, build and synth all pass.

- [x] **Step 5: Commit** (`<pre-purge commit>`).

```bash
git add infra/bootstrap
git commit -m "feat(toolkit): grant scoped alarm provisioning permissions"
```

---

## Task 4: Runbook, roadmap, review and merge

**Files:**

- Modify: `README.md` (new `### Alarms` section after `### Contact retention`)
- Modify: `ROADMAP.md` (#10 → 🔜 until B5 passes, then ✅. Also update the Phase 2 alarms line.)

- [x] **Step 1: README › Alarms.** Describe the seven signals, first troubleshooting checks, signed SNS confirmation and owner-authorized unsubscribe, how to trigger a test notification and how to change the recipient. Mark the release pending in ROADMAP #10 and the Phase 2 list.
- [x] **Step 2:** Run `pnpm format:check` and commit the runbook and rollout records.
- [x] **Step 3:** Complete a whole-branch review (superpowers:requesting-code-review) and address the runbook and release-record findings.
- [ ] **Step 4:** Push the branch, open a PR to `main`, and wait for CI to pass. The owner reviews and merges; the agent never merges. Releases build only from `main`.

---

## Part B — Rollout, in order (operator runs, results pasted back)

The SES plan's Part B is the template. Run its B0–B4 steps with these differences:

- **B0:** Confirm the currently active contact Lambda uses the TLS-required stack configuration set and that the verified one-owner-email smoke still describes the active release. PR #4 records that evidence for the 2026-12-02 release. Read `FreezeAssets` from the live toolkit again at rollout. If it is `true`, reconcile the active release/freeze state before preparing. [Release closeout](2026-12-01-security-audit-remediation.md#close-out-evidence-2026-12-02)
- **B1:** Redeploy `PortfolioToolkit` from up-to-date `main` before preparing the application release. Expect the toolkit change set to add `AlarmProvisioningPolicy`. After the update, use `aws iam list-attached-role-policies` to check that the CloudFormation execution role has `portfolio-<qualifier>-alarms-<region>` attached. Inspect the active version with `get-policy` and `get-policy-version` and confirm its four scoped statements match the reviewed policy.
- **B2–B4:** Build, prepare, freeze/verify and execute as in [README › Releasing](../../../README.md#releasing). Expect these feature additions: `AWS::SNS::Topic`, `AWS::SNS::TopicPolicy`, `AWS::SNS::Subscription`, 7 × `AWS::CloudWatch::Alarm`, `AWS::Logs::MetricFilter` and `AWS::SES::ConfigurationSetEventDestination`. Investigate unexpected changes, and stop for any removal or replacement, including conditional replacement. If execution reports `is not authorized to perform …`, identify the exact action and resource and cover the scoped correction with a test. Reconcile the failed change set and any rollback before reopening publication. Repeat B1, prepare a fresh change set, and freeze and verify publication assets again before execution.
- **Rollback order:** Keep `AlarmProvisioningPolicy` attached through application rollback. Remove the toolkit grant only after CloudFormation confirms all application alarm resources have been removed and the application stack is stable.
- [x] **B5: Verify**
  - Follow the signed confirmation procedure in [README › Alarms](../../../README.md#alarms). Use the token locally from the owner email without opening the confirmation URL. Confirm with `aws sns confirm-subscription --authenticate-on-unsubscribe true` using `admin` in `us-east-1`. Check the exact returned subscription ARN for `ConfirmationWasAuthenticated: "true"` and `PendingConfirmation: "false"` or absent. The confirmation attribute verifies request authentication. The signed request with the flag sets unsubscribe protection. Share only the status fields. A pending or unauthenticated result blocks B5.
  - With `<stack>-contact-errors` in `OK`, use `set-alarm-state` (README › Alarms) and confirm one ALARM email. Wait for the actual metric evaluation to restore `OK` and confirm the recovery email. Use alarm history if the transition is too quick to see. Investigate genuine alarms before running the test. [CloudWatch `SetAlarmState`](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_SetAlarmState.html)
  - Record the UTC start time, send one synthetic message through the live form and confirm the owner receives it. Use `get-metric-statistics` in `us-east-1` with namespace `AWS/SES`, metric `Send`, the exact dimension `Name=ses:configuration-set,Value=<stack>-contact-mail`, and `--start-time <smoke-start-utc> --end-time <current-utc> --period 60 --statistics Sum --query 'Datapoints[].[Timestamp,Sum]'`. Wait for a nonzero `Sum` datapoint in the smoke window. [CloudWatch `get-metric-statistics`](https://docs.aws.amazon.com/cli/latest/reference/cloudwatch/get-metric-statistics.html)
  - Use `describe-alarms --alarm-name-prefix <stack>- --query 'MetricAlarms[].[AlarmName,StateValue,Namespace,MetricName,Dimensions]'` with the `admin` profile and `us-east-1`. Confirm all seven alarm configurations, compare the WAF alarm with Task 0, and investigate unexpected states after evaluation. `OK` alone does not prove a sparse metric exists. Record the results in the PR.
  - Reopen publication (`FreezeAssets=false`), as in the SES plan B5.
- [x] **B6:** Record the deployed commit and change-set ARN in this plan with the account ID masked as `<account>`. Mark ROADMAP #10 ✅.

### Rollout evidence (2026-12-03)

- Production run `47161780758` built commit `<pre-purge commit>` with assembly SHA-256 `4121cb2ae8e76c18ae0ff758a1b5974e06ed4d4948ccd92fd15450a913c87536`.
- Deployed change set `arn:aws:cloudformation:us-east-1:<account>:changeSet/portfolio-<pre-purge commit>-47161780758-db66db8f/6ebce61a-98b3-4b5c-9590-492dba078e59`.
- The toolkit attached `AlarmProvisioningPolicy` to the CloudFormation execution role. All four live policy statements matched the reviewed template.
- The application change set added the 12 expected resources. The only conditional replacement was on `CDKMetadata`, where only `Analytics` changed. Every other existing resource definition matched the live template. Verification matched six frozen objects and six change-set asset references. `PortfolioStack` reached `UPDATE_COMPLETE` on the reviewed change set.
- The signed SNS confirmation used `AuthenticateOnUnsubscribe=true`. SNS reported `ConfirmationWasAuthenticated=true` and `PendingConfirmation=false`. The `contact-errors` test delivered one `ALARM` email and one `OK` recovery email.
- One contact-form submission produced one owner notification. `AWS/SES` recorded `Send=1` at `2026-12-03T17:44:00Z` with `ses:configuration-set=PortfolioStack-contact-mail`. All seven alarms reported `OK` with the expected metrics and dimensions, including WAF `Rule=ALL` and `WebACL=PortfolioStack-contact`.
- `PortfolioToolkit` reached `UPDATE_COMPLETE` with `FreezeAssets=false` after the live checks.
