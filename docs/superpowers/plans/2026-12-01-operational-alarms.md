# Operational Alarms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Email the owner when the contact service, the site or SES delivery breaks, so a failure
like the 502 that only a manual smoke test caught gets noticed within minutes (roadmap #10).

**Architecture:** A new `OperationalAlarms` construct owns one SNS topic (`<stack>-alarms`). The
topic has an email subscription to the existing `OwnerEmail` parameter. CloudWatch alarms on that
topic watch Lambda errors and throttles, a log metric filter for caught SES send failures, the
CloudFront 5xx rate, WAF blocked requests, and SES bounces/complaints. The bounce and complaint
counts come from a CloudWatch event destination on the stack-owned configuration set. Every new
resource has an explicit `<stack>-` name, so `PortfolioToolkit`'s execution policy can scope it
like the existing resources.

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
| Missing data         | `NOT_BREACHING` on every alarm                                                                                                                                     | Traffic is sparse, and missing data means nothing happened.                                                                                                                      |
| Recovery mail        | OK actions on every alarm                                                                                                                                          | The owner learns when an incident ends without checking the console.                                                                                                             |
| Cost                 | 7 standard alarms (inside the 10-alarm free tier); SES and metric-filter custom metrics are a few cents per month                                                  |                                                                                                                                                                                  |

## Plan status (2026-12-02 review)

Reviewed after the authoring session crashed. The plan was committed complete (`<pre-purge commit>`), and no
task had started. Verified against the code:

- Infra baseline is 28 tests and tools baseline is 35. `aws-cdk-lib` 2.278 has
  `metric5xxErrorRate`, `Topic.enforceSSL` and `EventDestination.cloudWatchDimensions`.
- `ContactWebAcl` is the web ACL's metric name, and the `contact.service.ts:52` log line is current.
- `ses:configuration-set` is the documented auto-tag dimension for a message-tag source.

Changes from the review:

- Task 3 adds the subscription-ARN resource (`:*`).
- Task 2's formatting is fixed, with a note for #13.
- Task 4 no longer merges.

**Next action:** the operator runs Task 0 and pastes the output back. Tasks 2 and 3 depend on it.

## Global Constraints

- Every new physical name starts with `${Stack.of(this).stackName}-`: topic `<stack>-alarms`, and alarms `<stack>-contact-errors`, `<stack>-contact-throttles`, `<stack>-owner-notification-failures`, `<stack>-site-5xx-rate`, `<stack>-waf-blocks`, `<stack>-ses-bounces`, `<stack>-ses-complaints`.
- The custom metric namespace is `Portfolio/<stack>`, and the metric filter's metric name is `OwnerNotificationFailures` (value `1`, default none).
- The SES event destination's dimension is `ses:configuration-set`, with source `MESSAGE_TAG` and default value = the configuration set name.
- Thresholds (all periods 5 minutes): Lambda `Errors` ≥ 1; `Throttles` ≥ 1; `OwnerNotificationFailures` ≥ 1; CloudFront `5xxErrorRate` (Average) ≥ 5 for 2 of 2 periods; WAF `BlockedRequests` ≥ 100; SES `Bounce` ≥ 1; SES `Complaint` ≥ 1. All other alarms evaluate 1 of 1 periods.
- The workload permissions boundary doesn't change. No new resource creates an IAM role.
- The toolkit execution policy adds no `*` action and no `Resource: "*"` beyond what a CloudFormation handler requires for a `list`/describe call. Each such exception gets its own Sid and a test.
- Toolkit changes deploy **before** the stack release (Part B order). A stack release prepared against the old toolkit fails at execute.

## Review Focus

1. **The CloudWatch → SNS publish is actually allowed.** If the topic policy omits CloudWatch, alarms fire silently, which defeats the feature. Task 2 asserts the statement, and B5 proves it with `set-alarm-state`.
2. **The subscription stays unconfirmed.** SNS drops everything until the owner clicks the confirmation link. B5 checks `PendingConfirmation` is `false`, and the README says so.
3. **The WAF metric dimensions don't match what AWS emits.** The alarm then sits in `INSUFFICIENT_DATA`, which looks the same as `OK` under `NOT_BREACHING`. Task 0 confirms the real dimensions, Task 2 pins them in a test, and B5 checks the alarm state.
4. **The SES dimension doesn't match.** Same failure mode as the WAF metrics. The B5 test message must produce a `Send` datapoint under the exact dimension the alarms use.
5. **The validation stack (`PortfolioSecurityValidationStack`) gets the same names.** Names come from `stackName`, never a literal. Task 2 synthesizes the stack under a second id and asserts the prefix.

---

## Task 0 (operator, YOU run, read-only): facts the code depends on

- [ ] **Step 1: CloudFormation handler permissions** for each new resource type (admin profile, us-east-1):

```sh
for t in AWS::SNS::Topic AWS::SNS::Subscription AWS::SNS::TopicPolicy AWS::CloudWatch::Alarm \
         AWS::Logs::MetricFilter AWS::SES::ConfigurationSetEventDestination; do
  echo "== $t"
  aws cloudformation describe-type --type RESOURCE --type-name "$t" --region us-east-1 \
    --profile admin --query Schema --output text \
    | node -e "const s=JSON.parse(require('fs').readFileSync(0));for(const h of ['create','read','update','delete'])console.log(h, JSON.stringify(s.handlers[h]?.permissions))"
done
```

Paste the output back. It's authoritative for Task 3. Leave out `list` handlers, as the SES plan did.

- [ ] **Step 2: Live WAF metric dimensions:**

```sh
aws cloudwatch list-metrics --namespace AWS/WAFV2 --metric-name BlockedRequests \
  --region us-east-1 --profile admin --output json
```

Expected: a `WebACL` dimension (the ACL's `metricName`, `ContactWebAcl`, or its name `PortfolioStack-contact`) and `Rule` = `ALL`, with no `Region`. If no blocks have happened yet, the list is empty. Then use `AllowedRequests` with the same command to read the dimension shape. Paste it back.

---

## Task 1: `ContactService` publishes the failure signals

**Files:**

- Modify: `infra/lib/constructs/contact-service.ts`
- Test: `infra/test/portfolio-stack.test.ts` (new `describe('contact signals')` block)

**Interfaces:**

- Produces on `ContactService`: `readonly ownerEmail: string` (the `OwnerEmail` parameter value), `readonly mailConfigurationSetName: string`, and `readonly ownerNotificationFailures: cloudwatch.Metric` (namespace `Portfolio/<stack>`, name `OwnerNotificationFailures`, statistic `Sum`, period 5 min).

- [ ] **Step 1: Write failing tests**

- `it('counts caught owner-notification failures from the contact log')`: exactly one `AWS::Logs::MetricFilter`. `FilterPattern` is `'"Owner notification failed"'`, `LogGroupName` refs the contact log group, and `MetricTransformations` = `[{ MetricNamespace: 'Portfolio/TestStack', MetricName: 'OwnerNotificationFailures', MetricValue: '1' }]`.
- `it('publishes bounces and complaints from the contact configuration set to CloudWatch')`: one `AWS::SES::ConfigurationSetEventDestination` with `ConfigurationSetName` = the set's ref and `MatchingEventTypes` (sorted) = `['bounce', 'complaint', 'send']`. `Enabled` is `true`, and `CloudWatchDestination.DimensionConfigurations` = `[{ DimensionName: 'ses:configuration-set', DimensionValueSource: 'messageTag', DefaultDimensionValue: 'TestStack-contact-mail' }]`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra test`
Expected: the two new tests fail; the 28 existing ones pass.

- [ ] **Step 3: Implement** in `contact-service.ts`

Keep a reference to the `LogGroup`, then call `logGroup.addMetricFilter('OwnerNotificationFailures', …)` with `FilterPattern.literal('"Owner notification failed"')`. Use `mailConfig.addEventDestination('Metrics', { destination: EventDestination.cloudWatchDimensions([...]), events: [EmailSendingEvent.SEND, EmailSendingEvent.BOUNCE, EmailSendingEvent.COMPLAINT] })`. Return `ownerEmail` from `mailbox('Owner')` as the public field. Comment on the metric filter: the service catches SES errors and still returns 2xx.

- [ ] **Step 4: Run them and see them pass**

Run: `pnpm --filter @portfolio/infra test`
Expected: 30 passed.

- [ ] **Step 5: Commit**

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
- Modify: `infra/lib/constructs/static-site.ts` (export `contactWebAclMetricName = 'ContactWebAcl'`, used by `contactWebAcl()`. Expose `readonly webAcl?: CfnWebACL` on `StaticSite`.)

**Interfaces:**

- Consumes (Task 1): `contact.fn`, `contact.ownerEmail`, `contact.mailConfigurationSetName`, `contact.ownerNotificationFailures`.
- Produces:

```ts
export interface OperationalAlarmsProps {
  contactFunction: lambda.IFunction;
  ownerNotificationFailures: cloudwatch.IMetric;
  distribution: cloudfront.IDistribution;
  /** undefined on the legacy origin stage (no web ACL), so the WAF alarm is omitted */
  webAclMetricName?: string;
  mailConfigurationSetName: string;
  notificationEmail: string;
}
export class OperationalAlarms extends Construct {
  readonly topic: sns.Topic;
  readonly alarms: cloudwatch.Alarm[];
}
```

- [ ] **Step 1: Write failing tests** in `operational-alarms.test.ts` (synthesize `PortfolioStack` from `support.ts`)

- `it('creates one SSL-only alarm topic with an email subscription to the owner')`: one `AWS::SNS::Topic` named `TestStack-alarms` with no `KmsMasterKeyId`. One `AWS::SNS::Subscription`, `Protocol: 'email'`, `Endpoint: { Ref: 'OwnerEmail' }`.
- `it('lets only this stack's CloudWatch alarms publish to the topic')`: the `AWS::SNS::TopicPolicy` has a statement with `Principal: { Service: 'cloudwatch.amazonaws.com' }`, `Action: 'sns:Publish'`, `Condition.StringEquals['aws:SourceAccount']` = the account, and `Condition.ArnLike['aws:SourceArn']` ending `:alarm:TestStack-*`. It also has the `aws:SecureTransport` deny.
- `it('defines the seven alarms with the agreed names and thresholds')`: a table-driven test over the seven names in Global Constraints. For each, assert `MetricName`, `Namespace`, `Threshold`, `EvaluationPeriods`, `DatapointsToAlarm`, `Period: 300`, `ComparisonOperator: 'GreaterThanOrEqualToThreshold'` and `TreatMissingData: 'notBreaching'`. `AlarmActions` and `OKActions` each equal `[{ Ref: <topic logical id> }]`.
- `it('watches CloudFront and WAF metrics with the dimensions AWS emits')`: the site alarm's dimensions are `DistributionId` (ref) and `Region: 'Global'`. The WAF alarm's dimensions are exactly the Task 0 Step 2 shape (e.g. `WebACL: 'ContactWebAcl'`, `Rule: 'ALL'`).
- `it('watches SES events under the configuration-set dimension')`: the bounce and complaint alarms use namespace `AWS/SES`, metric `Bounce`/`Complaint`, and dimension `ses:configuration-set` = `TestStack-contact-mail`.
- `it('prefixes every name with the stack name')`: synthesize again with id `PortfolioSecurityValidationStack`. Every alarm name and the topic name start with `PortfolioSecurityValidationStack-`.
- `it('omits the WAF alarm without a web ACL')`: with `originStage: 'legacy'`, there are six alarms and none ends in `-waf-blocks`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra test`
Expected: the new file fails (missing module); the existing tests still pass after the `support.ts` move.

- [ ] **Step 3: Implement `OperationalAlarms`**

Use ``new sns.Topic(this, 'Topic', { topicName: `${stackName}-alarms`, enforceSSL: true })``, then
`topic.addToResourcePolicy(...)` for the CloudWatch grant and
`topic.addSubscription(new EmailSubscription(props.notificationEmail))`. Build each alarm through
one private helper `alarm(id, name, metric, threshold, periods)` that applies the shared settings
and adds `SnsAction` to both alarm and OK actions. Use `fn.metricErrors()`, `fn.metricThrottles()`,
`distribution.metric5xxErrorRate()` (it sets `Region: Global`), and plain `cloudwatch.Metric` for
WAF and SES. In `PortfolioStack`, pass `site.webAcl ? contactWebAclMetricName : undefined` and add
`new CfnOutput(this, 'AlarmTopicArn', { value: alarms.topic.topicArn })`.

`webAclMetricName?` and the "omits the WAF alarm" test exist only for the `legacy` origin stage.
ROADMAP #13 deletes that stage, and it should delete them along with it.

- [ ] **Step 4: Run the infra tests and synth**

Run: `pnpm --filter @portfolio/infra test && HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm synth`
Expected: all infra tests pass, and synth succeeds.

- [ ] **Step 5: Commit**

```bash
git add infra/lib infra/test
git commit -m "feat(infra): email the owner on contact, site, WAF and SES alarms"
```

---

## Task 3: `PortfolioToolkit` allows the new resources

**Files:**

- Modify: `infra/bootstrap/portfolio-execution-policy.json` (new statements after `ContactConfigurationSet`; extend `ContactLogs`)
- Modify: `infra/bootstrap/README.md:40-42` (name alarms, the topic and the event destination in the "first deployment surfaced" sentence)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Consumes: the Global Constraints names, and the Task 0 Step 1 handler permissions.

- [ ] **Step 1: Write failing tests** in `policy.test.mjs`, one per new statement, in the existing `ContactConfigurationSet` style. Each asserts the exact sorted action union from Task 0, the exact `Fn::Sub` resources, and no `*` in actions:

- `AlarmTopic`: SNS topic/subscription/topic-policy actions on exactly two resources, `arn:${AWS::Partition}:sns:${AWS::Region}:${AWS::AccountId}:${AppStackName}-alarms` and the same ARN followed by `:*`. The second resource is needed because `sns:Unsubscribe`, `sns:GetSubscriptionAttributes` and `sns:SetSubscriptionAttributes` are authorized against the subscription ARN (`<topic arn>:<uuid>`). Without it, a stack update or delete that touches the subscription fails at execute. Every SNS action supports the `topic` resource type (Service Authorization Reference, checked 2026-12-02), so this Sid needs no `Resource: "*"`.
- `OperationalAlarms`: `cloudwatch:*Alarm*`/tag actions on `arn:${AWS::Partition}:cloudwatch:${AWS::Region}:${AWS::AccountId}:alarm:${AppStackName}-*`.
- `ContactConfigurationSetEvents`: `ses:*ConfigurationSetEventDestination*` actions on the existing `configuration-set/${AppStackName}-contact-mail` ARN only. Update the existing "no other statement grants `ses:*ConfigurationSet*`" assertion so it also excludes this Sid.
- `ContactLogs` now also contains the metric-filter actions from Task 0, with the same resources as before.
- Any handler action that needs `Resource: "*"` (e.g. `cloudwatch:DescribeAlarms` if so) goes in its own Sid, with a test that pins that Sid's action list to exactly those actions.
- The workload boundary statements deep-equal their current values (pins "boundary unchanged").

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm test:tools`
Expected: the new tests fail; the 35 existing ones pass.

- [ ] **Step 3: Implement** the statements and the README sentence.

- [ ] **Step 4: Run the full gate**

Run: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`
Expected: lint, format, tool tests, typecheck, tests, build and synth all pass.

- [ ] **Step 5: Commit**

```bash
git add infra/bootstrap
git commit -m "feat(toolkit): allow the stack's alarms, alarm topic and SES event destination"
```

---

## Task 4: Runbook, roadmap, review and merge

**Files:**

- Modify: `README.md` (new `### Alarms` section after `### Contact retention`)
- Modify: `ROADMAP.md` (#10 → 🔜 until B5 passes, then ✅. Also update the Phase 2 alarms line.)

- [ ] **Step 1: README › Alarms.** List what each alarm means and what to check first, the one-time subscription confirmation (the email arrives after the first release that creates the topic), and how to fire a test notification: `aws cloudwatch set-alarm-state --alarm-name <stack>-contact-errors --state-value ALARM --state-reason test`. Also cover how to unsubscribe or change the recipient (update the `OwnerEmail` parameter).
- [ ] **Step 2:** `pnpm format:check`, then commit `docs: describe the operational alarms`.
- [ ] **Step 3:** Request a whole-branch review (superpowers:requesting-code-review) and fix the findings.
- [ ] **Step 4:** Push the branch, open a PR to `main`, and wait for CI to pass. The owner reviews and merges; the agent never merges. Releases build only from `main`.

---

## Part B — Rollout, in order (operator runs, results pasted back)

The SES plan's Part B is the template. Run its B0–B4 steps with these differences:

- **B0:** Toolkit `FreezeAssets` must be `false`. Part B of the SES plan must be finished first: the Lambda fix release (ROADMAP #1) is live, and publication has reopened.
- **B1:** Redeploy `PortfolioToolkit` from up-to-date `main`. Verify the new Sids are in the live `CloudFormationExecutionRole` policy.
- **B2–B4:** Build, prepare, freeze/verify and execute as in [README › Releasing](../../../README.md#releasing). In the change set, expect only additions: `AWS::SNS::Topic`, `AWS::SNS::TopicPolicy`, `AWS::SNS::Subscription`, 7 × `AWS::CloudWatch::Alarm`, `AWS::Logs::MetricFilter` and `AWS::SES::ConfigurationSetEventDestination`. Any `Replacement: True` or removal means stop. An `is not authorized to perform …` failure means a Task 3 action is missing: add it with a test, then repeat B1.
- [ ] **B5: Verify**
  - Confirm the subscription from the owner inbox. Then `aws sns list-subscriptions-by-topic --topic-arn <AlarmTopicArn>` shows a real subscription ARN, not `PendingConfirmation`.
  - `set-alarm-state` on `<stack>-contact-errors` (README › Alarms) delivers one ALARM email. The next evaluation delivers one OK email.
  - Send one message through the live form. Within about 5 minutes, `aws cloudwatch list-metrics --namespace AWS/SES --metric-name Send --dimensions Name=ses:configuration-set,Value=<stack>-contact-mail` returns the metric.
  - `aws cloudwatch describe-alarms --alarm-name-prefix <stack>- --query 'MetricAlarms[].[AlarmName,StateValue]'` shows all alarms in `OK`, or `INSUFFICIENT_DATA` only for metrics with no datapoints yet. Note in the PR which alarms are in each state.
  - Reopen publication (`FreezeAssets=false`), as in the SES plan B5.
- [ ] **B6:** Record the deployed commit and change-set ARN in this plan, and mark ROADMAP #10 ✅.
