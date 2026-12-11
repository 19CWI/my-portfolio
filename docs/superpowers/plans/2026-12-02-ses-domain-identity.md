# SES Domain Identity and Production Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Parts B–E are interactive: the operator runs AWS commands and pastes the output back, and the agent validates it. The agent never runs AWS commands itself.

**Goal:** `PortfolioStack` owns the existing SES domain identity for `iwamototech.ca` and its six mail records: three Easy DKIM CNAMEs, the custom MAIL FROM MX and SPF TXT records, and the DMARC TXT record. All seven are imported, not recreated, so nothing in SES or DNS changes: no new DKIM tokens, no verification window, no DNS gap. The sender is already the `noreply` address on the domain (Decision 10). Production access is deferred (Decision 5).

**Architecture:** A `MailDomain` construct is created only when `config.domain` is set. It declares:

- the `AWS::SES::EmailIdentity` (`Identity.domain(zoneName)`), with every attribute pinned to the live identity;
- the six `AWS::Route53::RecordSet`s explicitly, with the live names, values and TTL 300.

All seven carry `DeletionPolicy: Retain` and only literal properties. `Identity.publicHostedZone` isn't used: it hard-codes TTL 1800 and names the DKIM CNAMEs by identity attribute, and an import template can't resolve those attributes. The DKIM CNAME names come from `domain.dkimTokens` in `cdk.json` (public DNS data). Without tokens (a new identity), the CNAMEs fall back to the identity's attributes.

The rollout is one toolkit update, then one manual CloudFormation **IMPORT** change set that adds exactly these seven resources to the deployed template (Part B). After that, any normal release must show no rows for them, which proves the code equals the imported state.

`PortfolioToolkit` grants the execution permissions in a separate customer-managed policy, `portfolio-${Qualifier}-mail-domain-${AWS::Region}` (`infra/bootstrap/portfolio-mail-domain-policy.json`), attached to the execution role like the alarm policy. It holds:

- the identity's read and update handler actions on `identity/${DomainName}` (never create or delete);
- Route 53 changes limited to the DKIM, MAIL FROM and DMARC names and types, for later updates;
- `route53:ListHostedZones`, which the record read handler needs for the import and for drift detection.

The record read handler's other two actions, `GetHostedZone` and `ListResourceRecordSets`, are already in the inline `ReadHostedZone` statement. The workload boundary doesn't change.

**Tech Stack:** AWS CDK v2 (`aws-cdk-lib` 2.278.0 installed: `aws-ses` `EmailIdentity`/`DkimIdentity`, `aws-route53` `CfnRecordSet`/`MxRecord`/`TxtRecord`), CloudFormation resource import (CLI), Vitest + `aws-cdk-lib/assertions`, `node:test`, hand-written CloudFormation for the toolkit, AWS CLI v2 (operator only).

**Spec:** [ROADMAP.md #6](../../../ROADMAP.md) ("SES production access + domain identity (DKIM/SPF/DMARC)"), the Decisions below, the [SES configuration-set plan](2026-12-01-ses-configuration-set.md) (Part B is the release template) and the facts below. CDK behavior was checked against the installed `aws-cdk-lib` source and with synth. CloudFormation import behavior was checked against the CloudFormation User Guide on Context7, and the record handler permissions against the registry schema saved in Task 0.

## Open questions (operator decides before Part B)

_Resolved 2026-12-03: questions 1–5 are answered by the Decisions below, which supersede any text here that conflicts with them (for example the fallback sender and `dmarcReportUri`). They are kept as the record of what was asked._

1. **Adopt the existing domain identity into the stack, or leave it in the console?** _Recommended: adopt (this plan)._ After adoption, the prepare script's exit-code-2 guard protects the identity, and DMARC changes (adding `rua`, tightening `p=` later) go through reviewed change sets. The migration costs one release with a temporary fallback sender. If you choose to leave it in the console, skip Tasks 1–3 and Part B. Run Task 0, Part C (sender switch), Part D and Part E only, and make DMARC changes with a manual Route 53 `UPSERT`.
2. **Final sender address on the domain**, for example a `contact` or `noreply` address. The domain has no inbound MX, so nobody can reply to it. Replies already go to the visitor through `Reply-To`. The address lives only in `.env` and the toolkit's NoEcho `SenderEmail` parameter, never in git.
3. **DMARC aggregate reports (`rua`).** The domain can't receive mail (no apex MX). A `mailto:` at another domain (for example Gmail) only gets reports from receivers that find an external-destination authorization record (`iwamototech.ca._report._dmarc.<that domain>`), which Gmail doesn't publish. Options: (a) no `rua` for now, and keep `p=none` (default in this plan, and what's live today); (b) a DMARC reporting service that publishes the authorization record. Its address is not personal data, so it can go in `cdk.json`. (c) SES inbound receiving for a `dmarc` address on the domain, which is out of scope. The plan supports (a) and (b) through the optional `domain.dmarcReportUri`.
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

Open question 5 (order relative to #10) is resolved: #10 was deployed 2026-12-03 (`fdb0a3f`).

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

### Remaining questions

None open. Remaining question A was moot (`USE_DEFAULT_VALUE`), and Decision 9 replaced B (the records keep TTL 300).

## Findings that change the roadmap item (verified 2026-12-02)

- **Public DNS already has the MAIL FROM records and a DMARC record**, made outside CloudFormation (most likely by the SES console's "publish to Route 53"). `PortfolioStack` code created none of them before this plan.
- **A domain identity already exists in SES**, and the sender is an address on it (Decision 10).
- Name servers: `ns-1864.awsdns-41.co.uk`, `ns-1268.awsdns-30.org`, `ns-755.awsdns-30.net`, `ns-394.awsdns-49.com`. Query the authoritative servers (not `8.8.8.8`) when checking records.
- `ses:SendEmail` in the Lambda role and the boundary already allows `identity/*`; `ses:FromAddress` follows `SenderEmail`.
- The inline `DnsValidationAndAliases` statement allows only `CNAME`, `A` and `AAAA` at the domain, `www`, `_*.<domain>` and `_*.www.<domain>`. The mail record names and types need the new policy for any later change.
- `ManagedEmailIdentities` (6 actions) was never exercised in production. Not in scope; flagged for the reviewer.

### Verified 2026-12-03

- **Inline policy headroom.** The live inline policy is 8,492 characters (Task 0.9). The repo render resolves to 9,251. Adding the mail grants inline would approach or pass IAM's 10,240 aggregate limit, so they're a separate managed policy (about 1,700 characters; its limit is 6,144).
- **Import requirements** (CloudFormation User Guide, Context7):
  - a manual import needs a `DeletionPolicy` (any value) on each imported resource, an IMPORT change set with no creates, deletes or property changes, and identifiers in `--resources-to-import` whose values equal the template's properties;
  - stack-level tags are applied to imported resources at execute time, so the execution role needs `ses:TagResource` on the identity;
  - drift detection is recommended afterwards.
- **References between imported resources.** The manual-import docs don't say whether a property of one imported resource may `Fn::GetAtt` another resource in the same import. The automatic-import docs require static names ("Dynamic names (using !Ref or other functions) are not currently supported"), and CloudFormation must compare each identifier with the template before anything is read. So the DKIM CNAMEs use **literal** names and values, which certainly works. The cost: the three tokens live in `cdk.json`, and a new identity (new tokens) needs a `cdk.json` edit, with records replaced in a reviewed release.
- **`Identity.publicHostedZone` can't set the TTL** (installed 2.278.0, `aws-ses/lib/email-identity.js`). The DKIM records are `CfnRecordSet` with `ttl: "1800"` hard-coded, and the MAIL FROM `MxRecord`/`TxtRecord` get the default 30 minutes. Hence `Identity.domain` plus explicit records.
- **Record names.** CDK emits `Name` with a trailing dot (`mail.iwamototech.ca.`). That's also how `list-resource-record-sets` returns the live names (Task 0.4), and how B3 writes the import identifiers.
- **After merging toolkit-hardening (#11–#13, merge `16c48d2`).** The repo's inline application policy now resolves to 9,003 characters (`LegacyApiRetirement` removed, `aws:ResourceAccount` added). The mail grants (about 1,600 characters) would still pass 10,240 inline, so the separate managed policy stays; it resolves to 1,713 of 6,144. The minified release toolkit is 26,559 bytes. `ReadHostedZone`, `DnsValidationAndAliases` and the alarm policy are unchanged, and managed policies still attach through `Roles`. The prepare role's `CreateChangeSet` keeps its `ArnEquals` condition on `cloudformation:RoleArn`; the execute role keeps `ExecuteChangeSet`. All three operator trusts now require an absent external ID, so a profile with `external_id` fails to assume. `sts:TagSession` applies only to the file-publishing trust and doesn't touch B4/B5. Main's toolkit sources are unchanged since the R2 source commit `88fea5f`.
- **DKIM names pinned (review finding L-1).** `*._domainkey.${DomainName}` would let a compromised execution role publish its own DKIM selector and send DMARC-passing mail as the domain from outside AWS. `MailDkimRecords` now names exactly `${DkimToken1..3}._domainkey.${DomainName}`. The tokens are three String toolkit parameters (`[a-z0-9]{32}|unused`, default `unused`), and the rule `MailDomainDkimTokens` rejects an `unused` token once `DomainName` isn't `unused.invalid`. They must equal `cdk.json` `portfolio.domain.dkimTokens`: `infra/bootstrap/dkim-token-overrides.mjs` derives the deploy overrides from `cdk.json`, a policy test checks its output against `cdk.json`, the pattern and the rule, and B1's guard compares that output with the live identity. The minified toolkit is 27,651 bytes, and the mail policy resolves to 1,807 characters.
- **The synthesized records equal the live records.** The check synth's six mail records (name, type, TTL, values) are identical to `$WORK/mail-records-before.json`, and all seven resources are `Retain`.
- **Logical IDs** (pinned in `infra/test/portfolio-stack.test.ts`): `MailIdentity4EC7C521`, `MailDkimRecord1523D1070`, `MailDkimRecord26232ECD4`, `MailDkimRecord31D29CABA`, `MailMailFromMxE9ADAB79`, `MailMailFromSpf7A8C1C2A` and `MailDmarc4B2A0B50`. The three DKIM IDs are the fixture's; they depend only on construct paths (`Mail/DkimRecord1–3`), so they're the same in production.
- **Feature flags.** `infra/test/flag-decisions.ts` is untouched, and every batch test in `infra/test/feature-flags.test.ts` passes with the construct.
- **Template size.** The check synth with the seven resources is well under the 51,200-byte `--template-body` limit when minified. B3 refuses anything larger.

### Review findings (2026-12-03)

Independent differential review of the branch: no Critical, High or Medium findings.

- **L-1 (fixed, `a543c61`, `02a52fa`).** The DKIM grant `*._domainkey.${DomainName}` let the execution role publish any DKIM selector. It now names exactly the three token parameters (see Findings). Defaults are inert (`unused`, rejected by the rule on a real domain). Overrides come from `cdk.json` through the tested helper.
- **I-1 (no change).** DMARC `p=none` with no `rua` is Decision 4, and it mirrors the live record.
- **I-2 (no change).** The role can update the identity's DKIM signing, feedback forwarding and MAIL FROM, and the records. These are the minimum CloudFormation's update handlers need (read and update only, never create or delete).
- **I-3 (no change).** One statement per record name and type works because each `AWS::Route53::RecordSet` is its own `ChangeResourceRecordSets` call, the same pattern as `DnsValidationAndAliases`. A batch that mixed names from two statements would be denied, so it fails closed.

## Global Constraints

- Region `us-east-1`. AWS profile `admin` for operator reads and toolkit changes. `portfolio-prepare` creates change sets (release and import), and `portfolio-execute` executes them, as in [README › Releasing](../../../README.md#releasing).
- The identity and the six records mirror the live resources exactly (Task 0, Decision 9), and all seven are `Retain` with literal properties. A change to any value is a reviewed update of the live resource in a normal release, never a console edit.
- DMARC `v=DMARC1; p=none;` (no `rua`, Decision 4). No identity default configuration set. No `deleteExisting` on records.
- The validation stack (`domain: null`) gets no mail resources. No new application-stack parameters, env vars or boundary statements. `DomainConfig` gains only `dkimTokens`. The toolkit gains only `DkimToken1`–`DkimToken3` (L-1), which must equal `cdk.json` `dkimTokens`.
- `infra/test/flag-decisions.ts` stays untouched, and `infra/test/feature-flags.test.ts` must pass unchanged. The toolkit JSON uses `arn:${AWS::Partition}`; the CDK code adds no ARNs.
- Never write an email address or the hosted zone ID into a repository file, test, commit message or this plan. Tests use `example.com` and the fixture zone.
- Full gate before each commit: `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check`. Counts after the toolkit-hardening merge and the L-1 fix: tools 89, infra 82, frontend 107, backend 21.
- Toolkit deploys and freezes follow [infra/bootstrap/README.md › Update the toolkit](../../../infra/bootstrap/README.md#update-the-toolkit): a compact template (`write_inline_toolkit` or `fetch_toolkit_template`), `deploy --no-execute-changeset`, `review_toolkit_change_set`, then execute only the reviewed ARN. No toolkit template update while a `PortfolioStack` change set, including the import change set, waits to be executed.
- Landing order (Decision 7): toolkit-hardening's R1/R2 must be complete before B1. Main records both as deployed on 2026-12-03 ([rollout evidence](2026-12-02-toolkit-hardening.md#rollout-evidence-2026-12-03)). B1's guard checks the live toolkit itself, so it stops if R2 isn't live and passes only when the release adds nothing but the mail policy.

## Review Focus

1. **The import change set contains anything besides the seven imports.** Covered: B3 builds it from the live template plus exactly the seven resources, and B4 requires exactly seven `Import` rows and nothing else.
2. **An imported resource doesn't match its template.** Import doesn't compare properties. Covered: B3 compares the identity with `identity-before.json` and each record with `mail-records-before.json` (name, type, TTL, values) before the import. B6 runs drift detection on all seven.
3. **A later release would change an imported resource.** Covered: B7 requires a release with no rows for the seven.
4. **A Route 53 condition that's too broad or too narrow.** Covered: Task 3's (name, type) evaluator across every execution-role policy.
5. **Switching the zone import changes the certificate or alias records.** Covered: Task 2's characterization test.
6. **`route53:ListHostedZones` on `"*"`.** The action has no resource-level permissions. It only lists zone names and IDs, and the record read handler requires it. It's pinned by a test.
7. **The execution role can create or delete the domain identity.** Covered: Task 3 asserts no `ses:CreateEmailIdentity`/`ses:DeleteEmailIdentity` on `identity/${DomainName}`, and the prepare script's exit-code-2 guard flags any `Remove` or replacement of an `AWS::SES::EmailIdentity`.

---

## Execution model

Each step is labelled:

- **[agent]**: the agent runs it locally, without AWS credentials (tests, `pnpm check`, public DNS lookups, parsing pasted output, local scripts on files the operator saved).
- **[operator]**: the operator runs it with the named profile and pastes the full output back. The agent then validates it and states pass or fail before the next step.
- **[gate]**: a stop/go decision. The agent states the evidence. The operator says "go" explicitly.

Shell: Git Bash (as in the README). Use `node.exe` for local scripts, and files rather than pipes (Git Bash's `node` alias can't read pipes). Before Part B, the operator exports these in the shell, never in a committed file:

- `OWNER_EMAIL`, `SENDER_EMAIL` (current) and `NEW_SENDER` (Decision 3);
- `HOSTED_ZONE_ID` (bare `Z…`);
- `WORK=~/portfolio-releases/ses-domain` (`mkdir -p "$WORK"`; durable, since it holds the Task 0 outputs and the import files) and `WORKW=$(cygpath -m "$WORK")` (the Windows form, for `file://` arguments).

Toolkit helpers (admin): define `write_inline_toolkit`, `fetch_toolkit_template` and `review_toolkit_change_set` exactly as in the [toolkit-hardening helper block](2026-12-02-toolkit-hardening.md#step-2-operator-read-only-infrastructure-preflight-physical-ids-toolkit-state-standard-template) (only its function definitions; skip its preflight checks). B1 uses them, and so do the freezes in README › Releasing step 3. The sender change that needed a parameter-only helper is skipped (Decision 10).

## Error-resolution protocol

On any non-zero exit, unexpected output or failed gate:

1. **Stop.** Don't run the next command. Don't retry, even if it "looks transient".
2. **Operator pastes the full output**, plus the command exactly as run. Redact email addresses as `<owner>`/`<sender>`.
3. **Agent classifies it** into one of these and says which:
   - **Toolkit policy denial:** `cdk-portfolio-cfn-exec-role… is not authorized to perform: <action> on resource: <arn>`. Find the missing action or condition in the Task 0.7 output and the Task 3 statements. The fix is a test plus a policy change, then a toolkit redeploy (B1), then a fresh change set. Never a wildcard.
   - **Import failure:** the change set fails to create, or the stack ends `IMPORT_ROLLBACK_COMPLETE`. The live identity is untouched and mail is unaffected. Usually a missing read or tag action (above), a template that changed, or an identifier mismatch. Rebuild from a fresh `get-template` (B3).
   - **Drift:** B6 shows `MODIFIED`. See B6.
   - **Change-set failure or rollback:** the stack is in `UPDATE_ROLLBACK_COMPLETE`/`UPDATE_ROLLBACK_FAILED`. Run the README failed-events query. `UPDATE_ROLLBACK_FAILED` follows [operator setup › Prepare, freeze and execute](../../../infra/bootstrap/README.md#prepare-freeze-and-execute).
   - **DNS conflict:** `Tried to create resource record set … but it already exists`, or two records at one name.
   - **DKIM or MAIL FROM status change:** `DkimAttributes.Status` or `MailFromDomainStatus` isn't `SUCCESS`. Compare tokens and values with the authoritative DNS answers.
   - **SES sandbox or verification rejection:** `MessageRejected: Email address is not verified. The following identities failed the check…`. Work out which side failed (sender or recipient).
   - **Other:** describe the symptom and don't guess.
4. **Diagnose with superpowers:systematic-debugging** (evidence, hypothesis, minimal check) before proposing any fix. Propose one fix, with what it changes and how to undo it, and wait for the operator's go.
5. **Rollback criteria:** roll back instead of fixing forward when owner notifications have failed for more than 30 minutes, when mail DNS records have been missing for more than 15 minutes (fallback path only), when a fix would need an unreviewed IAM change, or when CloudFormation is in `UPDATE_ROLLBACK_FAILED`. Each Part states its rollback.

---

## Task 0: Read-only facts the code and rollout depend on

_Done 2026-12-03; the results are under "Decisions after Task 0". Re-run 0.2, 0.4 and 0.5 in B0._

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

- [ ] **0.4 [operator, admin] Mail-related records in the zone** (the reference for B3's record comparison)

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

## Part A — Code changes (branch `worktree-ses-domain-identity`) — implemented

Each task was done test-first and passed the full gate before its commit.

- **Task 1 — `MailDomain` construct** (`infra/lib/constructs/mail-domain.ts`, `infra/test/mail-domain.test.ts`; `d42b771`, reworked in `f247d58`):
  - `IMPORTED_IDENTITY` holds every live value in one block: MAIL FROM behavior, DKIM signing, next key length, feedback forwarding, the DMARC value and the 300-second TTL.
  - The identity is declared with `Identity.domain(zone.zoneName)`. `DkimRecord1–3` are `CfnRecordSet`s named `<token>._domainkey.<zone>.` with value `<token>.dkim.amazonses.com`. `MailFromMx` is an `MxRecord` (`10 feedback-smtp.<region>.amazonses.com`), `MailFromSpf` is a `TxtRecord` (`v=spf1 include:amazonses.com ~all`) and `Dmarc` is a `TxtRecord`. All have TTL 300, and all seven resources are `Retain`.
  - `dkimTokens` must be three 32-character lowercase tokens. Without tokens, the CNAMEs use the identity's `DkimDNSTokenName/Value1–3`.
  - Tests cover the identity attributes, `Retain` on all seven, literal properties only, each record's exact properties, the record count, the no-token fallback and token validation.
- **Task 2 — stack wiring** (`infra/lib/portfolio-stack.ts`, `infra/lib/config.ts`, `infra/cdk.json`, `infra/test/portfolio-stack.test.ts`; `b4b2766`, reworked in `f247d58`):
  - `PublicHostedZone.fromPublicHostedZoneAttributes` replaces `HostedZone.fromHostedZoneAttributes` (same ID and attributes).
  - `new MailDomain(this, 'Mail', { zone, dkimTokens: config.domain.dkimTokens })`.
  - `DomainConfig.dkimTokens`, with the three live tokens in `cdk.json`.
  - Tests: the certificate and four alias records are pinned unchanged, and the seven mail logical IDs are pinned. Without a domain there are no mail resources and no records.
- **Task 3 — toolkit** (`infra/bootstrap/portfolio-mail-domain-policy.json`, `toolkit.mjs`, `infra/bootstrap/README.md`, `policy.test.mjs`; `3ebea32`, extended in `f247d58`):
  - `MailDomainProvisioningPolicy` contains these Sids:
    - `ContactDomainIdentity`: read ∪ update handler actions (9; the same as Task 0.7) on `identity/${DomainName}`;
    - `MailDkimRecords`, `MailFromRecords` and `DmarcRecord`, scoped by name and type for later changes. `MailDkimRecords` names exactly `${DkimToken1..3}._domainkey.${DomainName}` (L-1, `a543c61`). `infra/bootstrap/dkim-token-overrides.mjs` derives the deploy overrides from `cdk.json` (`02a52fa`). The new parameters `DkimToken1`–`DkimToken3` (pattern `[a-z0-9]{32}|unused`, default `unused`) and the rule `MailDomainDkimTokens` reject the defaults on a real domain;
    - `FindHostedZonesForRecordImport`: `route53:ListHostedZones` on `"*"`.
  - Tests cover the policy's attachment and Sids, the identity actions (no create or delete anywhere), the (name, type) evaluator (the three pinned DKIM names are allowed; other selectors, `*`, nested and sibling-zone names are denied), the token pattern and rule, the `cdk.json` tokens against the parameters, the size limit, and the record read permissions (`ListHostedZones` here; `GetHostedZone` and `ListResourceRecordSets` in the inline `ReadHostedZone`).
- **Task 4 — docs** (`37e55d0`, updated in `f247d58`): README Custom domain section and `.env` table, `.env.example`, `infra/bootstrap/README.md`, and ROADMAP #6 → 🔜.
- **Remaining:** a whole-branch review (superpowers:requesting-code-review), then push and a PR to `main`. The owner merges. Releases build only from `main`.

---

## Part B — Import the identity and its six records (operator runs; agent validates)

Order: B0 → B1 (toolkit) → B2 (build) → B3 (import template) → B4 (IMPORT change set) → B5 (execute) → B6 (drift) → B7 (a normal release proves no difference). An import has no assets and changes no properties, so it needs no freeze or release verification. If B4 shows that CloudFormation won't import the records, follow the Fallback section.

### B0: Pre-flight

- [ ] **[operator]** Re-run 0.2, 0.4 and 0.5, writing to new files (`identity-now.json`, `mail-records-now.json`), plus:

```sh
aws cloudformation list-change-sets --stack-name PortfolioStack --profile admin --region us-east-1 \
  --query 'Summaries[].[ChangeSetName,Status,ExecutionStatus]' --output table
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 --output json \
  --query 'Stacks[0].Parameters[?ParameterKey!=`OwnerEmail` && ParameterKey!=`SenderEmail`]' > "$WORK/toolkit-params.json"
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 --output table \
  --query 'Stacks[0].{Status:StackStatus,Version:Outputs[?OutputKey==`BootstrapVersion`]|[0].OutputValue}'
```

Paste the table output and `toolkit-params.json`.

- [ ] **[agent]** The new files equal the Task 0 files. `PortfolioStack` still owns only the four alias records, and no change set is waiting to execute. `PortfolioToolkit` is `UPDATE_COMPLETE` at version `34`, `FreezeAssets` and `AllowWildcardIds` are `false`, none of the five IDs is `*`, there's no `LegacyHttpApiId`, and there's no `DkimToken1`–`DkimToken3` yet. If any of that fails, R2 isn't live (or was changed): stop and ask the owner. Don't start B1.

### B1: Redeploy `PortfolioToolkit` (admin), with the landing-order guard

- [ ] **[agent]** Write `$WORK/toolkit-guard.mjs`:

```js
// node.exe toolkit-guard.mjs <live-template> <release-template> <toolkit-parameters> <dkim-overrides> <identity-now>
import { readFileSync } from 'node:fs';
const [livePath, releasePath, paramsPath, overridesPath, identityPath] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const live = read(livePath);
const release = read(releasePath);
const params = Object.fromEntries(read(paramsPath).map((p) => [p.ParameterKey, p.ParameterValue]));
const MAIL = 'MailDomainProvisioningPolicy';
const TOKEN_PARAMETERS = ['DkimToken1', 'DkimToken2', 'DkimToken3'];
const TOKEN_RULE = 'MailDomainDkimTokens';
const IDS = [
  'DistributionId',
  'OriginRequestPolicyId',
  'SiteOacId',
  'ContactOacId',
  'CertificateId',
];
// dkim-overrides is the output of infra/bootstrap/dkim-token-overrides.mjs (tested against cdk.json).
const overrides = readFileSync(overridesPath, 'utf8').trim().split(/\s+/);
const overrideTokens = TOKEN_PARAMETERS.map((name, index) =>
  overrides[index]?.startsWith(`${name}=`) ? overrides[index].slice(name.length + 1) : null,
);
const sesTokens = read(identityPath).DkimAttributes?.Tokens ?? [];
// Toolkit-hardening R2 left these marks on the live template (its Tasks 3-5).
const r2 = {
  bootstrapVersion: live.Resources.BootstrapVersion?.Properties?.Value ?? null,
  allowWildcardIdsParameter: Object.hasOwn(live.Parameters, 'AllowWildcardIds'),
  narrowResourceIdsRule: Boolean(live.Rules?.NarrowResourceIds),
  legacyHttpApiIdParameter: Object.hasOwn(live.Parameters, 'LegacyHttpApiId'),
};
const r2Deployed =
  r2.bootstrapVersion === '34' &&
  r2.allowWildcardIdsParameter &&
  r2.narrowResourceIdsRule &&
  !r2.legacyHttpApiIdParameter;
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .toSorted()
            .map((k) => [k, canonical(value[k])]),
        )
      : value;
const withoutMail = structuredClone(release);
delete withoutMail.Resources[MAIL];
for (const name of TOKEN_PARAMETERS) delete withoutMail.Parameters[name];
delete withoutMail.Rules?.[TOKEN_RULE];
const added = (section) =>
  Object.keys(release[section] ?? {}).filter((k) => !Object.hasOwn(live[section] ?? {}, k));
const removed = (section) =>
  Object.keys(live[section] ?? {}).filter((k) => !Object.hasOwn(release[section] ?? {}, k));
const report = {
  r2,
  r2Deployed,
  allowWildcardIds: params.AllowWildcardIds ?? null,
  wildcardIds: IDS.filter((id) => params[id] === '*'),
  freezeAssets: params.FreezeAssets ?? null,
  addedResources: added('Resources'),
  removedResources: removed('Resources'),
  addedParameters: added('Parameters'),
  removedParameters: removed('Parameters'),
  addedRules: added('Rules'),
  identicalApartFromMailPolicy:
    JSON.stringify(canonical(live)) === JSON.stringify(canonical(withoutMail)),
  overrideTokens,
  overridesEqualSesTokens:
    overrides.length === 3 && JSON.stringify(overrideTokens) === JSON.stringify(sesTokens),
};
console.log(JSON.stringify(report, null, 2));
const stop = (why) => {
  console.error(`STOP: ${why}`);
  process.exit(1);
};
if (!r2Deployed) {
  stop(
    'the live toolkit is not toolkit-hardening R2. Finish that plan (R1, the legacy API inventory, R2, B3 smoke checks), then redo B0 and B1.',
  );
}
if (report.allowWildcardIds !== 'false' || report.wildcardIds.length > 0) {
  stop(
    'AllowWildcardIds must be false and all five IDs narrowed. Resolve that with a reviewed toolkit update first.',
  );
}
if (report.freezeAssets !== 'false') stop('FreezeAssets must be false.');
if (
  report.addedResources.join() !== MAIL ||
  report.removedResources.length > 0 ||
  report.addedParameters.join() !== TOKEN_PARAMETERS.join() ||
  report.removedParameters.length > 0 ||
  report.addedRules.join() !== TOKEN_RULE
) {
  stop(
    'the release toolkit must add only MailDomainProvisioningPolicy, DkimToken1-3 and MailDomainDkimTokens.',
  );
}
if (!report.identicalApartFromMailPolicy) {
  stop(
    'the live toolkit differs from the release render beyond the mail policy. Diff the files; that change needs its own reviewed rollout.',
  );
}
if (!report.overridesEqualSesTokens) {
  stop(
    'the cdk.json DKIM tokens (dkim-overrides) differ from the live identity tokens. Fix cdk.json first.',
  );
}
console.log(
  'PASS: R2 is live, and the release adds only the mail policy and the live DKIM tokens.',
);
```

- [ ] **[operator]** From the release commit (`main` with Part A merged), with the helpers defined, render the compact release template, save the compact live template (also the rollback copy), derive the DKIM token overrides from `cdk.json`, and run the guard:

```sh
node.exe infra/bootstrap/toolkit.mjs "$WORK/toolkit-review.json"
write_inline_toolkit "$WORK/toolkit.json" < "$WORK/toolkit-review.json"
fetch_toolkit_template "$WORK/toolkit-live.json"
node.exe infra/bootstrap/dkim-token-overrides.mjs > "$WORK/dkim-overrides.txt" && cat "$WORK/dkim-overrides.txt"
node.exe "$WORK/toolkit-guard.mjs" "$WORK/toolkit-live.json" "$WORK/toolkit.json" "$WORK/toolkit-params.json" \
  "$WORK/dkim-overrides.txt" "$WORK/identity-now.json"; echo "exit=$?"
```

- [ ] **[agent] Landing-order guard.** Pass only on `PASS` with `exit=0`: R2's marks are on the live template (version `34`, `AllowWildcardIds` and `NarrowResourceIds`, no `LegacyHttpApiId`), `addedResources` is `["MailDomainProvisioningPolicy"]`, `addedParameters` is `["DkimToken1","DkimToken2","DkimToken3"]`, `addedRules` is `["MailDomainDkimTokens"]`, nothing is removed, `identicalApartFromMailPolicy` is `true` and `overridesEqualSesTokens` is `true`. `dkim-overrides.txt` holds the three `cdk.json` tokens in order. The guard compares key-sorted JSON, so key order can't fail it. Both helpers enforce 51,200 bytes. On any `STOP`, don't deploy:
  - not R2 (toolkit-hardening merged but R2 not deployed, or rolled back): finish that plan's Part B (R1, the legacy API inventory, R2, B3 smoke checks), then redo B0 and B1. Deploying this render would carry R2's changes unreviewed;
  - R2 live but other differences: diff `toolkit-live.json` and `toolkit.json`. A toolkit change merged after `88fea5f`, or live drift, needs its own reviewed rollout first;
  - tokens: if `cdk.json` differs from the live identity, fix `cdk.json` (and the Part A tests) first. Never pass tokens by hand.
- [ ] **[operator]** Create the toolkit change set without executing it, then review it:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$WORK/toolkit.json" \
  --parameter-overrides $(cat "$WORK/dkim-overrides.txt") \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1
read -r -p 'Paste the new toolkit change-set ARN: ' toolkit_change_set_arn
review_toolkit_change_set "$toolkit_change_set_arn"
```

- [ ] **[agent]** Pass only if:
  - the deploy printed a new change-set ARN (no ARN means no change: stop);
  - `Params` equal `toolkit-params.json` plus exactly `DkimToken1`–`DkimToken3` with the values in `dkim-overrides.txt` (the five IDs, `AllowWildcardIds=false` and `FreezeAssets=false` are unchanged). Without the overrides the rule rejects the stack update, so the deploy prints no ARN;
  - `Changes` is exactly one row: `Add` `MailDomainProvisioningPolicy` `AWS::IAM::ManagedPolicy`. Attaching it through `Roles` doesn't modify `CloudFormationExecutionRole`.

  Otherwise: `aws cloudformation delete-change-set --change-set-name "$toolkit_change_set_arn" --profile admin --region us-east-1`, and stop.

- [ ] **[operator]** Execute only the reviewed ARN, then check:

```sh
aws cloudformation execute-change-set --change-set-name "$toolkit_change_set_arn" --profile admin --region us-east-1
aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit --profile admin --region us-east-1
acct=$(aws sts get-caller-identity --profile admin --query Account --output text)
aws iam list-attached-role-policies --role-name "cdk-portfolio-cfn-exec-role-$acct-us-east-1" --profile admin \
  --query 'AttachedPolicies[].PolicyName' --output text
```

Expected: `portfolio-portfolio-alarms-us-east-1` and `portfolio-portfolio-mail-domain-us-east-1`. Rollback, if the agent asks for it: the same review steps with `$WORK/toolkit-live.json` and no overrides. The change set has exactly one row, `Remove` `MailDomainProvisioningPolicy`, and `Params` lose `DkimToken1`–`DkimToken3`. Don't roll back after B5 while the stack owns the imported records: the role would lose the record and identity grants that later releases and drift fixes need.

### B2: Build

- [ ] **[operator]** README › Releasing step 1 (the release workflow sets the real `HOSTED_ZONE_ID`). Record `run_id`, `commit`, `assembly_sha256` and `release_dir`. B3 takes the seven resources from `$release_dir/assembly/PortfolioStack.template.json`.

### B3: Build the import template

- [ ] **[agent]** Write `$WORK/build-import.mjs`:

```js
// node.exe build-import.mjs <live-template> <release-template> <identity-before> <records-before> <hosted-zone-id> <out-template> <out-resources> [--identity-only]
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const [livePath, releasePath, identityPath, recordsPath, zoneId, outTemplate, outResources, mode] =
  args;
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const live = read(livePath);
const release = read(releasePath);
const before = read(identityPath);
const recordsBefore = read(recordsPath);
const IDENTITY = 'MailIdentity4EC7C521';
const RECORDS = [
  'MailDkimRecord1523D1070',
  'MailDkimRecord26232ECD4',
  'MailDkimRecord31D29CABA',
  'MailMailFromMxE9ADAB79',
  'MailMailFromSpf7A8C1C2A',
  'MailDmarc4B2A0B50',
];
const fail = (message) => {
  throw new Error(message);
};
const extra = Object.keys(release.Resources).filter(
  (id) => id.startsWith('Mail') && id !== IDENTITY && !RECORDS.includes(id),
);
if (extra.length) fail('Unexpected mail resources in the release template: ' + extra);
for (const [id, type] of [
  [IDENTITY, 'AWS::SES::EmailIdentity'],
  ...RECORDS.map((r) => [r, 'AWS::Route53::RecordSet']),
]) {
  const resource = release.Resources[id];
  if (resource?.Type !== type) fail(`${id}: expected ${type} in the release template`);
  if (id in live.Resources) fail(`${id} is already in the stack`);
  if (resource.DeletionPolicy !== 'Retain') fail(`${id}: DeletionPolicy must be Retain`);
  if (/"(Ref|Fn::[A-Za-z]+)"/.test(JSON.stringify(resource.Properties)))
    fail(`${id}: properties must be literals`);
}
const p = release.Resources[IDENTITY].Properties;
const pairs = [
  ['EmailIdentity', p.EmailIdentity, 'iwamototech.ca'],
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
  fail('Identity differs from the live identity: ' + JSON.stringify(mismatches));
const key = (name, type, ttl, values) => JSON.stringify([name, type, String(ttl), values]);
const liveKeys = recordsBefore.map((r) => {
  if (r.SetIdentifier || r.AliasTarget) fail(`${r.Name} ${r.Type}: not a simple record`);
  return key(
    r.Name,
    r.Type,
    r.TTL,
    r.ResourceRecords.map((v) => v.Value),
  );
});
const templateKeys = RECORDS.map((id) => {
  const r = release.Resources[id].Properties;
  if (r.HostedZoneId !== zoneId) fail(`${id}: HostedZoneId is not the given zone`);
  if (r.SetIdentifier || r.AliasTarget) fail(`${id}: not a simple record`);
  return key(r.Name, r.Type, r.TTL, r.ResourceRecords);
});
if (JSON.stringify(liveKeys.toSorted()) !== JSON.stringify(templateKeys.toSorted())) {
  fail(
    'Records differ from the live records:\n' +
      JSON.stringify({ live: liveKeys.toSorted(), template: templateKeys.toSorted() }, null, 2),
  );
}
const ids = mode === '--identity-only' ? [IDENTITY] : [IDENTITY, ...RECORDS];
const body = JSON.stringify({
  ...live,
  Resources: {
    ...live.Resources,
    ...Object.fromEntries(ids.map((id) => [id, release.Resources[id]])),
  },
});
if (Buffer.byteLength(body) > 51200) fail(body.length + ' bytes: over the --template-body limit');
const identifier = (id) => {
  const r = release.Resources[id];
  return id === IDENTITY
    ? { EmailIdentity: r.Properties.EmailIdentity }
    : { HostedZoneId: r.Properties.HostedZoneId, Name: r.Properties.Name, Type: r.Properties.Type };
};
writeFileSync(outTemplate, body);
writeFileSync(
  outResources,
  JSON.stringify(
    ids.map((id) => ({
      ResourceType: release.Resources[id].Type,
      LogicalResourceId: id,
      ResourceIdentifier: identifier(id),
    })),
  ),
);
console.log(
  JSON.stringify(
    {
      imports: ids.map((id) => [
        id,
        identifier(id).EmailIdentity ?? `${identifier(id).Name} ${identifier(id).Type}`,
      ]),
      bytes: body.length,
    },
    null,
    2,
  ),
);
```

`SetIdentifier` is left out of the record identifiers: these are simple records, and the property is absent from the template and from the live records. If CloudFormation insists on it, B4's change-set creation fails with that message and changes nothing.

- [ ] **[operator, prepare]** Fetch the deployed template and build:

```sh
aws cloudformation get-template --stack-name PortfolioStack --template-stage Original --profile portfolio-prepare --region us-east-1 \
  --query TemplateBody --output json > "$WORK/stack-live.json"
aws cloudformation describe-stacks --stack-name PortfolioStack --profile portfolio-prepare --region us-east-1 \
  --query 'Stacks[0].StackStatus' --output text
node.exe "$WORK/build-import.mjs" "$WORK/stack-live.json" "$release_dir/assembly/PortfolioStack.template.json" \
  "$WORK/identity-before.json" "$WORK/mail-records-before.json" "$HOSTED_ZONE_ID" \
  "$WORK/import-template.json" "$WORK/import-resources.json"
```

- [ ] **[agent]** Pass if the status is `UPDATE_COMPLETE` (or `CREATE_COMPLETE`) and the script throws nothing. It must print seven imports: `MailIdentity4EC7C521 iwamototech.ca`, the three `<token>._domainkey.iwamototech.ca. CNAME`, `mail.iwamototech.ca. MX`, `mail.iwamototech.ca. TXT` and `_dmarc.iwamototech.ca. TXT`, with `bytes` < 51,200.

### B4: Create the IMPORT change set (prepare profile)

- [ ] **[operator, prepare]** The prepare role may create change sets only with the execution role, so pass it explicitly. Every stack parameter is `UsePreviousValue`, and there are no `--tags`.

```sh
acct=$(aws sts get-caller-identity --profile portfolio-prepare --query Account --output text)
params=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile portfolio-prepare --region us-east-1 \
  --query 'Stacks[0].Parameters[].ParameterKey' --output text | tr '\t' '\n' | sed 's/.*/ParameterKey=&,UsePreviousValue=true/' | tr '\n' ' ')
import_arn=$(aws cloudformation create-change-set --stack-name PortfolioStack --change-set-type IMPORT \
  --change-set-name "portfolio-import-mail-domain-$(date +%Y%m%d%H%M)" \
  --template-body "file://$WORKW/import-template.json" --resources-to-import "file://$WORKW/import-resources.json" \
  --parameters $params --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND \
  --role-arn "arn:aws:iam::$acct:role/cdk-portfolio-cfn-exec-role-$acct-us-east-1" \
  --profile portfolio-prepare --region us-east-1 --query Id --output text); echo "$import_arn"
aws cloudformation wait change-set-create-complete --change-set-name "$import_arn" --profile portfolio-prepare --region us-east-1
```

- [ ] **[operator, execute]** Show it:

```sh
aws cloudformation describe-change-set --change-set-name "$import_arn" --profile portfolio-execute --region us-east-1 --output json \
  --query '{Status:Status,Reason:StatusReason,Execution:ExecutionStatus,Changes:Changes[].ResourceChange.{Action:Action,Type:ResourceType,Id:LogicalResourceId,Physical:PhysicalResourceId}}'
```

- [ ] **[agent]** Pass only if all of these hold:
  - `Status` is `CREATE_COMPLETE` and `Execution` is `AVAILABLE`;
  - `Changes` has exactly seven entries, all `Import`: `MailIdentity4EC7C521` (`AWS::SES::EmailIdentity`, `iwamototech.ca`) and the six record IDs (`AWS::Route53::RecordSet`).

  Anything else: don't execute. Delete the change set (`aws cloudformation delete-change-set --change-set-name "$import_arn" --profile portfolio-prepare --region us-east-1`) and follow the error protocol. If the creation fails or `StatusReason` says that `AWS::Route53::RecordSet` can't be imported, or rejects the record identifiers, go to the Fallback section.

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
- **If it fails** (`IMPORT_ROLLBACK_COMPLETE`): the stack is back on its previous template, and the identity and records are untouched, so mail and DNS are unaffected. Classify the failure. Usually it's a missing read or tag action; fix it in Task 3, then B1, then repeat B3–B5 from a fresh `get-template`.
- **Undo after success** (only if needed): a normal release without the construct shows `Remove` rows. The prepare script exits 2 for the identity, and `Retain` leaves all seven resources in place.

### B6: Drift and state after the import (admin)

- [ ] **[operator, admin]**

```sh
for id in MailIdentity4EC7C521 MailDkimRecord1523D1070 MailDkimRecord26232ECD4 MailDkimRecord31D29CABA \
  MailMailFromMxE9ADAB79 MailMailFromSpf7A8C1C2A MailDmarc4B2A0B50; do
  aws cloudformation detect-stack-resource-drift --stack-name PortfolioStack --logical-resource-id "$id" \
    --profile admin --region us-east-1 --output json \
    --query 'StackResourceDrift.[LogicalResourceId,StackResourceDriftStatus,PropertyDifferences]' || echo "$id: drift detection failed"
done
aws sesv2 get-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1 --output json \
  --query '{Verified:VerifiedForSendingStatus,Dkim:DkimAttributes.Status,Tokens:DkimAttributes.Tokens,MailFrom:MailFromAttributes,Tags:Tags,Default:ConfigurationSetName}'
```

- [ ] **[agent]** Then query the authoritative DNS (0.10 commands) for all six records.
- [ ] **[gate] G2:**
  - The identity is `IN_SYNC` with no differences. Its tokens equal `identity-before.json`, `Verified` is `true`, `Dkim` and `MailFromDomainStatus` are `SUCCESS`, `Tags` includes `project=portfolio`, and `Default` is null.
  - Each record is `IN_SYNC`. If CloudFormation reports `NOT_CHECKED` or that drift detection isn't supported for `AWS::Route53::RecordSet` (the import table lists no drift support for it), record that. B3's comparison and the DNS answers are the evidence instead.
  - DNS answers equal `mail-records-before.json`.
- **If anything is `MODIFIED`:** don't change the live resource. Fix the code (`IMPORTED_IDENTITY` or `cdk.json` `dkimTokens`) with its test, merge and rebuild. B7's change set then shows `Modify` (`Replacement: False`) only on that resource and only for the drifted property. Review it, execute it, and repeat B6.

### B7: A normal release shows no difference

- [ ] **[operator]** README › Releasing steps 1–2 (build from current `main`; prepare). Exit code 2 means an SES identity would be removed or replaced: **stop**.
- [ ] **[agent]** Pass if either of these holds:
  - **There are no other changes:** CDK reports that the stack has no changes and no change set is prepared (the prepare script then stops at `describe-change-set`). Record the output.
  - **Other merged work changes something:** the change set has **no row** for any of the seven mail logical IDs, and every other row is explained by those commits. Then finish README steps 3–4 for that release.

  A row on a mail resource, other than a reviewed B6 drift fix, means the code differs from the imported state. Stop and diagnose.

- [ ] **[operator]** One live contact-form submission and the SES plan's B5 log check (`Stored message`, no `notification failed`).
- [ ] **[gate] G3:** B6 and B7 passed. #6's domain-identity work is done.

### Fallback: if CloudFormation won't import the records (Decision 8)

_Taken on 2026-12-03: see Part B evidence._

B4 fails or shows anything other than seven `Import` rows because of the records. Then delete the change set and import the identity alone:

- Re-run B3 with `--identity-only` as the last argument (the script still compares all six records with the live ones). In B4, expect exactly one `Import` row (`MailIdentity4EC7C521`).
- Add the records with a normal release, following Decision 2 and the records release (B7) of this plan at `ad685c4`: `git show ad685c4:docs/superpowers/plans/2026-12-02-ses-domain-identity.md`. In short:
  1. In B0, write delete and restore (`UPSERT`) batches for the six records from a fresh 0.4.
  2. Prepare the release. Expect 6 × `Add AWS::Route53::RecordSet` with the logical IDs above, and nothing else.
  3. Freeze and verify.
  4. Delete the six console records in one batch, wait, and execute immediately.
  5. If the update rolls back, wait for `UPDATE_ROLLBACK_COMPLETE`, then apply the restore batch.
- The `MailDkimRecords`, `MailFromRecords` and `DmarcRecord` statements already allow those creates.

---

**Deploy order if the identity is ever recreated** (this Fallback's recreate path, or later): a new identity has new DKIM tokens. Update `cdk.json` `dkimTokens`, then redeploy the toolkit with `dkim-token-overrides.mjs` output (B1's review steps, expecting only `Params` changes on `DkimToken1`–`DkimToken3`), and only then release the stack. In the other order CloudFormation is denied the DNS changes and rolls the release back: a safe failure that blocks the release.

### Part B evidence (2026-12-03, recorded by the orchestrator)

- **B0:** identity and the six records unchanged since Task 0; `PortfolioStack` owned only the four alias records; toolkit `UPDATE_COMPLETE` at version 34, `FreezeAssets` and `AllowWildcardIds` `false`, no wildcard IDs, no `LegacyHttpApiId`. A leftover `FAILED`/`UNAVAILABLE` change set from the toolkit-hardening release (`portfolio-88fea5f43afc-47239934053-727fc394`) was deleted.
- **B1:** the guard printed `PASS` (R2 live; the release added only `MailDomainProvisioningPolicy`, `DkimToken1`–`3` and `MailDomainDkimTokens`; `cdk.json` tokens equal the live SES tokens). Toolkit change set `awscli-cloudformation-package-deploy-1796358633`: `Params` unchanged plus the three tokens, one row `Add MailDomainProvisioningPolicy`. After execute, the execution role has `portfolio-portfolio-alarms-us-east-1` and `portfolio-portfolio-mail-domain-us-east-1`. Compact toolkit 27,651 bytes.
- **B2:** run `47267575938`, commit `5bcaf6cfc828905dc503a1df50b3b11b7d1b07c2`, assembly SHA-256 `ad03a7f1c3e268dc8787b1c9c5174ce5d4654fb870b6e50a47dd1191a006ed06`.
- **B3/B4 (records not importable; Fallback taken):** the seven-resource import template built cleanly (36,119 bytes). `create-change-set` rejected it: `Invalid resource identifier for resource type AWS::Route53::RecordSet. Expected [Name, HostedZoneId, Type, SetIdentifier]`. With `"SetIdentifier": ""` the API refused it client-side (`ResourceIdentifier.SetIdentifier` minimum length 1), although the registry schema allows length 0. So a simple record (no `SetIdentifier`) can't be imported; only weighted, latency and similar records can. `get-template-summary` listing the type under `ResourceIdentifierSummaries` doesn't prove a simple record is importable. Nothing was created.
- **Identity import:** `--identity-only` template 33,859 bytes; change set `portfolio-import-mail-identity-202612032343` `CREATE_COMPLETE`/`AVAILABLE` with exactly one row, `Import AWS::SES::EmailIdentity MailIdentity4EC7C521 iwamototech.ca` (the `StatusReason` is CloudFormation's standard import reminder). Executed: `IMPORT_COMPLETE`, stack tags unchanged.
- **B6 (one deviation, fixed):** drift was `MODIFIED` on `/Tags` only: expected `project=portfolio`, actual none. **Stack tags aren't applied to a resource on import**; only the `aws:cloudformation:*` tags were added, and a normal release wouldn't apply it because the template doesn't change. The owner approved adding the tag to the live identity (`sesv2 tag-resource`, metadata only); drift then `IN_SYNC`. Tokens, verification, DKIM and MAIL FROM `SUCCESS`, no default configuration set.
- **Records release (Fallback, Decision 2):** fresh 0.4 equal to Task 0; delete and restore batches written from it. Prepared change set `portfolio-5bcaf6cfc828-47267575938-222799ce` (`prepare_exit=0`): six `Add AWS::Route53::RecordSet` for the six mail IDs and `Modify AWS::CDK::Metadata` (construct analytics; the import had kept the previous release's metadata). Freeze change set: one row `Modify StagingBucketPolicy`; `release:verify` printed "Verified 6 frozen objects … and 6 change-set asset references". The console delete (`/change/C10033602I51GIZ6O7Z81`) reached `INSYNC`, then the change set executed: `UPDATE_COMPLETE`. The restore batch wasn't needed.
- **B8:** the authoritative name server (`ns-1864.awsdns-41.co.uk`) returns all six records with the Task 0 values. The stack owns the identity and the six records; SES verified, DKIM and MAIL FROM `SUCCESS`; identity drift `IN_SYNC` after the release; `/` → `200 https://iwamototech.ca/about`; one contact message → one owner email from the `noreply` sender. Publication reopened (one row `Modify StagingBucketPolicy`, `FreezeAssets=false`). Remaining: SES status re-checks at +1 h and +24 h.

## Part C — Sender switch: skipped (Decision 10)

The sender is already the `noreply` address on the domain. There's no release, and the toolkit's `SenderEmail` doesn't change.

---

## Part D — SES production access (deferred, Decision 5)

Production access doesn't widen what the Lambda can send. The role and the boundary still require every recipient to be the owner (`ForAllValues:StringEquals ses:Recipients`), so M-01 stays closed until a reviewed IAM change.

- [x] **D1 [agent]** ROADMAP #6 records the deferral. The sandbox (200 messages per 24 hours, verified recipients) fits owner notifications. _Superseded 2026-12-11: production access was granted. See [SES and email follow-ups](2026-12-11-ses-email-followups.md), Task 0.1._
- **For later (not run now): draft use case.** SES console (us-east-1) → Account dashboard → **Request production access**. Mail type: **Transactional**. Website URL: `https://iwamototech.ca`. Contact language: English.

> iwamototech.ca is a personal portfolio site. Its contact form stores each submission in S3 and sends one notification email to the site owner from an address on iwamototech.ca, which is verified with Easy DKIM, a custom MAIL FROM domain and DMARC (p=none). Volume is a few messages per day, well under 100. Today every message goes to the owner only, enforced by IAM conditions on the sending role. We request production access so we can later add an acknowledgement email to visitors who submit the form. It will have fixed content (no visitor-supplied text), at most one message per submission, per-address rate limits, and the account-level suppression list for bounces and complaints. We publish no marketing email and use no purchased or shared lists. Bounces and complaints are tracked through a configuration-set event destination with CloudWatch alarms that notify the owner.

- **What Phase 3's visitor acknowledgement will also need** (not built here): a separate Lambda role or a reviewed change to the `ses:Recipients` condition in both the role and the boundary; recipient-ownership checks or rate limits per address and per IP; fixed content (M-01); account suppression for `BOUNCE` and `COMPLAINT`; the bounce and complaint alarms (live); and DMARC moved toward `p=quarantine` after report review.

---

## Part E — Close-out

- [x] **E1** Keep the **owner** email identity while `ProductionAccessEnabled` is `false`: the sandbox needs it as a verified recipient. Task 0.1 found no other email identity to retire. _2026-12-11: production access is on, and the owner identity is kept by decision ([SES and email follow-ups](2026-12-11-ses-email-followups.md), Decision 4)._
- [x] **E2 [agent]** Update ROADMAP #6 (✅ for the domain identity and records in the stack; production access deferred) and this plan's checkboxes with the change-set ARNs and dates. Then PR it. _2026-12-11: ROADMAP #6 records production access ([SES and email follow-ups](2026-12-11-ses-email-followups.md)). Change-set ARNs aren't recorded, because they embed the account ID (publication plan, Decision 17)._
- Follow-ups, not in this plan (now planned in [SES and email follow-ups](2026-12-11-ses-email-followups.md): DMARC under #24, the apex SPF record and the narrowed CNAME names): DMARC reporting and a stricter `p=` in a reviewed change; apex `v=spf1 -all` if the apex never sends; narrow the inline `DnsValidationAndAliases` CNAME pattern (`_*.${DomainName}` also matches `_x._domainkey.<domain>`, a selector RFC 6376 disallows but a lenient verifier might accept).
