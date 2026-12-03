# SES Domain Identity and Production Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Parts B–E are interactive: the operator runs AWS commands and pastes the output back, and the agent validates it. The agent never runs AWS commands itself.

**Goal:** `PortfolioStack` owns the SES domain identity for `iwamototech.ca`: Easy DKIM, a custom MAIL FROM domain (SPF + MX) and a DMARC record, all in Route 53. The contact Lambda sends from an address on that domain. The SES production-access request is decided and, if requested, filed with an honest use case.

**Architecture:** A new `MailDomain` construct, created only when `config.domain` is set, adds an `AWS::SES::EmailIdentity` for the hosted zone (`Identity.publicHostedZone`). CDK then creates the three DKIM CNAMEs and the `mail.<domain>` MX and SPF TXT records. The construct also adds a `_dmarc` TXT record. `PortfolioToolkit` gets the matching CloudFormation execution permissions: the identity's handler actions on `identity/${DomainName}`, and Route 53 changes limited to those record names and types. The workload boundary doesn't change, because `ses:SendEmail` already allows `identity/*` and pins `ses:FromAddress` to the toolkit's `SenderEmail` parameter. Switching the sender is therefore a parameter change, not a code change. Today a console-made domain identity and console-made DNS records already exist (see Findings), so the rollout deletes them and lets the stack recreate them. A temporary fallback sender (the verified owner address) covers that gap.

**Tech Stack:** AWS CDK v2 (`aws-cdk-lib` 2.278.0 installed: `aws-ses` `EmailIdentity`, `aws-route53` `PublicHostedZone`/`TxtRecord`), Vitest + `aws-cdk-lib/assertions`, `node:test`, hand-written CloudFormation for the toolkit, AWS CLI v2 (operator only).

**Spec:** [ROADMAP.md #6](../../../ROADMAP.md) ("SES production access + domain identity (DKIM/SPF/DMARC)"), the [SES configuration-set plan](2026-12-01-ses-configuration-set.md) (Part B is the rollout template; B6 records the detached identity defaults) and the facts below. CDK behavior was checked against the installed `aws-cdk-lib/aws-ses/lib/email-identity.js` and the CDK source on Context7.

## Open questions (operator decides before Part B)

1. **Adopt the existing domain identity into the stack, or leave it in the console?** _Recommended: adopt (this plan)._ After adoption, the prepare script's exit-code-2 guard protects the identity, and DMARC changes (adding `rua`, tightening `p=` later) go through reviewed change sets. The migration costs one release with a temporary fallback sender. If you choose to leave it in the console, skip Tasks 1–3 and Part B. Run Task 0, Part C (sender switch), Part D and Part E only, and make DMARC changes with a manual Route 53 `UPSERT`.
2. **Final sender address on the domain**, for example `contact@iwamototech.ca` or `noreply@iwamototech.ca`. The domain has no inbound MX, so nobody can reply to it. Replies already go to the visitor through `Reply-To`. The address lives only in `.env` and the toolkit's NoEcho `SenderEmail` parameter, never in git.
3. **DMARC aggregate reports (`rua`).** The domain can't receive mail (no apex MX). A `mailto:` at another domain (for example Gmail) only gets reports from receivers that find an external-destination authorization record (`iwamototech.ca._report._dmarc.<that domain>`), which Gmail doesn't publish. Options: (a) no `rua` for now, and keep `p=none` (default in this plan, and what's live today); (b) a DMARC reporting service that publishes the authorization record. Its address is not personal data, so it can go in `cdk.json`. (c) SES inbound receiving for `dmarc@iwamototech.ca`, which is out of scope. The plan supports (a) and (b) through the optional `domain.dmarcReportUri`.
4. **Production access: request now or defer?** _Recommended: defer until the Phase 3 visitor acknowledgement is designed._ Owner-only notifications work in the sandbox, so there's no current need. A request for a use case that doesn't exist yet is more likely to be questioned. Part D contains the draft text for either choice.
5. **Order relative to #10 (alarms).** _Recommended: land #10 before Part C_, so the SES bounce and complaint alarms watch the sender switch and the production-access request can cite them. Not a hard dependency.

### Decisions (2026-12-03, owner; recorded by the orchestrator)

1. **Import the existing domain identity into `PortfolioStack`; don't recreate it.** CloudFormation's
   [resource import support table](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/resource-import-supported-resources.html)
   lists `AWS::SES::EmailIdentity` as importable (import and drift detection: Yes). Importing keeps the
   identity and its DKIM tokens, so there's no verification window, no fallback-sender release and no
   identity restore batch. Requirements from the import docs: the resource carries
   `DeletionPolicy: Retain` (CDK `RemovalPolicy.RETAIN`), the change set is `--change-set-type IMPORT`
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
3. **Sender:** `noreply@iwamototech.ca`, switched in a normal release after the import (the identity is
   already verified).
4. **DMARC `rua`:** none; keep `p=none`.
5. **Production access:** defer.
6. **`DeletionPolicy`:** `Retain` on the identity (required by import), kept afterwards.
7. **Landing order with toolkit-hardening (#11–#13):** finish its toolkit redeploys (R1/R2) before this
   plan's toolkit redeploy, whichever PR merges first; this plan's toolkit step keeps a guard that the
   live toolkit equals `main`'s render minus this plan's changes.

Open question 5 (order relative to #10) is resolved: #10 was deployed 2026-12-03 (`c83ca5b`).

## Findings that change the roadmap item (verified 2026-12-02)

- **Public DNS already has the MAIL FROM records and a DMARC record.** `nslookup` against `8.8.8.8` returns `mail.iwamototech.ca MX 10 feedback-smtp.us-east-1.amazonses.com`, `mail.iwamototech.ca TXT "v=spf1 include:amazonses.com ~all"`, and `_dmarc.iwamototech.ca TXT "v=DMARC1; p=none;"`. The apex has no TXT and no MX. `PortfolioStack` code creates none of these records (`portfolio-stack.ts` creates only the certificate validation and A/AAAA aliases), so they were made outside CloudFormation, most likely by the SES console's "publish to Route 53".
- **A domain identity already exists in SES.** The SES plan's B6 inventory (2026-12-02) found "the domain identity and the one email-address identity", not two email identities. ROADMAP #6 ("both addresses are verified") and the README `.env` table ("both SES identities are verified outside the stack") describe two email identities. So the sender may already be verified through the domain, or even already be an address on it. Task 0 settles this.
- Name servers: `ns-1864.awsdns-41.co.uk`, `ns-1268.awsdns-30.org`, `ns-755.awsdns-30.net`, `ns-394.awsdns-49.com`. The SOA negative-caching field is 86400. Query the authoritative servers (not `8.8.8.8`) when checking new records, so a cached NXDOMAIN can't mislead.
- `ses:SendEmail` in the Lambda role and the boundary already allows `identity/*` (`contact-service.ts`, `toolkit.mjs`). A domain identity needs no boundary change. `ses:FromAddress` follows `SenderEmail`.
- The existing `DnsValidationAndAliases` statement allows only `CNAME`, `A` and `AAAA` at the domain, `www`, `_*.<domain>` and `_*.www.<domain>`. DKIM names (`<token>._domainkey.<domain>`), `mail.<domain>` MX/TXT and the `_dmarc` TXT record are all denied today.
- `ManagedEmailIdentities` (6 actions) was never exercised in production (`CREATE_*_SES_IDENTITY=false`). It may not match the `AWS::SES::EmailIdentity` handler permissions. Not in scope; flagged for the reviewer.

## Global Constraints

- Region `us-east-1`, AWS profile `admin` for operator reads and toolkit changes. Releases use `portfolio-prepare`/`portfolio-execute` exactly as in [README › Releasing](../../../README.md#releasing).
- Identity: the hosted zone's name (`iwamototech.ca`), via `Identity.publicHostedZone`. Easy DKIM with CDK's default (`DkimIdentity.easyDkim()` with no key length, so no `DkimSigningAttributes`).
- MAIL FROM: `mail.<domain>` (matches the live record), `BehaviorOnMxFailure: USE_DEFAULT_VALUE`. If the MX lookup fails, mail falls back to `amazonses.com`, and DKIM alignment still passes DMARC. Owner notifications must not be rejected over DNS.
- DMARC: `v=DMARC1; p=none`, plus `; rua=<dmarcReportUri>` only when configured. `dmarcReportUri` must match `^mailto:[^\s;,!]+@[^\s;,!]+$`.
- No identity default configuration set (`configurationSet` unset): the Lambda names `<stack>-contact-mail` on every send, and B6 deliberately cleared identity defaults.
- No `deleteExisting` on records: it adds a custom-resource Lambda with Route 53 rights.
- The validation stack (`domain: null`) gets no domain identity. No new CloudFormation parameters, no new env vars, no new boundary statements.
- Never write an email address into a repository file, test, commit message or this plan. Tests use `example.com`.
- Full gate before each commit: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check` (synth needs it locally, ROADMAP #16).

## Review Focus

1. **Records or identity already exist when the change set runs.** CloudFormation fails with "already exists" and rolls back. Covered: Task 0 inventory, B5 deletion step, B5 known failure modes and the restore batch.
2. **Switching the zone import to `PublicHostedZone` changes the certificate or alias records.** Any `Replacement` on `AWS::CertificateManager::Certificate` would re-validate and swap the CloudFront certificate. Covered: Task 2 pins the existing logical IDs and properties.
3. **A Route 53 condition that's too broad or too narrow.** Too narrow: `UPDATE_ROLLBACK_FAILED` on delete. Too broad: the CloudFormation role can rewrite apex TXT/MX. Covered: Task 3 evaluates allowed and denied (name, type) pairs across every Route 53 statement.
4. **The sender switches before the domain verifies, or the toolkit and stack `SenderEmail` values diverge.** The Lambda gets `AccessDenied` or `MessageRejected`. Messages are still stored (`contact.service.ts` catches send errors), but nobody is notified. Covered: gates G2/G3, the admin test send in C1, and log checks.
5. **Removing a verified identity that's still needed.** In the sandbox, the owner address must stay verified as a recipient. Covered: gate G4, and the owner identity is never deleted while `ProductionAccessEnabled` is `false`.

---

## Execution model

Each step is labelled:

- **[agent]**: the agent runs it locally, without AWS credentials (tests, `pnpm check`, public DNS lookups, parsing pasted output).
- **[operator]**: the operator runs it with the named profile and pastes the full output back. The agent then validates it and states pass or fail before the next step.
- **[gate]**: a stop/go decision. The agent states the evidence. The operator says "go" explicitly.

Shell: Git Bash (as in the README). Before Part B, the operator exports in the shell (never in a committed file): `OWNER_EMAIL`, `SENDER_EMAIL` (current), `NEW_SENDER` (Open question 2), `HOSTED_ZONE_ID` (bare `Z…`) and `WORK=~/portfolio-releases/ses-domain` (`mkdir -p "$WORK"`; durable, since it holds the restore files).

## Error-resolution protocol

On any non-zero exit, unexpected output or failed gate:

1. **Stop.** Don't run the next command. Don't retry, even if it "looks transient".
2. **Operator pastes the full output**, plus the command exactly as run. Redact email addresses as `<owner>`/`<sender>`.
3. **Agent classifies it** into one of these and says which:
   - **Toolkit policy denial:** `cdk-portfolio-cfn-exec-role… is not authorized to perform: <action> on resource: <arn>`. Find the missing action or condition in the Task 0 schema output and the Task 3 statements. The fix is a test plus a policy change, then a toolkit redeploy, then a fresh prepare. Never a wildcard.
   - **Change-set failure or rollback:** the stack is in `UPDATE_ROLLBACK_COMPLETE`/`UPDATE_ROLLBACK_FAILED`. Run the README failed-events query. `UPDATE_ROLLBACK_FAILED` follows [operator setup › Prepare, freeze and execute](../../../infra/bootstrap/README.md#prepare-freeze-and-execute).
   - **DKIM pending or failed:** `DkimAttributes.Status` is `PENDING`, `FAILED` or `TEMPORARY_FAILURE`. Compare tokens with the authoritative DNS answers (C0).
   - **DNS conflict:** `Tried to create resource record set … but it already exists`, or two records at one name.
   - **SES sandbox or verification rejection:** `MessageRejected: Email address is not verified. The following identities failed the check…`. Work out which side failed (sender or recipient).
   - **Other:** describe the symptom and don't guess.
4. **Diagnose with superpowers:systematic-debugging** (evidence, hypothesis, minimal check) before proposing any fix. Propose one fix, with what it changes and how to undo it, and wait for the operator's go.
5. **Rollback criteria:** roll back instead of fixing forward when owner notifications have failed for more than 30 minutes, when a fix would need an un-reviewed IAM change, or when CloudFormation is in `UPDATE_ROLLBACK_FAILED`. Each Part states its rollback.

---

## Task 0: Read-only facts the code and rollout depend on

Nothing here changes AWS. Save every output; later steps refer to it by name.

- [ ] **0.1 [operator, admin] SES identities**

```sh
aws sesv2 list-email-identities --profile admin --region us-east-1 --output table \
  --query 'EmailIdentities[].{Name:IdentityName,Type:IdentityType,Sending:SendingEnabled,Status:VerificationStatus}'
```

- [ ] **0.2 [operator, admin] The domain identity in full** (if 0.1 lists `iwamototech.ca`)

```sh
aws sesv2 get-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1 --output json \
  | tee "$WORK/identity-before.json"
```

- [ ] **0.3 [operator, admin] Account status**

```sh
aws sesv2 get-account --profile admin --region us-east-1 --output json \
  --query '{Production:ProductionAccessEnabled,Sending:SendingEnabled,Enforcement:EnforcementStatus,Quota:SendQuota,Suppression:SuppressionAttributes,Review:Details.ReviewDetails}'
```

- [ ] **0.4 [operator, admin] Mail-related records in the zone** (also the restore source for B5)

```sh
aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --profile admin --output json \
  --query "ResourceRecordSets[?Type=='TXT' || Type=='MX' || (Type=='CNAME' && contains(Name,'_domainkey'))]" \
  | tee "$WORK/mail-records-before.json"
```

- [ ] **0.5 [operator, admin] What the stack owns today, and the toolkit parameters**

```sh
aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output table \
  --query "StackResources[?ResourceType=='AWS::SES::EmailIdentity' || ResourceType=='AWS::Route53::RecordSet'].[LogicalResourceId,ResourceType,PhysicalResourceId]"
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 --output table \
  --query "Stacks[0].Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']"
```

- [ ] **0.6 [operator] Sender and owner domains, without the addresses** (repo root)

```sh
node -e "process.loadEnvFile('.env');const o=process.env.OWNER_EMAIL||'',s=process.env.SENDER_EMAIL||'';console.log('owner@'+o.split('@')[1],'sender@'+s.split('@')[1],o.toLowerCase()===s.toLowerCase()?'same address':'different addresses')"
```

- [ ] **0.7 [operator, admin] CloudFormation handler permissions for the identity**

```sh
aws cloudformation describe-type --type RESOURCE --type-name AWS::SES::EmailIdentity \
  --region us-east-1 --profile admin --query Schema --output text \
  | node -e "const s=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify(s.handlers,null,2))"
```

The union of the `create`, `read`, `update` and `delete` permissions is authoritative for Task 3. Leave out `list`, as the SES plan did.

- [ ] **0.8 [agent] Validate and record.** From the pasted output, write down:
  - whether `iwamototech.ca` exists, and its `VerifiedForSendingStatus`, `DkimAttributes.{Status,Tokens,CurrentSigningKeyLength,SigningAttributesOrigin}`, `MailFromAttributes`, `ConfigurationSetName` (expected: absent, per B6), `Policies` and `Tags`;
  - whether the owner's email identity is `SUCCESS` (needed as recipient and fallback sender);
  - which of the records in 0.4 are the DKIM CNAMEs (names must equal `<token>._domainkey.iwamototech.ca.` for the 0.2 tokens), `mail.` MX/TXT, `_dmarc` TXT, or other;
  - that 0.5 lists no stack-owned SES identity or mail records, and that `DomainName`/`HostedZoneId` match the zone;
  - `ProductionAccessEnabled`.

Then check the authoritative DNS **[agent, no credentials]** for each token, in Git Bash or PowerShell:

```sh
nslookup -type=CNAME <token>._domainkey.iwamototech.ca ns-394.awsdns-49.com   # expect <token>.dkim.amazonses.com
nslookup -type=TXT _dmarc.iwamototech.ca ns-394.awsdns-49.com
nslookup -type=MX mail.iwamototech.ca ns-394.awsdns-49.com
```

```powershell
Resolve-DnsName -Type CNAME -Name <token>._domainkey.iwamototech.ca -Server ns-394.awsdns-49.com
```

- [ ] **0.9 [gate] G0: choose the path**

| Finding                                                                                                                      | Path                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| No `iwamototech.ca` identity and no conflicting records                                                                      | Skip the deletions in B5. No fallback sender.                                                                                           |
| Identity exists and the sender is **not** on `iwamototech.ca`                                                                | B5 deletes the console identity and records. No fallback: nothing sends from the domain.                                                |
| Identity exists and the sender **is** on `iwamototech.ca`                                                                    | Same, plus the fallback sender: the B4 freeze deploy and B3 prepare use `SenderEmail = OWNER_EMAIL` (owner identity must be `SUCCESS`). |
| Identity has `Policies` (sending authorization), unexpected tags or unknown records, or 0.5 shows stack-owned mail resources | **Stop.** Another workload may depend on it. Revisit Open question 1.                                                                   |

---

## Part A — Code changes (branch `worktree-ses-domain-identity`)

### Task 1: `MailDomain` construct and DMARC config

**Files:**

- Create: `infra/lib/constructs/mail-domain.ts`
- Modify: `infra/lib/config.ts` (`DomainConfig`)
- Test: `infra/test/mail-domain.test.ts`

**Interfaces:**

- Produces: `export const MAIL_FROM_SUBDOMAIN = 'mail'`. `export function dmarcRecordValue(reportUri?: string): string`. `export interface MailDomainProps { zone: IPublicHostedZone; dmarcReportUri?: string }`. `export class MailDomain extends Construct { readonly identity: EmailIdentity }`. `DomainConfig.dmarcReportUri?: string` (a `mailto:` URI, from `cdk.json` only).

- [ ] **Step 1: Write failing tests** in `infra/test/mail-domain.test.ts`. Build a bare `Stack` (`env` `123456789012`/`us-east-1`) with `PublicHostedZone.fromPublicHostedZoneAttributes(stack, 'Zone', { hostedZoneId: 'Z0123456789ABCDEFGHIJ', zoneName: 'example.com' })`.

- `it('verifies the zone domain with Easy DKIM CNAMEs in the zone')`: one `AWS::SES::EmailIdentity` with `EmailIdentity: 'example.com'`, `DkimSigningAttributes: Match.absent()` and `ConfigurationSetAttributes: Match.absent()`. Three `AWS::Route53::RecordSet` with `Type: 'CNAME'`, `TTL: '1800'`, `HostedZoneId: 'Z0123456789ABCDEFGHIJ'`, and `Name` = `{ 'Fn::GetAtt': [<identityId>, 'DkimDNSTokenName1|2|3'] }`.
- `it('uses mail.<domain> as the MAIL FROM domain with SPF and MX records')`: `MailFromAttributes: { MailFromDomain: 'mail.example.com', BehaviorOnMxFailure: 'USE_DEFAULT_VALUE' }`. A RecordSet `{ Name: 'mail.example.com.', Type: 'MX', ResourceRecords: ['10 feedback-smtp.us-east-1.amazonses.com'] }`, and a RecordSet `{ Name: 'mail.example.com.', Type: 'TXT', ResourceRecords: ['"v=spf1 include:amazonses.com ~all"'] }`.
- `it('publishes a monitoring-only DMARC policy')`: a RecordSet `{ Name: '_dmarc.example.com.', Type: 'TXT', ResourceRecords: ['"v=DMARC1; p=none"'] }`.
- `it('adds aggregate reporting when a report URI is configured')`: with `dmarcReportUri: 'mailto:reports@dmarc.example.net'`, `ResourceRecords: ['"v=DMARC1; p=none; rua=mailto:reports@dmarc.example.net"']`.
- `it.each(['https://example.net', 'mailto:a@b.example; p=reject', 'mailto:a@b.example,mailto:c@d.example', 'mailto: a@b.example'])('rejects the DMARC report URI %s')`: `dmarcRecordValue(value)` throws `/dmarcReportUri/`.
- `it('creates exactly six records')`: `resourceCountIs('AWS::Route53::RecordSet', 6)` (3 DKIM, MX, SPF, DMARC).

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra exec vitest run test/mail-domain.test.ts`
Expected: FAIL, because `../lib/constructs/mail-domain` doesn't exist.

- [ ] **Step 3: Implement**

- `mail-domain.ts`: `new EmailIdentity(this, 'Identity', { identity: Identity.publicHostedZone(props.zone), mailFromDomain: `${MAIL_FROM_SUBDOMAIN}.${props.zone.zoneName}`, mailFromBehaviorOnMxFailure: MailFromBehaviorOnMxFailure.USE_DEFAULT_VALUE })`. CDK creates the DKIM and MAIL FROM records itself. Add `new TxtRecord(this, 'Dmarc', { zone, recordName: '_dmarc', values: [dmarcRecordValue(props.dmarcReportUri)] })`. Doc comment: why no default configuration set (the Lambda names it per send) and why `USE_DEFAULT_VALUE`.
- `config.ts`: add `dmarcReportUri?: string` to `DomainConfig` with a doc line (`mailto:` reporting address, must accept external reports for this domain, never a personal mailbox). `loadConfig` already spreads `ctx.domain`.

- [ ] **Step 4: Run them and see them pass**

Run: `pnpm --filter @portfolio/infra exec vitest run test/mail-domain.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add infra/lib/constructs/mail-domain.ts infra/lib/config.ts infra/test/mail-domain.test.ts
git commit -m "feat(infra): add a MailDomain construct for the SES domain identity, MAIL FROM and DMARC"
```

### Task 2: `PortfolioStack` creates the mail domain with the custom domain

**Files:**

- Modify: `infra/lib/portfolio-stack.ts` (zone import, ~lines 59–70)
- Test: `infra/test/portfolio-stack.test.ts`

**Interfaces:**

- Consumes: `MailDomain`, `DomainConfig.dmarcReportUri` (Task 1).
- Produces: logical IDs starting `MailIdentity` and `MailDmarc`. Task 3's statements and B3's change-set review rely on these.

- [ ] **Step 1: Characterize the current domain template.** Add `const domainConfig: PortfolioConfig = { ...config, domain: { domainName: 'example.com', hostedZoneName: 'example.com', hostedZoneId: 'Z0123456789ABCDEFGHIJ', includeWww: true } }` and a `describe('PortfolioStack with a custom domain')` that synthesizes it. Write `it('keeps the certificate and alias records unchanged')`, which pins the logical IDs and properties of the `AWS::CertificateManager::Certificate` and the four alias `AWS::Route53::RecordSet`s (A/AAAA × apex/www) **as synthesized on the unmodified code**. Capture them by printing `Object.keys(template.findResources(...))` once, then paste the literals in. Run it: it must PASS before any code change.

- [ ] **Step 2: Write the failing tests**

- `it('verifies the custom domain in SES with DKIM, MAIL FROM and DMARC records')`: one `AWS::SES::EmailIdentity` with `EmailIdentity: 'example.com'` and a logical ID matching `/^MailIdentity/`. `RecordSet` count = 4 aliases + 6 mail records. `_dmarc.example.com.` TXT present.
- `it('creates no domain identity without a custom domain')`: in the existing `domain: null` template, no `AWS::SES::EmailIdentity` has `EmailIdentity: 'example.com'`, and the only identities are the two conditional email identities. Extend `'names CloudFront functions and the web ACL within the execution policy pattern'` (validation stack name): `findResources('AWS::Route53::RecordSet')` is empty.

- [ ] **Step 3: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra exec vitest run`
Expected: the new domain test fails. The characterization test and the `domain: null` tests pass.

- [ ] **Step 4: Implement in `portfolio-stack.ts`**

- Replace `HostedZone.fromHostedZoneAttributes` with `PublicHostedZone.fromPublicHostedZoneAttributes(this, 'Zone', {...})` (same ID and attributes; `Identity.publicHostedZone` needs `IPublicHostedZone`). Type `zone` as `IPublicHostedZone`.
- Inside the `if (config.domain)` branch, after the certificate: `new MailDomain(this, 'Mail', { zone, dmarcReportUri: config.domain.dmarcReportUri })`.

- [ ] **Step 5: Run the gate**

Run: `pnpm --filter @portfolio/infra exec vitest run && HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm synth`
Expected: all pass, including the unchanged characterization test.

- [ ] **Step 6: Commit**

```bash
git add infra/lib/portfolio-stack.ts infra/test/portfolio-stack.test.ts
git commit -m "feat(infra): verify the custom domain in SES with DKIM, MAIL FROM and DMARC records"
```

### Task 3: `PortfolioToolkit` allows the domain identity and mail records

**Files:**

- Modify: `infra/bootstrap/portfolio-execution-policy.json` (new statements after `ContactConfigurationSet`)
- Modify: `infra/bootstrap/README.md` (the "first deployment surfaced …" paragraph)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Consumes: the Task 0.7 handler union. The record names from Task 1: `<token>._domainkey.<domain>`, `mail.<domain>` and `_dmarc.<domain>`.

- [ ] **Step 1: Write failing tests in `policy.test.mjs`**

- `test('the stack execution role manages only the domain SES identity')`: the `ContactDomainIdentity` statement's sorted `Action` deep-equals the 0.7 union. Its only resource is `arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:identity/${DomainName}`. No action contains `*`.
- `test('mail DNS changes are limited to DKIM, MAIL FROM and DMARC names and types')`: collect every execution statement with `route53:ChangeResourceRecordSets`. With a helper that applies each statement's `ForAllValues:StringLike` names (`*` → `.*`) and `ForAllValues:StringEquals` types to one `(name, type)` with `${DomainName}` = `example.com`, assert allowed: `abc123._domainkey.example.com` CNAME, `mail.example.com` MX, `mail.example.com` TXT, `_dmarc.example.com` TXT, and still `example.com` A and `_x.example.com` CNAME (ACM). Assert denied: `example.com` TXT, `example.com` MX, `www.example.com` MX, `mail.example.com` CNAME, `abc._domainkey.example.com` TXT, `other.example.com` TXT.
- Change the assertion in `'the stack execution role manages only the stack contact configuration set'` from `/^ses:.*ConfigurationSet/` to `/^ses:(Create|Delete|Describe|Get|Put)ConfigurationSet/`. Otherwise an identity handler action such as `ses:PutEmailIdentityConfigurationSetAttributes` (if 0.7 lists it) breaks it. #10 edits this assertion too, so the second branch to merge must reconcile them.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm test:tools`
Expected: the two new tests fail.

- [ ] **Step 3: Implement in `portfolio-execution-policy.json`**

- `ContactDomainIdentity`: the 0.7 union, sorted, on `identity/${DomainName}`.
- Three Route 53 statements in the shape of `DnsValidationAndAliases` (same `hostedzone/${HostedZoneId}` resource and condition keys): `MailDkimRecords` (names `*._domainkey.${DomainName}`, types `CNAME`), `MailFromRecords` (names `mail.${DomainName}`, types `MX`, `TXT`), `DmarcRecord` (names `_dmarc.${DomainName}`, types `TXT`). `route53:GetChange` and `ListResourceRecordSets` already exist.
- `README.md`: one sentence. The domain identity and its DKIM, MAIL FROM and DMARC records are allowed by name and type only.

- [ ] **Step 4: Run the gate**

Run: `pnpm test:tools && HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add infra/bootstrap
git commit -m "feat(toolkit): allow the SES domain identity and its DKIM, MAIL FROM and DMARC records"
```

### Task 4: Documentation, review and merge

**Files:** `README.md` (Custom domain: mail domain, records, `dmarcReportUri`; `.env` table: `SENDER_EMAIL` is an address on the domain and must match the toolkit's `SenderEmail`), `ROADMAP.md` (#6 → 🔜 with the findings above; ✅ only after Part C passes), `.env.example` (comment on `SENDER_EMAIL`).

- [ ] **Step 1:** Make the edits. `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check` must pass. Commit `docs: document the SES mail domain and the sender on the domain`.
- [ ] **Step 2:** Whole-branch review (superpowers:requesting-code-review). Fix findings with tests.
- [ ] **Step 3:** Push and open a PR to `main`. CI must pass. The owner reviews and merges; the agent never merges. Releases build only from `main`.

---

## Part B — Adopt the domain identity into the stack (operator runs; agent validates)

Template: the SES plan's Part B. Toolkit first, because the new app needs its permissions, and the toolkit change only adds permissions.

### B0: Pre-flight

- [ ] **[operator]** Re-run 0.2, 0.4 and 0.5. **[agent]** Diff against Task 0: nothing may have changed. `FreezeAssets` must be `false`.
- [ ] **[agent]** From `$WORK/mail-records-before.json`, write two change batches into `$WORK` and show them to the operator:
  - `mail-records-delete.json`: `DELETE` for `_dmarc` TXT, `mail.` MX and `mail.` TXT, with values copied exactly (Route 53 rejects a `DELETE` whose values differ). Old DKIM CNAMEs are **not** included: new tokens don't collide with them, and they're removed in Part E.
  - `mail-records-restore.json`: the same three as `UPSERT`. This is the rollback.

### B1: Redeploy `PortfolioToolkit` (admin)

- [ ] **[operator]** Render, diff and deploy as in the SES plan B1 (`node infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit.json"`, `get-template` diff, `aws cloudformation deploy … --capabilities CAPABILITY_NAMED_IAM`). **[agent]** The diff must show only the four new statements. **Don't** change `SenderEmail` here.

### B2: Build

- [ ] **[operator]** README › Releasing step 1. Record `run_id`, `commit`, `assembly_sha256`, `release_dir`.

### B3: Prepare (prepare profile)

- [ ] **[operator]** Fallback path only (G0): set `SENDER_EMAIL` in `.env` to the owner address first. Then README › Releasing step 2. Record `change_set_arn`. The script must not exit 2.
- [ ] **[operator]** Show the change set (execute profile), as in the SES plan B3.
- [ ] **[agent]** Expected: `Add AWS::SES::EmailIdentity MailIdentity…`, 6 × `Add AWS::Route53::RecordSet` (`MailIdentityDkimDnsToken1–3…`, `MailIdentityMailFromMxRecord…`, `MailIdentityMailFromTxtRecord…`, `MailDmarc…`). On the fallback path, also `Modify` on the contact `AWS::Lambda::Function` and its `AWS::IAM::Policy` (`Replacement: False`). Nothing on the certificate or alias records, no `Remove`, no `Replacement: True`. Anything else: stop.

### B4: Freeze and verify (required)

- [ ] **[operator, admin]** Freeze as in the SES plan B3b. On the fallback path, use one deploy: `--parameter-overrides FreezeAssets=true SenderEmail="$OWNER_EMAIL"`. From here until B5 completes, the boundary denies the old sender, so notifications fail while messages are still stored. Keep the window short.
- [ ] **[operator, admin]** `AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"`. **[agent]** It must print `Verified …` and exit 0.
- [ ] **[gate] G1:** change set as expected, verification passed, both batch files reviewed, restore file present. Operator says go.

### B5: Remove the console identity and records, then execute immediately

Skip the first two commands if G0 found no existing identity or records.

```sh
aws sesv2 delete-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1
aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" \
  --change-batch "file://$WORK/mail-records-delete.json" --profile admin --query ChangeInfo.Id --output text
aws route53 wait resource-record-sets-changed --id <ChangeInfo.Id from above> --profile admin
```

Then, without delay, README › Releasing step 3 (execute profile): `describe-change-set` (must match B3), `execute-change-set` for the recorded ARN, `wait stack-update-complete`.

Known failure modes:

- `Tried to create resource record set … already exists` → a record wasn't deleted. The stack rolls back. Delete it (agent writes the batch from a fresh 0.4), then reopen publication, prepare, freeze, verify and execute again. An executed or failed change set can't be reused.
- `AlreadyExists` on the identity → the delete didn't happen or hit another region. Check with 0.1.
- `is not authorized to perform: route53:ChangeResourceRecordSets` → compare the denied record name with Task 3's patterns (normalized names: lowercase, no trailing dot). Add a test, then the policy change, then B1.
- `is not authorized to perform: ses:…EmailIdentity…` → missing from the 0.7 union. Same fix.
- **Rollback (stack rolled back and the console identity is gone):** `aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --change-batch "file://$WORK/mail-records-restore.json" --profile admin`, then `aws sesv2 create-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1` and `aws sesv2 put-email-identity-mail-from-attributes --email-identity iwamototech.ca --mail-from-domain mail.iwamototech.ca --behavior-on-mx-failure USE_DEFAULT_VALUE --profile admin --region us-east-1`. Publish the new DKIM tokens with an agent-written `UPSERT` batch. The fallback sender keeps notifications working in the meantime.

### B6: Verify

- [ ] **[operator, admin]**

```sh
aws sesv2 get-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1 --output json \
  --query '{Verified:VerifiedForSendingStatus,Dkim:DkimAttributes.Status,Tokens:DkimAttributes.Tokens,Key:DkimAttributes.CurrentSigningKeyLength,MailFrom:MailFromAttributes,Default:ConfigurationSetName}'
```

- [ ] **[agent]** Parse it: `Tokens` has 3 entries that differ from `identity-before.json`, `MailFrom.MailFromDomain` = `mail.iwamototech.ca`, and `Default` is null. Then query the authoritative DNS for the 3 new CNAMEs, `mail.` MX/TXT and `_dmarc` TXT (commands in 0.8). Each must return the expected value.
- [ ] **[operator]** Fallback path: one live contact-form submission. The owner receives one email from the owner address. Run the SES plan's B5 log check (`Stored message`, no `notification failed`).
- [ ] **[operator, admin]** Reopen publication (`FreezeAssets=false`), as in the SES plan B5.
- [ ] **[gate] G2:** `Dkim` = `SUCCESS`, `MailFromDomainStatus` = `SUCCESS` and `Verified` = `true`. Re-run the `get-email-identity` command about every 15 minutes. `PENDING` is normal for minutes up to 72 hours. If `FAILED` or `TEMPORARY_FAILURE`, compare the tokens with the authoritative answers. A mismatch means a record problem; a match means waiting for SES to re-check. Still `PENDING` after 72 hours: follow the error protocol. Don't start Part C before G2 passes.

---

## Part C — Switch the sender to the domain

- [ ] **C0 [agent] DNS check from public resolvers** (now that the records exist): `nslookup -type=TXT _dmarc.iwamototech.ca 8.8.8.8`, the same for `mail.` MX/TXT, and the 3 DKIM CNAMEs. All must match B6.
- [ ] **C1 [operator, admin] Test send outside the Lambda**, from the new sender to the owner, through the stack's set:

```sh
aws sesv2 send-email --from-email-address "$NEW_SENDER" --destination "ToAddresses=$OWNER_EMAIL" \
  --content '{"Simple":{"Subject":{"Data":"SES domain identity test"},"Body":{"Text":{"Data":"Admin test send."}}}}' \
  --configuration-set-name PortfolioStack-contact-mail --profile admin --region us-east-1
```

`MessageRejected … not verified` means G2 didn't really pass (sender) or the owner identity isn't verified (recipient). Follow the error protocol.

- [ ] **C2 [operator]** In the mail client, open the message source (Gmail: ⋮ → Show original). Paste the `Authentication-Results`, `Return-Path`, `From` and both `DKIM-Signature` header lines, with addresses redacted. **[agent]** Expected: `dkim=pass header.i=@iwamototech.ca` (plus a second `d=amazonses.com` signature), `spf=pass smtp.mailfrom=…@mail.iwamototech.ca`, `dmarc=pass (p=NONE …) header.from=iwamototech.ca`, and `Return-Path` at `mail.iwamototech.ca`. `spf` failing while `dkim` passes still passes DMARC. Note it and check the MX (`USE_DEFAULT_VALUE` fallback).
- [ ] **[gate] G3:** C1 and C2 pass. Operator says go.
- [ ] **C3 [operator] Release with the new sender.** Set `SENDER_EMAIL=$NEW_SENDER` in `.env`. Build if `main` moved since B2; otherwise reuse the B2 release. Prepare, then freeze with `--parameter-overrides FreezeAssets=true SenderEmail="$NEW_SENDER"`, verify, and execute, as in B3–B5 without the deletions. **[agent]** The change set has only `Modify` on the contact Lambda and its `AWS::IAM::Policy`.
- [ ] **C4 [operator]** One live form submission, the log check (SES plan B5), and C2's header paste for that email. **[agent]** Same expectations as C2. Then reopen publication.
- **Rollback for Part C:** repeat C3 with the previous sender (or the owner address). That release needs no DNS work.

---

## Part D — SES production access (Open question 4)

Production access doesn't widen what the Lambda can send. The role and the boundary still require every recipient to be the owner (`ForAllValues:StringEquals ses:Recipients`), so M-01 stays closed until a reviewed IAM change.

- [ ] **D1 [operator] If deferring:** record the decision in ROADMAP #6 and stop. The sandbox (200 messages per 24 hours, verified recipients) fits owner notifications.
- [ ] **D2 [operator] If requesting now:** SES console (us-east-1) → Account dashboard → **Request production access**. Mail type: **Transactional**. Website URL: `https://iwamototech.ca`. Contact language: English. Draft use-case description (the agent adapts it to the Task 0 and C4 facts):

> iwamototech.ca is a personal portfolio site. Its contact form stores each submission in S3 and sends one notification email to the site owner from an address on iwamototech.ca, which is verified with Easy DKIM, a custom MAIL FROM domain and DMARC (p=none). Volume is a few messages per day, well under 100. Today every message goes to the owner only, enforced by IAM conditions on the sending role. We request production access so we can later add an acknowledgement email to visitors who submit the form. It will have fixed content (no visitor-supplied text), at most one message per submission, per-address rate limits, and the account-level suppression list for bounces and complaints. We publish no marketing email and use no purchased or shared lists. Bounces and complaints are tracked through a configuration-set event destination with CloudWatch alarms that notify the owner. [Keep the last sentence only if #10 is live.]

- [ ] **D3 [operator, admin]** Status, re-run until decided: `aws sesv2 get-account --profile admin --region us-east-1 --query '{Production:ProductionAccessEnabled,Review:Details.ReviewDetails,Quota:SendQuota}'`. **[agent]** `Review.Status` is `PENDING`, then `GRANTED` (with `Production: true`) or `DENIED`. On `DENIED`, paste the Support case text. The agent drafts a reply that answers each point and claims no capability that doesn't exist.
- **What Phase 3's visitor acknowledgement will also need** (not built here): a separate Lambda role or a reviewed change to the `ses:Recipients` condition in both the role and the boundary; recipient-ownership checks or rate limits per address and per IP; fixed content (M-01); account suppression for `BOUNCE` and `COMPLAINT`; #10's bounce and complaint alarms; and DMARC moved toward `p=quarantine` after report review.

---

## Part E — Cleanup and retiring the email identities

- [ ] **[gate] G4:** Part C passed, and at least 7 days of live notifications from `NEW_SENDER` have arrived (no `notification failed` in the logs). With #10 live, the bounce and complaint alarms stayed `OK`.
- [ ] **E1 [operator, admin]** Delete the orphaned old DKIM CNAMEs (the 3 names from `identity-before.json`). The agent writes the `DELETE` batch from `mail-records-before.json` and checks that no name in it equals a current token from B6.
- [ ] **E2 [operator, admin]** Delete the old **sender** email identity only if 0.6 showed it differs from the owner address and it isn't on `iwamototech.ca`: `aws sesv2 delete-email-identity --email-identity "$SENDER_EMAIL" --profile admin --region us-east-1` (the old value). Rollback: `create-email-identity` and click the verification email.
- [ ] **E3** Keep the **owner** email identity while `ProductionAccessEnabled` is `false`: the sandbox needs it as a verified recipient. After production access is granted it's no longer required, but keep it. It's the fallback sender.
- [ ] **E4 [agent]** Update ROADMAP #6 (✅ for the domain identity and sender; production access per Part D) and this plan's checkboxes with the change-set ARNs and dates. Then PR it.
- Follow-ups, not in this plan: review DMARC reports (if `rua` was configured) for 2–4 weeks, then raise `p=` in a reviewed change. Consider apex `v=spf1 -all` if the apex never sends.
