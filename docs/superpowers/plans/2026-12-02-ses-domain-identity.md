# SES Domain Identity and Production Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Parts B–E are interactive: the operator runs AWS commands and pastes the output back, and the agent validates it. The agent never runs AWS commands itself.

**Goal:** `PortfolioStack` owns the existing SES domain identity for `iwamototech.ca`. The identity is imported, not recreated, so its DKIM tokens and verification don't change. The stack also owns the three Easy DKIM CNAMEs, the custom MAIL FROM records (MX and SPF TXT) and the DMARC record, all in Route 53. The contact Lambda sends from the address on the domain chosen in Decision 3. Production access is deferred (Decision 5).

**Architecture:** A new `MailDomain` construct is created only when `config.domain` is set. It declares an `AWS::SES::EmailIdentity` for the hosted zone (`Identity.publicHostedZone`) with `DeletionPolicy: Retain`, and every attribute is pinned to the live console identity (Task 0.10). From that, CDK also declares the three DKIM CNAMEs and the `mail.<domain>` MX and SPF TXT records. The construct adds the `_dmarc` TXT record. After a toolkit update, the rollout takes three CloudFormation operations:

1. A manual **IMPORT** change set adds only the identity to the deployed template: no records, no other change (Part B, B3–B6).
2. A normal release adds the six records. The operator deletes the matching console records immediately before execute, with a restore batch ready (B7–B8).
3. A normal release switches the sender (Part C).

`PortfolioToolkit` gets the CloudFormation execution permissions in a new customer-managed policy, `portfolio-${Qualifier}-mail-domain-${AWS::Region}` (`infra/bootstrap/portfolio-mail-domain-policy.json`), attached to the existing execution role like the alarm policy. The inline application policy is already about 9,250 of IAM's 10,240-character aggregate limit and can't take about 1,600 more. The new policy contains:

- the identity's read and update handler actions on `identity/${DomainName}`, with no create or delete, because `Retain` means CloudFormation never deletes the identity, and a replacement must fail;
- Route 53 changes limited to the DKIM, MAIL FROM and DMARC names and types.

The workload boundary doesn't change: `ses:SendEmail` already allows `identity/*` and pins `ses:FromAddress` to the toolkit's `SenderEmail` parameter.

**Tech Stack:** AWS CDK v2 (`aws-cdk-lib` 2.278.0 installed: `aws-ses` `EmailIdentity`/`DkimIdentity`, `aws-route53` `PublicHostedZone`/`TxtRecord`), CloudFormation resource import (CLI), Vitest + `aws-cdk-lib/assertions`, `node:test`, hand-written CloudFormation for the toolkit, AWS CLI v2 (operator only).

**Spec:** [ROADMAP.md #6](../../../ROADMAP.md) ("SES production access + domain identity (DKIM/SPF/DMARC)"), the Decisions below, the [SES configuration-set plan](2026-12-01-ses-configuration-set.md) (Part B is the release template) and the facts below. CDK behavior was checked against the installed `aws-cdk-lib/aws-ses/lib/email-identity.js` and with a scratch synth probe (2026-12-03). CloudFormation import behavior was checked against the CloudFormation User Guide on Context7.

## Open questions (operator decides before Part B)

_Resolved 2026-12-03: questions 1–5 are answered by the Decisions below, which supersede any text here that conflicts with them (for example the fallback sender and `dmarcReportUri`). They are kept as the record of what was asked._

1. **Adopt the existing domain identity into the stack, or leave it in the console?** _Recommended: adopt (this plan)._ After adoption, the prepare script's exit-code-2 guard protects the identity, and DMARC changes (adding `rua`, tightening `p=` later) go through reviewed change sets. The migration costs one release with a temporary fallback sender. If you choose to leave it in the console, skip Tasks 1–3 and Part B. Run Task 0, Part C (sender switch), Part D and Part E only, and make DMARC changes with a manual Route 53 `UPSERT`.
2. **Final sender address on the domain**, for example `mailbox@example.com` or `contact@example.com`. The domain has no inbound MX, so nobody can reply to it. Replies already go to the visitor through `Reply-To`. The address lives only in `.env` and the toolkit's NoEcho `SenderEmail` parameter, never in git.
3. **DMARC aggregate reports (`rua`).** The domain can't receive mail (no apex MX). A `mailto:` at another domain (for example Gmail) only gets reports from receivers that find an external-destination authorization record (`iwamototech.ca._report._dmarc.<that domain>`), which Gmail doesn't publish. Options: (a) no `rua` for now, and keep `p=none` (default in this plan, and what's live today); (b) a DMARC reporting service that publishes the authorization record. Its address is not personal data, so it can go in `cdk.json`. (c) SES inbound receiving for `alias@example.com`, which is out of scope. The plan supports (a) and (b) through the optional `domain.dmarcReportUri`.
4. **Production access: request now or defer?** _Recommended: defer until the Phase 3 visitor acknowledgement is designed._ Owner-only notifications work in the sandbox, so there's no current need. A request for a use case that doesn't exist yet is more likely to be questioned. Part D contains the draft text for either choice.
5. **Order relative to #10 (alarms).** _Recommended: land #10 before Part C_, so the SES bounce and complaint alarms watch the sender switch and the production-access request can cite them. Not a hard dependency.

### Decisions (2026-12-03, owner; recorded by the orchestrator)

1. **Import the existing domain identity into `PortfolioStack`; don't recreate it.** CloudFormation's
   [resource import support table](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/resource-import-supported-resources.html)
   lists `AWS::SES::EmailIdentity` as importable (import and drift detection: Yes). Importing keeps the
   identity and its DKIM tokens, so there's no verification window, no fallback-sender release and no
   identity restore batch. Requirements from the import docs: the resource carries
   a `DeletionPolicy` (any value for a manual import; `Retain` here, CDK `RemovalPolicy.RETAIN`), the change set is `--change-set-type IMPORT`
   with `--resources-to-import` and contains nothing but the import (deployed template plus the
   identity), and drift detection runs afterwards because import doesn't compare properties. The release
   scripts don't support import change sets, so the import is a **manual operator step** (CLI or console
   "Import resources into stack"); the owner accepts manual console/CLI steps.
2. **DNS records: Option B, delete and recreate them in the stack.** `AWS::Route53::RecordSet` and
   `RecordSetGroup` are not in the import table, so they can't be imported. Because the identity is
   imported, its DKIM tokens are unchanged and the stack's three DKIM CNAMEs, the MAIL FROM MX and TXT,
   and the DMARC TXT have the same names and values as the console records. A later normal release adds
   them; the operator deletes each console record immediately before executing, since CloudFormation
   can't create a record that already exists. Accepted impact: each record is absent for about a minute
   (longer under negative caching); DMARC is `p=none` and mail goes only to the owner, so delivery
   isn't affected. Live values must be copied exactly (for example the DMARC value's trailing `;`).
3. **Sender:** the `noreply` address on the domain (kept only in `.env` and the toolkit's NoEcho
   `SenderEmail` parameter, per Global Constraints; `NEW_SENDER` in this plan), switched in a normal
   release after the import (the identity is already verified).
4. **DMARC `rua`:** none; keep `p=none`.
5. **Production access:** defer.
6. **`DeletionPolicy`:** `Retain` on the identity (a manual import requires a `DeletionPolicy`; `Retain` is the choice), kept afterwards.
7. **Landing order with toolkit-hardening (#11–#13):** finish its toolkit redeploys (R1/R2) before this
   plan's toolkit redeploy, whichever PR merges first; this plan's toolkit step keeps a guard that the
   live toolkit equals `main`'s render minus this plan's changes.

Open question 5 (order relative to #10) is resolved: #10 was deployed 2026-12-03 (`<pre-purge commit>`).

### Decisions after Task 0 (2026-12-03, owner; recorded by the orchestrator)

8. **Import the six mail records too; this supersedes Decision 2.** Task 0.8 showed
   `AWS::Route53::RecordSet` as `FULLY_MUTABLE` in the registry, and `get-template-summary` on a probe
   template (read-only) listed it under `ResourceIdentifierSummaries` with identifier
   `Name,HostedZoneId,Type,SetIdentifier`, next to `AWS::SES::EmailIdentity` (`EmailIdentity`). The
   registry schema's `primaryIdentifier` is the same four properties, and its read handler needs
   `route53:ListHostedZones`, `route53:ListResourceRecordSets` and `route53:GetHostedZone`. The import
   table doesn't list the type, but says it isn't exhaustive. So the identity and all six records
   (3 DKIM CNAMEs, `mail.` MX and TXT, `_dmarc` TXT) are imported, with no console deletions and no
   DNS gap. If CloudFormation rejects the records in the IMPORT change set (creating one changes
   nothing), the fallback is Decision 2 as written.
9. **The records mirror the live values exactly, TTL 300 included** (Task 0.4), so the import and every
   later release leave them unchanged. This replaces Remaining question B's "accept TTL 1800".
10. **The sender is already the `noreply` address on the domain** (checked against `.env` without
    printing it), so Part C (sender switch) is skipped.

Task 0 results (2026-12-03): identity verified, DKIM `SUCCESS`, `AWS_SES`, `RSA_2048_BIT`, MAIL FROM
`mail.iwamototech.ca` with `USE_DEFAULT_VALUE` (`SUCCESS`), feedback forwarding on, no policies, tags or
configuration set; owner address identity `SUCCESS`; sandbox, `HEALTHY`. The six records are exactly as
expected with TTL 300 (DMARC `"v=DMARC1; p=none;"`, MX `10 feedback-smtp.us-east-1.amazonses.com`, SPF
`"v=spf1 include:amazonses.com ~all"`). `PortfolioStack` owns only the four alias records, role
`cdk-portfolio-cfn-exec-role-<acct>-us-east-1`, tags `project=portfolio`; toolkit `DomainName` and
`HostedZoneId` are the real zone, `FreezeAssets=false`. Identity handler permissions as in Task 3; live
inline execution policy 8,492 characters. Remaining question A is moot (`USE_DEFAULT_VALUE`).

### Remaining questions (raised by the rewrite, 2026-12-03)

- **A. If Task 0.2 shows `BehaviorOnMxFailure: REJECT_MESSAGE`.** _Recommended: keep it pinned for the import, then change it to `USE_DEFAULT_VALUE` in the B7 records release._ The import must match the live value. During B7 the `mail.` MX record is briefly absent, and if SES re-checked MAIL FROM in that window, `REJECT_MESSAGE` would reject sends. Changing it in B7 adds one `Modify` row on `MailIdentity4EC7C521` (`Replacement: False`) to that change set. Not needed if 0.2 already shows `USE_DEFAULT_VALUE`, the console default.
- **B. Record TTLs.** CDK writes TTL 1800 for all six records. If 0.4 shows other TTLs on the console records, the recreated records change TTL. _Recommended: accept._ The names and values are what matter.

## Findings that change the roadmap item (verified 2026-12-02)

- **Public DNS already has the MAIL FROM records and a DMARC record.** `nslookup` against `8.8.8.8` returns `mail.iwamototech.ca MX 10 feedback-smtp.us-east-1.amazonses.com`, `mail.iwamototech.ca TXT "v=spf1 include:amazonses.com ~all"`, and `_dmarc.iwamototech.ca TXT "v=DMARC1; p=none;"`. The apex has no TXT and no MX. `PortfolioStack` code creates none of these records (`portfolio-stack.ts` creates only the certificate validation and A/AAAA aliases), so they were made outside CloudFormation, most likely by the SES console's "publish to Route 53".
- **A domain identity already exists in SES.** The SES plan's B6 inventory (2026-12-02) found "the domain identity and the one email-address identity", not two email identities. ROADMAP #6 ("both addresses are verified") and the README `.env` table ("both SES identities are verified outside the stack") describe two email identities. So the sender may already be verified through the domain, or even already be an address on it. Task 0 settles this.
- Name servers: `ns-1864.awsdns-41.co.uk`, `ns-1268.awsdns-30.org`, `ns-755.awsdns-30.net`, `ns-394.awsdns-49.com`. The SOA negative-caching field is 86400; resolvers cache a negative answer for the lower of that and the SOA record's TTL. Query the authoritative servers (not `8.8.8.8`) when checking records, so a cached NXDOMAIN can't mislead.
- `ses:SendEmail` in the Lambda role and the boundary already allows `identity/*` (`contact-service.ts`, `toolkit.mjs`). A domain identity needs no boundary change. `ses:FromAddress` follows `SenderEmail`.
- The existing `DnsValidationAndAliases` statement allows only `CNAME`, `A` and `AAAA` at the domain, `www`, `_*.<domain>` and `_*.www.<domain>`. DKIM names (`<token>._domainkey.<domain>`), `mail.<domain>` MX/TXT and the `_dmarc` TXT record are all denied today.
- `ManagedEmailIdentities` (6 actions) was never exercised in production (`CREATE_*_SES_IDENTITY=false`). It may not match the `AWS::SES::EmailIdentity` handler permissions. Not in scope; flagged for the reviewer.

### Verified 2026-12-03 (after the merge of main at `<pre-purge commit>`)

- **Inline policy headroom.** With realistic values, the resolved `ApplicationResources` inline policy is 9,251 characters (whitespace excluded). The mail grants add about 1,600, which would exceed IAM's 10,240 aggregate inline limit and fail the toolkit update. Removing toolkit-hardening's `LegacyApiRetirement` (315) doesn't make enough room. As a separate managed policy the mail grants are about 1,630 characters, against a 6,144 limit.
- **Stack-level tags are applied to imported resources when the import change set executes** (CloudFormation User Guide, "Import an existing resource into a stack using the AWS CLI"). So the execution role needs `ses:TagResource` on the identity during the import. The stack tag is `project=portfolio`. The synthesized identity carries the same `Tags` (from `Tags.of(app)`), so the template and the live tags match after the import.
- **A manual import needs a `DeletionPolicy` on the imported resource** (any value), an IMPORT change set with no creates, deletes or property changes, and drift detection afterwards (CloudFormation User Guide, "Import AWS resources into a CloudFormation stack manually").
- **What `EmailIdentity` 2.278.0 emits.** It emits only `EmailIdentity`, `ConfigurationSetAttributes` (`configurationSet`), `DkimAttributes.SigningEnabled` (`dkimSigning`), `FeedbackAttributes.EmailForwardingEnabled` (`feedbackForwarding`), `MailFromAttributes` and `DkimSigningAttributes.NextSigningKeyLength` (`DkimIdentity.easyDkim(keyLength)`), plus `Tags`. `EmailIdentityProps` has no `removalPolicy`. `identity.applyRemovalPolicy(RemovalPolicy.RETAIN)` emits `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`.
- **Synthesized logical IDs** (probe: construct `Mail` at the stack root, `EmailIdentity` `Identity`, `TxtRecord` `Dmarc`): `MailIdentity4EC7C521`, `MailIdentityDkimDnsToken14AE1C4D7`, `MailIdentityDkimDnsToken2EF36ED52`, `MailIdentityDkimDnsToken370B9A5DC`, `MailIdentityMailFromMxRecord50681DC6`, `MailIdentityMailFromTxtRecord65318810`, `MailDmarc4B2A0B50`. The DKIM CNAMEs use `Fn::GetAtt` names and values. The identity's properties are all literals, so the identity can be copied alone into an import template.
- **The feature-flag harness is unaffected.** With the planned construct added to `definePortfolioApp()`, every batch diff in `infra/test/flag-decisions.ts` (`core`, `used-modules`, `unused-modules`, `partition-literals`, `rejected`) and the partition-literal path check are unchanged. `validateAgainstDefaultRules` reports nothing.
- **Template size.** The minified check synth of `PortfolioStack` is about 33 KB, so a minified import template fits the 51,200-byte `--template-body` limit. B3's script refuses anything larger.

## Global Constraints

- Region `us-east-1`. AWS profile `admin` for operator reads, toolkit changes and Route 53 record changes. `portfolio-prepare` creates change sets (release and import) and `portfolio-execute` executes them, as in [README › Releasing](../../../README.md#releasing).
- Identity: the hosted zone's name (`iwamototech.ca`), via `Identity.publicHostedZone`. Every attribute CDK can emit is set explicitly to the Task 0.10 value, so drift detection compares all of them and the next release doesn't modify the imported identity. `DeletionPolicy: Retain` via `applyRemovalPolicy(RemovalPolicy.RETAIN)`. No `configurationSet`: the Lambda names `<stack>-contact-mail` on every send, and B6 of the SES plan cleared identity defaults.
- MAIL FROM: `mail.<domain>`, with the live `BehaviorOnMxFailure` (see Remaining question A).
- DMARC: the exact live value from 0.4 (expected `v=DMARC1; p=none;`). No `rua` (Decision 4), so `DomainConfig` doesn't change.
- No `deleteExisting` on records: it adds a custom-resource Lambda with Route 53 rights.
- The validation stack (`domain: null`) gets no domain identity and no records. No new CloudFormation parameters, no new env vars, no new boundary statements.
- `infra/test/flag-decisions.ts` stays untouched. `infra/test/feature-flags.test.ts` must pass unchanged with the new construct. The toolkit JSON uses `arn:${AWS::Partition}` like every existing statement. The CDK code adds no ARNs.
- Never write an email address into a repository file, test, commit message or this plan. Tests use `example.com`. The new sender lives only in `.env` (`SENDER_EMAIL`) and the toolkit's NoEcho `SenderEmail`.
- Full gate before each commit: `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` (settings-free since #16). Baselines at `<pre-purge commit>`: tools 67, infra 69, frontend 107, backend 21.
- Toolkit deploys use a **minified** render (the pretty render is already about 42 KB and grows). Freezes and the sender change use `update-stack --use-previous-template`, so they can't carry template changes. No toolkit template update while a `PortfolioStack` change set, including the import change set, waits to be executed. Freezes are the only exception.
- Landing order (Decision 7): toolkit-hardening's R1/R2 must be complete before B1, whichever PR merges first. B1's guard enforces it.

## Review Focus

1. **The import change set contains anything besides the identity.** Covered: B3's script builds it from the live template plus one resource, and B4 checks that `Changes` has exactly one `Import` row.
2. **The imported identity doesn't match the template.** Import doesn't compare properties, so a mismatch would stay hidden. Covered: B3 compares the template with 0.2 before the import, and B6 runs drift detection, which must be `IN_SYNC`, before the records release.
3. **Records are absent too long, or aren't restored after a failed release.** Covered: B7 deletes all six in one atomic batch right after the final change-set check, and executes immediately. The restore batch is prepared in B0, and the rollback rule waits for `UPDATE_ROLLBACK_COMPLETE` before restoring.
4. **A Route 53 condition that's too broad or too narrow.** Too narrow: `UPDATE_ROLLBACK_FAILED`. Too broad: the CloudFormation role can rewrite apex TXT/MX. Covered: Task 3 evaluates allowed and denied (name, type) pairs across every Route 53 statement in every execution-role policy.
5. **Switching the zone import to `PublicHostedZone` changes the certificate or alias records.** Covered: Task 2 pins the existing logical IDs and properties.
6. **The toolkit and stack `SenderEmail` values diverge.** Messages are still stored (`contact.service.ts` catches send errors), but nobody is notified. Covered: Part C freezes and changes `SenderEmail` in one toolkit update right before execute. Between that update and execute, the `OwnerNotificationFailures` alarm may fire. That's expected, and its SNS email reaches the owner independently of SES.
7. **The execution role can create or delete the domain identity.** Covered: Task 3 asserts that no `ses:CreateEmailIdentity`/`ses:DeleteEmailIdentity` applies to `identity/${DomainName}`. The prepare script's exit-code-2 guard flags any `Remove` or replacement of an `AWS::SES::EmailIdentity`.

---

## Execution model

Each step is labelled:

- **[agent]**: the agent runs it locally, without AWS credentials (tests, `pnpm check`, public DNS lookups, parsing pasted output, local scripts on files the operator saved).
- **[operator]**: the operator runs it with the named profile and pastes the full output back. The agent then validates it and states pass or fail before the next step.
- **[gate]**: a stop/go decision. The agent states the evidence. The operator says "go" explicitly.

Shell: Git Bash (as in the README). Use `node.exe` for local scripts, and files rather than pipes (Git Bash's `node` alias can't read pipes). Before Part B, the operator exports these in the shell, never in a committed file:

- `OWNER_EMAIL`, `SENDER_EMAIL` (current) and `NEW_SENDER` (Decision 3);
- `HOSTED_ZONE_ID` (bare `Z…`);
- `WORK=~/portfolio-releases/ses-domain` (`mkdir -p "$WORK"`; durable, since it holds the restore files) and `WORKW=$(cygpath -m "$WORK")` (the Windows form, for `file://` arguments).

Toolkit parameter helper (admin; used by freezes and the sender change). It prints `UsePreviousValue` for every parameter except the ones named:

```sh
toolkit_keep() {
  aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 \
    --query 'Stacks[0].Parameters[].ParameterKey' --output text | tr '\t' '\n' \
    | grep -v -x -F "$(printf '%s\n' "$@")" | sed 's/.*/ParameterKey=&,UsePreviousValue=true/' | tr '\n' ' '
}
# Freeze:  aws cloudformation update-stack --stack-name PortfolioToolkit --use-previous-template --capabilities CAPABILITY_NAMED_IAM \
#            --parameters $(toolkit_keep FreezeAssets) ParameterKey=FreezeAssets,ParameterValue=true --profile admin --region us-east-1
#          aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit --profile admin --region us-east-1
# Reopen:  the same with FreezeAssets,ParameterValue=false.
```

## Error-resolution protocol

On any non-zero exit, unexpected output or failed gate:

1. **Stop.** Don't run the next command. Don't retry, even if it "looks transient".
2. **Operator pastes the full output**, plus the command exactly as run. Redact email addresses as `<owner>`/`<sender>`.
3. **Agent classifies it** into one of these and says which:
   - **Toolkit policy denial:** `cdk-portfolio-cfn-exec-role… is not authorized to perform: <action> on resource: <arn>`. Find the missing action or condition in the Task 0.7 output and the Task 3 statements. The fix is a test plus a policy change, then a toolkit redeploy (B1), then a fresh change set. Never a wildcard.
   - **Import failure:** the change set fails to create, or the stack ends `IMPORT_ROLLBACK_COMPLETE`. The live identity is untouched and mail is unaffected. Usually a missing read or tag action (above), a template that changed, or an identifier mismatch. Rebuild from a fresh `get-template` (B3).
   - **Drift:** B6 shows `MODIFIED`. See B6.
   - **Change-set failure or rollback:** the stack is in `UPDATE_ROLLBACK_COMPLETE`/`UPDATE_ROLLBACK_FAILED`. Run the README failed-events query. `UPDATE_ROLLBACK_FAILED` follows [operator setup › Prepare, freeze and execute](../../../infra/bootstrap/README.md#prepare-freeze-and-execute). In B7, also run the record restore (B7 rollback).
   - **DNS conflict:** `Tried to create resource record set … but it already exists`, or two records at one name.
   - **DKIM or MAIL FROM status change:** `DkimAttributes.Status` or `MailFromDomainStatus` isn't `SUCCESS`. Compare tokens and values with the authoritative DNS answers.
   - **SES sandbox or verification rejection:** `MessageRejected: Email address is not verified. The following identities failed the check…`. Work out which side failed (sender or recipient).
   - **Other:** describe the symptom and don't guess.
4. **Diagnose with superpowers:systematic-debugging** (evidence, hypothesis, minimal check) before proposing any fix. Propose one fix, with what it changes and how to undo it, and wait for the operator's go.
5. **Rollback criteria:** roll back instead of fixing forward when owner notifications have failed for more than 30 minutes, when mail DNS records have been missing for more than 15 minutes, when a fix would need an unreviewed IAM change, or when CloudFormation is in `UPDATE_ROLLBACK_FAILED`. Each Part states its rollback.

---

## Task 0: Read-only facts the code and rollout depend on

Nothing here changes AWS. Save every output; later steps refer to it by name.

- [ ] **0.1 [operator, admin] SES identities**

```sh
aws sesv2 list-email-identities --profile admin --region us-east-1 --output table \
  --query 'EmailIdentities[].{Name:IdentityName,Type:IdentityType,Sending:SendingEnabled,Status:VerificationStatus}'
```

- [ ] **0.2 [operator, admin] The domain identity in full**

```sh
aws sesv2 get-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1 --output json \
  > "$WORK/identity-before.json" && cat "$WORK/identity-before.json"
```

- [ ] **0.3 [operator, admin] Account status**

```sh
aws sesv2 get-account --profile admin --region us-east-1 --output json \
  --query '{Production:ProductionAccessEnabled,Sending:SendingEnabled,Enforcement:EnforcementStatus,Quota:SendQuota,Suppression:SuppressionAttributes,Review:Details.ReviewDetails}'
```

- [ ] **0.4 [operator, admin] Mail-related records in the zone** (the source for B0's delete and restore batches)

```sh
aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --profile admin --output json \
  --query "ResourceRecordSets[?Type=='TXT' || Type=='MX' || (Type=='CNAME' && contains(Name,'_domainkey'))]" \
  > "$WORK/mail-records-before.json" && cat "$WORK/mail-records-before.json"
```

- [ ] **0.5 [operator, admin] What the stacks own today, and their settings**

```sh
aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output table \
  --query "StackResources[?ResourceType=='AWS::SES::EmailIdentity' || ResourceType=='AWS::Route53::RecordSet'].[LogicalResourceId,ResourceType,PhysicalResourceId]"
aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 --output json \
  --query 'Stacks[0].{Status:StackStatus,Role:RoleARN,Tags:Tags,ParameterKeys:Parameters[].ParameterKey}'
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 --output table \
  --query "Stacks[0].Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']"
```

- [ ] **0.6 [operator] Sender and owner domains, without the addresses** (repo root)

```sh
node.exe -e "process.loadEnvFile('.env');const o=process.env.OWNER_EMAIL||'',s=process.env.SENDER_EMAIL||'';console.log('owner@'+o.split('@')[1],'sender@'+s.split('@')[1],o.toLowerCase()===s.toLowerCase()?'same address':'different addresses')"
```

- [ ] **0.7 [operator, admin] CloudFormation handler permissions for the identity**

```sh
aws cloudformation describe-type --type RESOURCE --type-name AWS::SES::EmailIdentity --region us-east-1 --profile admin \
  --query Schema --output text > "$WORK/ses-identity-schema.json"
node.exe -e "const h=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).handlers;for(const k of ['create','read','update','delete','list'])console.log(k,JSON.stringify(h[k]?.permissions))" "$WORK/ses-identity-schema.json"
```

The `ContactDomainIdentity` statement (Task 3) is the sorted union of the `read` and `update` permissions. Leave out `create`, `delete` and `list`.

- [ ] **0.8 [operator, admin] Import support** (confirms Decisions 1 and 2)

```sh
for t in AWS::SES::EmailIdentity AWS::Route53::RecordSet; do
  aws cloudformation describe-type --type RESOURCE --type-name "$t" --region us-east-1 --profile admin \
    --query '[TypeName,ProvisioningType]' --output text
done
```

Expected: `AWS::SES::EmailIdentity FULLY_MUTABLE`; `AWS::Route53::RecordSet NON_PROVISIONABLE` (not a registry resource, so not importable). If the identity isn't `FULLY_MUTABLE` or `IMMUTABLE`, stop: it can't be imported. If the record set is provisionable, note it for the owner; Decision 2 still stands.

- [ ] **0.9 [operator, admin] Live inline policy size** (prints only a number; the file contains email addresses, so keep it in `$WORK` and don't paste it)

```sh
acct=$(aws sts get-caller-identity --profile admin --query Account --output text)
aws iam get-role-policy --role-name "cdk-portfolio-cfn-exec-role-$acct-us-east-1" --policy-name ApplicationResources \
  --profile admin --query PolicyDocument --output json > "$WORK/exec-inline.json"
node.exe -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))).replace(/\s/g,'').length)" "$WORK/exec-inline.json"
```

Expected: about 9,000–9,400 (the repo render resolves to 9,251). Confirms that the mail grants need their own managed policy.

- [ ] **0.10 [agent] Validate and record.** From the pasted output, write down the following, and fill the pinned-attribute table in this plan:
  - `iwamototech.ca` exists with `VerifiedForSendingStatus: true`, `DkimAttributes.Status: SUCCESS`, `SigningAttributesOrigin: AWS_SES` (Easy DKIM), 3 `Tokens`, no `ConfigurationSetName`, no `Policies`, and `Tags` empty or only `project=portfolio`;
  - the owner's email identity is `SUCCESS` (sandbox recipient);
  - 0.4 contains exactly the six mail records: `<token>._domainkey.iwamototech.ca.` CNAME `<token>.dkim.amazonses.com` for each 0.2 token, `mail.` MX, `mail.` TXT and `_dmarc` TXT. Record their exact values and TTLs;
  - 0.5 lists no stack-owned SES identity or mail records. The stack `Role` is `cdk-portfolio-cfn-exec-role-<acct>-us-east-1`, `Tags` is `project=portfolio`, and the toolkit's `DomainName`/`HostedZoneId` are the real zone (not `unused.invalid`/`UNUSED`);
  - 0.7's read and update unions; 0.8; 0.9; `ProductionAccessEnabled`.

| Template property (Task 1)                   | 0.2 / 0.4 source                         | Expected (console defaults)                        | Recorded |
| -------------------------------------------- | ---------------------------------------- | -------------------------------------------------- | -------- |
| `MailFromAttributes.MailFromDomain`          | `MailFromAttributes.MailFromDomain`      | `mail.iwamototech.ca`                              |          |
| `MailFromAttributes.BehaviorOnMxFailure`     | `MailFromAttributes.BehaviorOnMxFailure` | `USE_DEFAULT_VALUE`                                |          |
| `DkimAttributes.SigningEnabled`              | `DkimAttributes.SigningEnabled`          | `true`                                             |          |
| `DkimSigningAttributes.NextSigningKeyLength` | `DkimAttributes.NextSigningKeyLength`    | `RSA_2048_BIT` (omit the property if 0.2 has none) |          |
| `FeedbackAttributes.EmailForwardingEnabled`  | `FeedbackForwardingStatus`               | `true`                                             |          |
| `ConfigurationSetAttributes`                 | `ConfigurationSetName`                   | absent                                             |          |
| DMARC TXT value                              | 0.4 `_dmarc` record                      | `v=DMARC1; p=none;`                                |          |

Then check the authoritative DNS **[agent, no credentials]** for each token, in Git Bash or PowerShell:

```sh
nslookup -type=CNAME <token>._domainkey.iwamototech.ca ns-394.awsdns-49.com   # expect <token>.dkim.amazonses.com
nslookup -type=TXT _dmarc.iwamototech.ca ns-394.awsdns-49.com
nslookup -type=MX mail.iwamototech.ca ns-394.awsdns-49.com
nslookup -type=TXT mail.iwamototech.ca ns-394.awsdns-49.com
```

```powershell
Resolve-DnsName -Type CNAME -Name <token>._domainkey.iwamototech.ca -Server ns-394.awsdns-49.com
```

- [ ] **0.11 [gate] G0: choose the path**

| Finding                                                                                                                                           | Path                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Everything as listed in 0.10                                                                                                                      | Part A with the recorded values.                                                      |
| An attribute differs from "Expected" but is valid                                                                                                 | Part A pins the **live** value. Don't change the live identity to match a default.    |
| `BehaviorOnMxFailure` is `REJECT_MESSAGE`                                                                                                         | Pin it; the owner answers Remaining question A before B7.                             |
| No `iwamototech.ca` identity                                                                                                                      | **Stop.** The Decisions assume an import; revisit with the owner.                     |
| `Policies` (sending authorization), unexpected tags, BYODKIM, DKIM not `SUCCESS`, unknown records at the six names, or stack-owned mail resources | **Stop.** Another workload may depend on it, or the import would hide a broken state. |

---

## Part A — Code changes (branch `worktree-ses-domain-identity`)

### Task 1: `MailDomain` construct

**Files:**

- Create: `infra/lib/constructs/mail-domain.ts`
- Test: `infra/test/mail-domain.test.ts`

**Interfaces:**

- Produces: `export const MAIL_FROM_SUBDOMAIN = 'mail'`; `export const DMARC_VALUE` (the 0.10 value, expected `'v=DMARC1; p=none;'`); `export interface MailDomainProps { zone: IPublicHostedZone }`; `export class MailDomain extends Construct { readonly identity: EmailIdentity }`. The pinned identity attributes are module constants with a doc comment: "Pinned to the imported console identity (Task 0.10, <date>). Changing one is a reviewed update of the live identity."

- [ ] **Step 1: Write failing tests** in `infra/test/mail-domain.test.ts`. Build a bare `Stack` (`env` `123456789012`/`us-east-1`) with `PublicHostedZone.fromPublicHostedZoneAttributes(stack, 'Zone', { hostedZoneId: 'Z0123456789ABCDEFGHIJ', zoneName: 'example.com' })` and `new MailDomain(stack, 'Mail', { zone })`.

- `it('declares the zone domain identity with the attributes of the imported identity')`: one `AWS::SES::EmailIdentity` with `EmailIdentity: 'example.com'`, `DkimAttributes: { SigningEnabled: true }`, `DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' }`, `FeedbackAttributes: { EmailForwardingEnabled: true }`, `MailFromAttributes: { MailFromDomain: 'mail.example.com', BehaviorOnMxFailure: 'USE_DEFAULT_VALUE' }` and `ConfigurationSetAttributes: Match.absent()`. Use the 0.10 values where they differ.
- `it('retains the identity if it leaves the stack')`: `hasResource('AWS::SES::EmailIdentity', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' })`.
- `it('declares the identity with literal properties only')`: `JSON.stringify` of the identity's `Properties` contains no `"Ref"` and no `"Fn::"`. B3 copies the resource alone into the import template.
- `it('publishes Easy DKIM CNAMEs in the zone')`: three `AWS::Route53::RecordSet` with `Type: 'CNAME'`, `TTL: '1800'`, `HostedZoneId: 'Z0123456789ABCDEFGHIJ'`, `Name` = `{ 'Fn::GetAtt': [<identityId>, 'DkimDNSTokenName1|2|3'] }`, `ResourceRecords` = `[{ 'Fn::GetAtt': [<identityId>, 'DkimDNSTokenValue1|2|3'] }]`.
- `it('publishes the MAIL FROM MX and SPF records')`: `{ Name: 'mail.example.com.', Type: 'MX', ResourceRecords: ['10 feedback-smtp.us-east-1.amazonses.com'] }` and `{ Name: 'mail.example.com.', Type: 'TXT', ResourceRecords: ['"v=spf1 include:amazonses.com ~all"'] }`.
- `it('publishes the live DMARC policy unchanged')`: `{ Name: '_dmarc.example.com.', Type: 'TXT', ResourceRecords: ['"v=DMARC1; p=none;"'] }` (the 0.10 value, quoted).
- `it('creates exactly six records')`: `resourceCountIs('AWS::Route53::RecordSet', 6)`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra exec vitest run test/mail-domain.test.ts`
Expected: FAIL, because `../lib/constructs/mail-domain` doesn't exist.

- [ ] **Step 3: Implement** `mail-domain.ts`:

```ts
this.identity = new EmailIdentity(this, 'Identity', {
  identity: Identity.publicHostedZone(props.zone),
  dkimIdentity: DkimIdentity.easyDkim(EasyDkimSigningKeyLength.RSA_2048_BIT), // 0.10
  dkimSigning: true, // 0.10
  feedbackForwarding: true, // 0.10
  mailFromDomain: `${MAIL_FROM_SUBDOMAIN}.${props.zone.zoneName}`,
  mailFromBehaviorOnMxFailure: MailFromBehaviorOnMxFailure.USE_DEFAULT_VALUE, // 0.10
});
// EmailIdentityProps has no removalPolicy; this emits DeletionPolicy and UpdateReplacePolicy Retain.
this.identity.applyRemovalPolicy(RemovalPolicy.RETAIN);
new TxtRecord(this, 'Dmarc', { zone: props.zone, recordName: '_dmarc', values: [DMARC_VALUE] });
```

If 0.2 has no `NextSigningKeyLength`, use `DkimIdentity.easyDkim()` and change the test to `DkimSigningAttributes: Match.absent()`. The doc comment says: the identity was imported (Decision 1), so every attribute mirrors the live identity; there's no default configuration set because the Lambda names it per send; `Retain` is kept after the import (Decision 6).

- [ ] **Step 4: Run them and see them pass**

Run: `pnpm --filter @portfolio/infra exec vitest run test/mail-domain.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add infra/lib/constructs/mail-domain.ts infra/test/mail-domain.test.ts
git commit -m "feat(infra): add a MailDomain construct that mirrors the imported SES domain identity"
```

### Task 2: `PortfolioStack` creates the mail domain with the custom domain

**Files:**

- Modify: `infra/lib/portfolio-stack.ts` (route53 imports at lines 7–13, the domain block at lines 64–90, zone import at line 76)
- Test: `infra/test/portfolio-stack.test.ts` (fixtures `config` and `fakeBuilds` come from `./support`)

**Interfaces:**

- Consumes: `MailDomain` (Task 1).
- Produces: the logical IDs listed under "Verified 2026-12-03". B3, B4 and B7 rely on them.

- [ ] **Step 1: Characterize the current domain template.** Add `const domainConfig: PortfolioConfig = { ...config, domain: { domainName: 'example.com', hostedZoneName: 'example.com', hostedZoneId: 'Z0123456789ABCDEFGHIJ', includeWww: true } }` and a `describe('PortfolioStack with a custom domain')` that synthesizes it. Write `it('keeps the certificate and alias records unchanged')`, which pins the logical IDs and properties of the `AWS::CertificateManager::Certificate` and the four alias `AWS::Route53::RecordSet`s (A/AAAA × apex/www) **as synthesized on the unmodified code**. Capture them by printing `Object.keys(template.findResources(...))` once, then paste the literals in. Run it: it must PASS before any code change.

- [ ] **Step 2: Write the failing tests**

- `it('keeps the mail logical IDs the import and the records release depend on')`: the template has exactly `MailIdentity4EC7C521` (`AWS::SES::EmailIdentity`, `EmailIdentity: 'example.com'`, `DeletionPolicy: 'Retain'`) and the six record IDs `MailIdentityDkimDnsToken14AE1C4D7`, `MailIdentityDkimDnsToken2EF36ED52`, `MailIdentityDkimDnsToken370B9A5DC`, `MailIdentityMailFromMxRecord50681DC6`, `MailIdentityMailFromTxtRecord65318810` and `MailDmarc4B2A0B50`. If the synth gives other IDs, fix the construct IDs (`Mail`, `Identity`, `Dmarc`), not the test. `RecordSet` count = 4 aliases + 6 mail records.
- `it('creates no domain identity without a custom domain')`: in the existing `domain: null` template, no `AWS::SES::EmailIdentity` has `EmailIdentity: 'example.com'`, and the only identities are the two conditional email identities. Extend `'names CloudFront functions and the web ACL within the execution policy pattern'` (validation stack name): `findResources('AWS::Route53::RecordSet')` is empty.

- [ ] **Step 3: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra exec vitest run`
Expected: the new domain test fails. The characterization test, the `domain: null` tests and `feature-flags.test.ts` pass.

- [ ] **Step 4: Implement in `portfolio-stack.ts`**

- Replace `HostedZone.fromHostedZoneAttributes` with `PublicHostedZone.fromPublicHostedZoneAttributes(this, 'Zone', {...})`: same ID and attributes. `Identity.publicHostedZone` needs `IPublicHostedZone`. Type `zone` as `IPublicHostedZone`.
- Inside the `if (config.domain)` branch, after the certificate: `new MailDomain(this, 'Mail', { zone })`.

- [ ] **Step 5: Run the gate**

Run: `pnpm --filter @portfolio/infra exec vitest run && pnpm --filter @portfolio/infra synth:check`
Expected: all pass, including the unchanged characterization test and every `feature-flags.test.ts` batch test. `infra/test/flag-decisions.ts` is not edited.

- [ ] **Step 6: Commit**

```bash
git add infra/lib/portfolio-stack.ts infra/test/portfolio-stack.test.ts
git commit -m "feat(infra): declare the custom domain's SES identity, DKIM, MAIL FROM and DMARC records"
```

### Task 3: `PortfolioToolkit` allows the domain identity and mail records (managed policy)

**Files:**

- Create: `infra/bootstrap/portfolio-mail-domain-policy.json`
- Modify: `infra/bootstrap/toolkit.mjs`. Read the new file like `alarmPolicy`, and add `MailDomainProvisioningPolicy` (`AWS::IAM::ManagedPolicy`, `ManagedPolicyName: sub('portfolio-${Qualifier}-mail-domain-${AWS::Region}')`, `PolicyDocument: mailDomainPolicy`, `Roles: [ref('CloudFormationExecutionRole')]`).
- Modify: `infra/bootstrap/README.md`: the policy paragraph (lines 40–46) and the link list at the end of "Update the toolkit".
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Consumes: the Task 0.7 read and update unions. The record names from Task 1: `<token>._domainkey.<domain>`, `mail.<domain>` and `_dmarc.<domain>`.
- Produces: Sids `ContactDomainIdentity`, `MailDkimRecords`, `MailFromRecords`, `DmarcRecord`.

- [ ] **Step 1: Write failing tests in `policy.test.mjs`**

- `test('the mail-domain policy is a separate managed policy on the execution role')`: `MailDomainProvisioningPolicy` exists with the four Sids in that order and `Roles` = `[{ Ref: 'CloudFormationExecutionRole' }]`. No inline statement (`statements('CloudFormationExecutionRole')`) names `identity/${DomainName}`, `_domainkey`, `mail.${DomainName}` or `_dmarc`.
- `test('the stack execution role reads and updates only the domain SES identity')`: `ContactDomainIdentity`'s sorted `Action` deep-equals the 0.7 read ∪ update union. Its only resource is `arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:identity/${DomainName}`. No action contains `*`. No statement in any execution-role policy (inline, alarm or mail) grants `ses:CreateEmailIdentity` or `ses:DeleteEmailIdentity` on that resource. Don't reuse `assertExecutionGrant`: `ses:GetEmailIdentity`, `ses:TagResource` and `ses:UntagResource` also appear in `ManagedEmailIdentities`/`ContactConfigurationSet`.
- `test('mail DNS changes are limited to DKIM, MAIL FROM and DMARC names and types')`: collect every statement with `route53:ChangeResourceRecordSets` from the inline, alarm and mail policies. Use a helper that applies each statement's `ForAllValues:StringLike` names (`*` → `.*`) and `ForAllValues:StringEquals` types to one `(name, type)`, with `${DomainName}` = `example.com`.
  - Allowed: `abc123._domainkey.example.com` CNAME, `mail.example.com` MX, `mail.example.com` TXT, `_dmarc.example.com` TXT, and still `example.com` A and `_x.example.com` CNAME (ACM).
  - Denied: `example.com` TXT, `example.com` MX, `www.example.com` MX, `mail.example.com` CNAME, `abc._domainkey.example.com` TXT, `other.example.com` TXT.
- `test('the resolved mail-domain policy stays within the managed policy size limit')`: same resolver as the alarm size test, with `DomainName: 'iwamototech.ca'` and `HostedZoneId: 'Z0123456789ABCDEFGHIJ'` added to its values. Resolved length ≤ 6144.
- The existing `'the stack execution role manages only the stack contact configuration set'` test only checks inline statements, so it needs no change.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm test:tools`
Expected: the four new tests fail.

- [ ] **Step 3: Implement**

- `portfolio-mail-domain-policy.json`:
  - `ContactDomainIdentity`: the 0.7 read ∪ update union, sorted, on `identity/${DomainName}`. It must include `ses:GetEmailIdentity` (import and drift use the read handler) and `ses:TagResource` (stack tags are applied at import).
  - Three Route 53 statements in the shape of `DnsValidationAndAliases` (same `hostedzone/${HostedZoneId}` resource and condition keys): `MailDkimRecords` (names `*._domainkey.${DomainName}`, types `CNAME`), `MailFromRecords` (names `mail.${DomainName}`, types `MX`, `TXT`) and `DmarcRecord` (names `_dmarc.${DomainName}`, types `TXT`). `route53:GetChange` and `ListResourceRecordSets` already exist.
- `README.md`, one sentence in the policy paragraph: a second managed policy covers the imported domain identity (read and update only, never create or delete) and its DKIM, MAIL FROM and DMARC records, by name and type only. Add the policy file to the link list.

- [ ] **Step 4: Run the gate**

Run: `pnpm test:tools && env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`
Expected: all green (tools 67 + 4).

- [ ] **Step 5: Commit**

```bash
git add infra/bootstrap
git commit -m "feat(toolkit): allow the imported SES domain identity and its mail records in a separate managed policy"
```

### Task 4: Documentation, review and merge

**Files:**

- `README.md`: Custom domain section (the stack owns the imported domain identity and its six mail records). In the `.env` table, `SENDER_EMAIL` is an address on the domain and must match the toolkit's `SenderEmail`, and the `CREATE_*_SES_IDENTITY` row says the owner email identity stays outside the stack while the domain identity is in it.
- `ROADMAP.md`: #6 → 🔜 with the findings; ✅ only after Part C passes.
- `.env.example`: comment on `SENDER_EMAIL`.
- `infra/bootstrap/README.md`: one paragraph under "Update the toolkit". The domain identity was imported once with a manual IMPORT change set (this plan, Part B), and it carries `DeletionPolicy: Retain`.

- [ ] **Step 1:** Make the edits. `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` must pass. Commit `docs: document the imported SES mail domain and the sender on the domain`.
- [ ] **Step 2:** Whole-branch review (superpowers:requesting-code-review). Fix findings with tests.
- [ ] **Step 3:** Push and open a PR to `main`. CI must pass. The owner reviews and merges; the agent never merges. Releases build only from `main`.

---

## Part B — Import the identity, then add the records (operator runs; agent validates)

Order: B0 → B1 (toolkit) → B2 (build) → B3–B6 (import) → B7–B8 (records release). The import needs B1's permissions (read and tag). It needs no asset freeze or release verification, because an import has no assets and changes no properties. The records release follows README › Releasing in full.

### B0: Pre-flight

- [ ] **[operator]** Confirm that toolkit-hardening's R1 and R2 are complete (Decision 7). Re-run 0.2, 0.4 and 0.5, plus `aws cloudformation list-change-sets --stack-name PortfolioStack --profile admin --region us-east-1 --query 'Summaries[].[ChangeSetName,Status,ExecutionStatus]' --output table`. **[agent]** Diff against Task 0: nothing may have changed. `FreezeAssets` must be `false`, and no change set may be waiting to execute.
- [ ] **[agent]** From the fresh `$WORK/mail-records-before.json`, write two change batches into `$WORK` and show them to the operator:
  - `mail-records-delete.json`: `DELETE` for all six records (3 DKIM CNAMEs, `mail.` MX, `mail.` TXT, `_dmarc` TXT), with names, types, TTLs and values copied exactly. Route 53 rejects a `DELETE` whose values differ.
  - `mail-records-restore.json`: the same six as `UPSERT`. This is the B7 rollback.

### B1: Redeploy `PortfolioToolkit` (admin), with the landing-order guard

- [ ] **[operator]** Render from the release commit (`main` with Part A merged), and fetch the live template:

```sh
node.exe infra/bootstrap/toolkit.mjs "$WORK/toolkit.json"
aws cloudformation get-template --stack-name PortfolioToolkit --template-stage Original --profile admin --region us-east-1 \
  --query TemplateBody --output json > "$WORK/toolkit-live.json"
node.exe -e "const fs=require('fs');const [a,b]=process.argv.slice(1,3).map(p=>JSON.parse(fs.readFileSync(p,'utf8')));const k=o=>Object.keys(o.Resources);console.log('added',k(b).filter(x=>!(x in a.Resources)),'removed',k(a).filter(x=>!(x in b.Resources)));const s=o=>{const c=structuredClone(o);delete c.Resources.MailDomainProvisioningPolicy;return JSON.stringify(c)};console.log('identical apart from the mail policy:',s(a)===s(b));const m=JSON.stringify(b);fs.writeFileSync(process.argv[3],m);console.log('minified bytes',m.length)" "$WORK/toolkit-live.json" "$WORK/toolkit.json" "$WORK/toolkit.min.json"
```

- [ ] **[agent] Landing-order guard.** Pass only if `added` is `['MailDomainProvisioningPolicy']`, `removed` is empty, `identical apart from the mail policy: true` and `minified bytes` < 51,200. If anything else differs, **stop**. For example, toolkit-hardening #11–#13 merged but its R2 not yet deployed: `BootstrapVersion` 34, an `AllowWildcardIds` parameter or rule, no `LegacyHttpApiId`, `sts:TagSession` trust. Finish that plan's Part B first, then redo this step. Never deploy a toolkit template that carries another plan's unreleased changes. A `false` caused only by key order is resolved by diffing the two files, not by deploying.
- [ ] **[operator]** Deploy and check:

```sh
acct=$(aws sts get-caller-identity --profile admin --query Account --output text)
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$WORK/toolkit.min.json" \
  --capabilities CAPABILITY_NAMED_IAM --profile admin --region us-east-1
aws iam list-attached-role-policies --role-name "cdk-portfolio-cfn-exec-role-$acct-us-east-1" --profile admin \
  --query 'AttachedPolicies[].PolicyName' --output text
```

No `--parameter-overrides`: every parameter keeps its value. Expected: both `portfolio-portfolio-alarms-us-east-1` and `portfolio-portfolio-mail-domain-us-east-1` are attached.

### B2: Build

- [ ] **[operator]** README › Releasing step 1. Record `run_id`, `commit`, `assembly_sha256` and `release_dir`. B3 takes the identity resource from `$release_dir/assembly/PortfolioStack.template.json`, and B7 prepares the same release.

### B3: Build the import template

- [ ] **[agent]** Write `$WORK/build-import.mjs`:

```js
// node.exe build-import.mjs <live-template> <release-template> <identity-before> <out-template> <out-resources>
import { readFileSync, writeFileSync } from 'node:fs';
const [livePath, releasePath, identityPath, outTemplate, outResources] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const live = read(livePath),
  release = read(releasePath),
  before = read(identityPath);
const isDomain = (r) =>
  r?.Type === 'AWS::SES::EmailIdentity' && r.Properties?.EmailIdentity === 'iwamototech.ca';
const ids = Object.keys(release.Resources).filter((id) => isDomain(release.Resources[id]));
if (ids.length !== 1)
  throw new Error('Expected one domain identity in the release template: ' + ids);
const [id] = ids;
const identity = release.Resources[id];
if (Object.values(live.Resources).some(isDomain) || id in live.Resources)
  throw new Error('Already in the stack');
if (identity.DeletionPolicy !== 'Retain') throw new Error('DeletionPolicy must be Retain');
if (/"(Ref|Fn::[A-Za-z]+)"/.test(JSON.stringify(identity.Properties)))
  throw new Error('Properties must be literals');
const p = identity.Properties;
const pairs = [
  [
    'MailFromDomain',
    p.MailFromAttributes?.MailFromDomain,
    before.MailFromAttributes?.MailFromDomain,
  ],
  [
    'BehaviorOnMxFailure',
    p.MailFromAttributes?.BehaviorOnMxFailure,
    before.MailFromAttributes?.BehaviorOnMxFailure,
  ],
  ['SigningEnabled', p.DkimAttributes?.SigningEnabled, before.DkimAttributes?.SigningEnabled],
  [
    'NextSigningKeyLength',
    p.DkimSigningAttributes?.NextSigningKeyLength,
    before.DkimAttributes?.NextSigningKeyLength,
  ],
  [
    'EmailForwardingEnabled',
    p.FeedbackAttributes?.EmailForwardingEnabled,
    before.FeedbackForwardingStatus,
  ],
  [
    'ConfigurationSetName',
    p.ConfigurationSetAttributes?.ConfigurationSetName,
    before.ConfigurationSetName,
  ],
];
const mismatches = pairs.filter(([, template, liveValue]) => template !== liveValue);
if (mismatches.length)
  throw new Error('Template differs from the live identity: ' + JSON.stringify(mismatches));
const body = JSON.stringify({ ...live, Resources: { ...live.Resources, [id]: identity } });
if (Buffer.byteLength(body) > 51200)
  throw new Error(body.length + ' bytes: over the --template-body limit');
writeFileSync(outTemplate, body);
writeFileSync(
  outResources,
  JSON.stringify([
    {
      ResourceType: 'AWS::SES::EmailIdentity',
      LogicalResourceId: id,
      ResourceIdentifier: { EmailIdentity: 'iwamototech.ca' },
    },
  ]),
);
console.log(JSON.stringify({ logicalId: id, bytes: body.length, identity }, null, 2));
```

- [ ] **[operator, prepare]** Fetch the deployed template and build:

```sh
aws cloudformation get-template --stack-name PortfolioStack --template-stage Original --profile portfolio-prepare --region us-east-1 \
  --query TemplateBody --output json > "$WORK/stack-live.json"
aws cloudformation describe-stacks --stack-name PortfolioStack --profile portfolio-prepare --region us-east-1 \
  --query 'Stacks[0].StackStatus' --output text
node.exe "$WORK/build-import.mjs" "$WORK/stack-live.json" "$release_dir/assembly/PortfolioStack.template.json" \
  "$WORK/identity-before.json" "$WORK/import-template.json" "$WORK/import-resources.json"
```

- [ ] **[agent]** Pass if:
  - the status is `UPDATE_COMPLETE` (or `CREATE_COMPLETE`);
  - the script prints `logicalId: MailIdentity4EC7C521`, `bytes` < 51,200, and an identity with `DeletionPolicy`/`UpdateReplacePolicy` `Retain`, the 0.10 attributes and `Tags` `project=portfolio`;
  - the script threw nothing.

  The script itself guarantees that the template is the live template plus exactly that one resource.

### B4: Create the IMPORT change set (prepare profile)

- [ ] **[operator, prepare]** The prepare role may create change sets only with the execution role (`cloudformation:RoleArn` condition), so pass it explicitly. Pass every stack parameter as `UsePreviousValue`, and give no `--tags`, so the stack keeps its tags.

```sh
acct=$(aws sts get-caller-identity --profile portfolio-prepare --query Account --output text)
params=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile portfolio-prepare --region us-east-1 \
  --query 'Stacks[0].Parameters[].ParameterKey' --output text | tr '\t' '\n' | sed 's/.*/ParameterKey=&,UsePreviousValue=true/' | tr '\n' ' ')
import_arn=$(aws cloudformation create-change-set --stack-name PortfolioStack --change-set-type IMPORT \
  --change-set-name "portfolio-import-mail-identity-$(date +%Y%m%d%H%M)" \
  --template-body "file://$WORKW/import-template.json" --resources-to-import "file://$WORKW/import-resources.json" \
  --parameters $params --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND \
  --role-arn "arn:aws:iam::$acct:role/cdk-portfolio-cfn-exec-role-$acct-us-east-1" \
  --profile portfolio-prepare --region us-east-1 --query Id --output text); echo "$import_arn"
aws cloudformation wait change-set-create-complete --change-set-name "$import_arn" --profile portfolio-prepare --region us-east-1
```

- [ ] **[operator, execute]** Show it:

```sh
aws cloudformation describe-change-set --change-set-name "$import_arn" --profile portfolio-execute --region us-east-1 --output json \
  --query '{Status:Status,Execution:ExecutionStatus,Changes:Changes[].ResourceChange.{Action:Action,Type:ResourceType,Id:LogicalResourceId,Physical:PhysicalResourceId}}'
```

- [ ] **[agent]** Pass only if `Status` is `CREATE_COMPLETE`, `Execution` is `AVAILABLE`, and `Changes` has exactly one entry: `Import`, `AWS::SES::EmailIdentity`, `MailIdentity4EC7C521`, `iwamototech.ca`. Anything else: don't execute. Delete the change set (`aws cloudformation delete-change-set --change-set-name "$import_arn" --profile portfolio-prepare --region us-east-1`) and follow the error protocol.
- [ ] **[gate] G1:** B3 and B4 passed, and no toolkit change is pending. Operator says go.

### B5: Execute the import (execute profile)

- [ ] **[operator, execute]**

```sh
aws cloudformation execute-change-set --change-set-name "$import_arn" --profile portfolio-execute --region us-east-1
aws cloudformation wait stack-import-complete --stack-name PortfolioStack --profile portfolio-execute --region us-east-1
aws cloudformation describe-stacks --stack-name PortfolioStack --profile portfolio-execute --region us-east-1 \
  --query 'Stacks[0].{Status:StackStatus,Tags:Tags}'
```

- [ ] **[agent]** Expected: `IMPORT_COMPLETE`, and `Tags` still `project=portfolio`.
- **If it fails** (`IMPORT_ROLLBACK_COMPLETE`): the stack is back on its previous template, and the live identity, its DKIM and the records are untouched, so mail is unaffected. Classify with the error protocol. Usually a missing `ses:GetEmailIdentity` or `ses:TagResource` (fix in Task 3, then B1). Then repeat B3–B5 from a fresh `get-template`.
- **Undo after success** (only if needed): a normal release without the construct shows `Remove` on `MailIdentity4EC7C521`. The prepare script exits 2 (approval required), and `Retain` leaves the identity in SES.

### B6: Drift and state after the import (admin)

- [ ] **[operator, admin]**

```sh
aws cloudformation detect-stack-resource-drift --stack-name PortfolioStack --logical-resource-id MailIdentity4EC7C521 \
  --profile admin --region us-east-1 --output json \
  --query 'StackResourceDrift.{Status:StackResourceDriftStatus,Differences:PropertyDifferences}'
aws sesv2 get-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1 --output json \
  --query '{Verified:VerifiedForSendingStatus,Dkim:DkimAttributes.Status,Tokens:DkimAttributes.Tokens,MailFrom:MailFromAttributes,Tags:Tags,Default:ConfigurationSetName}'
```

- [ ] **[gate] G2:** Drift `IN_SYNC` with no differences. `Tokens` identical to `identity-before.json`. `Verified` is `true`, `Dkim` and `MailFrom.MailFromDomainStatus` are `SUCCESS`, `Tags` includes `project=portfolio`, and `Default` is null.
- **If drift is `MODIFIED`:** don't change the live identity. Fix the Task 1 constant to the live value (with its test), merge, and rebuild. The B7 change set will then also show one `Modify` on `MailIdentity4EC7C521` (`Replacement: False`) that writes the live value. The agent checks that the `Modify` touches only the drifted property. Repeat B6 after B7.

### B7: Records release (README › Releasing, with the console deletions)

- [ ] **[operator]** If `main` moved since B2, build again. **[agent]** Check that the new assembly's `Resources.MailIdentity4EC7C521` is identical to the one in `import-template.json` (`node.exe -e` deep-compare of the two files); otherwise expect `Modify` rows and review them.
- [ ] **[operator, prepare]** README › Releasing step 2. Record `change_set_arn`. Exit code 2 means an SES identity would be removed or replaced: **stop**.
- [ ] **[operator, execute]** Show the change set (README step 3 `describe-change-set`). **[agent]** Expected exactly 6 × `Add AWS::Route53::RecordSet` with the six record logical IDs. No row for `MailIdentity4EC7C521`, except a reviewed B6 drift fix or the Remaining question A change. No Lambda or IAM rows: the sender doesn't change here. No `Remove`, no `Replacement: True`. Rows from other merged work only if those commits explain them. Anything else: stop.
- [ ] **[operator, admin]** Freeze (`toolkit_keep FreezeAssets` with `FreezeAssets=true`; Execution model), then `AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"`. **[agent]** It must print `Verified …` and exit 0.
- [ ] **[gate] G3:** change set as expected, verification passed, both batch files reviewed against a fresh 0.4, restore file present, and a quiet time chosen. Operator says go.
- [ ] **[operator]** Run without pauses between commands. The records are missing from the delete until CloudFormation creates them (Decision 2).

```sh
aws cloudformation describe-change-set --change-set-name "$change_set_arn" --profile portfolio-execute --region us-east-1 \
  --output table --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]'   # must match the reviewed rows
chg=$(aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" \
  --change-batch "file://$WORKW/mail-records-delete.json" --profile admin --query ChangeInfo.Id --output text)
aws route53 wait resource-record-sets-changed --id "$chg" --profile admin
aws cloudformation execute-change-set --change-set-name "$change_set_arn" --profile portfolio-execute --region us-east-1
aws cloudformation wait stack-update-complete --stack-name PortfolioStack --profile portfolio-execute --region us-east-1
```

Known failure modes:

- `Tried to create resource record set … already exists` → a console record wasn't deleted (name, type or value mismatch). The stack rolls back. Follow the rollback below, then repeat B7 with a corrected batch from a fresh 0.4. An executed or failed change set can't be reused.
- `is not authorized to perform: route53:ChangeResourceRecordSets` → compare the denied record name with Task 3's patterns (normalized names: lowercase, no trailing dot). Add a test, then the policy change, then B1.
- **Rollback (the update failed after the console records were deleted).** CloudFormation deletes only the records it created; it never restores the console records.
  1. Wait for the stack to reach `UPDATE_ROLLBACK_COMPLETE`: `aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 --query 'Stacks[0].StackStatus' --output text`, every 30 s. Restoring earlier could let the rollback delete a restored record with the same name and value.
  2. Apply the restore: `aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --change-batch "file://$WORKW/mail-records-restore.json" --profile admin`, and `wait resource-record-sets-changed`.
  3. Run the B8 DNS checks.

  On `UPDATE_ROLLBACK_FAILED`: the recovery operator continues the rollback first, then restore. If that takes longer than 15 minutes, restore now with `UPSERT`, and re-run the B8 DNS checks after the rollback completes.

### B8: Verify and reopen

- [ ] **[agent]** Authoritative DNS (0.10 commands) for the 3 DKIM CNAMEs, `mail.` MX and TXT, and `_dmarc` TXT: each returns the 0.4 value.
- [ ] **[operator, admin]** `describe-stack-resources` (0.5) lists `MailIdentity4EC7C521` and the six records. Re-run the B6 `get-email-identity` now, after about 1 hour and after 24 hours. `Dkim` and `MailFromDomainStatus` must stay `SUCCESS`. (Drift detection doesn't support `AWS::Route53::RecordSet`, so the DNS answers are the evidence.)
- [ ] **[operator]** One live contact-form submission and the SES plan's B5 log check (`Stored message`, no `notification failed`). Reopen publication (`FreezeAssets=false`).
- [ ] **[gate] G4:** all of the above pass. Don't start Part C before G4.

---

## Part C — Switch the sender to the domain (Decision 3)

Skip Part C if 0.6 and `.env` show that the current sender already is `NEW_SENDER`.

- [ ] **C1 [operator, admin] Test send outside the Lambda**, from the new sender to the owner, through the stack's set:

```sh
aws sesv2 send-email --from-email-address "$NEW_SENDER" --destination "ToAddresses=$OWNER_EMAIL" \
  --content '{"Simple":{"Subject":{"Data":"SES domain identity test"},"Body":{"Text":{"Data":"Admin test send."}}}}' \
  --configuration-set-name PortfolioStack-contact-mail --profile admin --region us-east-1
```

`MessageRejected … not verified` means the domain identity isn't verified (sender) or the owner identity isn't (recipient). Follow the error protocol.

- [ ] **C2 [operator]** In the mail client, open the message source (Gmail: ⋮ → Show original). Paste the `Authentication-Results`, `Return-Path`, `From` and both `DKIM-Signature` header lines, with addresses redacted. **[agent]** Expected: `dkim=pass header.i=@iwamototech.ca` (plus a second `d=amazonses.com` signature), `spf=pass smtp.mailfrom=…@mail.iwamototech.ca`, `dmarc=pass (p=NONE …) header.from=iwamototech.ca`, and `Return-Path` at `mail.iwamototech.ca`. `spf` failing while `dkim` passes still passes DMARC; note it and check the MX.
- [ ] **[gate] G5:** C1 and C2 pass. Operator says go.
- [ ] **C3 [operator] Release with the new sender.**
  1. Set `SENDER_EMAIL=$NEW_SENDER` in `.env`. Build if `main` moved since B7; otherwise reuse that release.
  2. Prepare. Exit code 0.
  3. **[agent]** The change set has only `Modify` on the contact `AWS::Lambda::Function` (environment) and on its role's `AWS::IAM::Policy` (`ses:FromAddress`), both `Replacement: False`.
  4. Freeze and switch the boundary in one toolkit update: `update-stack --use-previous-template` with `$(toolkit_keep FreezeAssets SenderEmail) ParameterKey=FreezeAssets,ParameterValue=true ParameterKey=SenderEmail,ParameterValue="$NEW_SENDER"`. From here until execute, the boundary allows only the new sender, so notifications fail and the alarm may fire. Keep the window short.
  5. Verify, then execute.
- [ ] **C4 [operator]** One live form submission, the log check (SES plan B5), and C2's header paste for that email. **[agent]** Same expectations as C2. Then reopen publication.
- **Rollback for Part C:** repeat C3 with the previous sender. It needs no DNS work.

---

## Part D — SES production access (deferred, Decision 5)

Production access doesn't widen what the Lambda can send. The role and the boundary still require every recipient to be the owner (`ForAllValues:StringEquals ses:Recipients`), so M-01 stays closed until a reviewed IAM change.

- [ ] **D1 [agent]** Record the deferral in ROADMAP #6. The sandbox (200 messages per 24 hours, verified recipients) fits owner notifications.
- **For later (not run now): draft use case.** SES console (us-east-1) → Account dashboard → **Request production access**. Mail type: **Transactional**. Website URL: `https://iwamototech.ca`. Contact language: English.

> iwamototech.ca is a personal portfolio site. Its contact form stores each submission in S3 and sends one notification email to the site owner from an address on iwamototech.ca, which is verified with Easy DKIM, a custom MAIL FROM domain and DMARC (p=none). Volume is a few messages per day, well under 100. Today every message goes to the owner only, enforced by IAM conditions on the sending role. We request production access so we can later add an acknowledgement email to visitors who submit the form. It will have fixed content (no visitor-supplied text), at most one message per submission, per-address rate limits, and the account-level suppression list for bounces and complaints. We publish no marketing email and use no purchased or shared lists. Bounces and complaints are tracked through a configuration-set event destination with CloudWatch alarms that notify the owner.

- **What Phase 3's visitor acknowledgement will also need** (not built here): a separate Lambda role or a reviewed change to the `ses:Recipients` condition in both the role and the boundary; recipient-ownership checks or rate limits per address and per IP; fixed content (M-01); account suppression for `BOUNCE` and `COMPLAINT`; #10's bounce and complaint alarms (live); and DMARC moved toward `p=quarantine` after report review.

---

## Part E — Cleanup and retiring the email identities

- [ ] **[gate] G6:** Part C passed, at least 7 days of live notifications from `NEW_SENDER` have arrived (no `notification failed` in the logs), and the bounce and complaint alarms stayed `OK`.
- [ ] **E1 [operator, admin]** Delete the old **sender** email identity only if 0.6 showed that it differs from the owner address and it isn't on `iwamototech.ca`: `aws sesv2 delete-email-identity --email-identity "$SENDER_EMAIL" --profile admin --region us-east-1` (the old value). Rollback: `create-email-identity` and click the verification email.
- [ ] **E2** Keep the **owner** email identity while `ProductionAccessEnabled` is `false`: the sandbox needs it as a verified recipient.
- [ ] **E3 [agent]** Update ROADMAP #6 (✅ for the domain identity and sender; production access deferred) and this plan's checkboxes with the change-set ARNs and dates. Then PR it.
- Follow-ups, not in this plan: consider DMARC reporting and a stricter `p=` in a reviewed change, and apex `v=spf1 -all` if the apex never sends.
