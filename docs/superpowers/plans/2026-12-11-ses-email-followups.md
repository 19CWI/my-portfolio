# SES and Email Follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Parts B to D are interactive: the operator runs the AWS commands and pastes the output back. The agent parses it, applies the gates and never runs AWS commands itself.

**Goal:** Close every outstanding SES and email item now that SES has production access: DMARC
aggregate reporting, then DMARC enforcement, an apex SPF record, a narrower certificate-validation
DNS grant in the toolkit, and the production-access records. The first stack change also serves
as `cd-infra`'s verification case 2 (I4).

**Architecture:** The DMARC policy and report address move from a hard-coded constant in
`MailDomain` into validated `cdk.json` configuration (`portfolio.domain.dmarc`). An apex
`v=spf1 -all` TXT record joins `MailDomain`. The toolkit's execution role gets an exact
apex-TXT grant, and the `_*` certificate-validation patterns become two exact names passed as
toolkit parameters. Stack changes ship through `cd-infra`. Toolkit changes ship through the
operator's toolkit review flow.

**Tech Stack:** AWS CDK (TypeScript, Vitest), the `PortfolioToolkit` CloudFormation template
(`infra/bootstrap/toolkit.mjs`, `node --test`), Route 53, SES v2, GitHub Actions (`cd-infra.yml`).

**Spec:** [ROADMAP.md](../../../ROADMAP.md) #6 and #24. This plan finishes
[SES domain identity, Parts D–E and their follow-ups](2026-12-02-ses-domain-identity.md#part-d--ses-production-access-deferred-decision-5)
and runs [I4 verification case 2](2026-12-02-publication-and-cicd.md#task-i4-reusable-release-build-and-cd-inframyml).

## Outstanding SES and email changes

| #   | Change                                                                                  | Source                  | Where it lands                              | Triggers `cd-infra`?                                       |
| --- | --------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------- | ---------------------------------------------------------- |
| E1  | Record SES production access (ROADMAP #6, SES plan D1/E2, README's sandbox notes)       | Owner, 2026-12-11       | Docs only                                   | No: docs aren't under `infra/`                             |
| E2  | Retire the owner email-address identity (SES plan E1). It was only a sandbox recipient. | SES plan E1             | SES console or CLI. It is outside the stack | No                                                         |
| E3  | DMARC aggregate reporting (`rua`) at `p=none`                                           | ROADMAP #24 (new)       | `infra/cdk.json`, `infra/lib`               | **Yes:** `Modify` of the DMARC `RecordSet`                 |
| E4  | DMARC enforcement, `none` → `quarantine` → `reject`                                     | SES plan follow-up, #24 | `infra/cdk.json`                            | **Yes**, once per stage                                    |
| E5  | Apex `v=spf1 -all` (the apex never sends; SES uses `mail.<domain>`)                     | SES plan follow-up      | `infra/lib` + toolkit grant                 | **Yes:** `Add` of a `RecordSet` (the toolkit part doesn't) |
| E6  | Narrow the toolkit's `_*.${DomainName}` CNAME grant, which also matches `_x._domainkey` | SES plan follow-up      | `infra/bootstrap/`                          | No: `cd-infra` ignores `infra/bootstrap/**`                |

**Out of scope:**

- **The visitor acknowledgement email (Phase 3).** Production access lifts only the sandbox. The
  Lambda role and the workload boundary still allow only the owner as a recipient
  (`ForAllValues:StringEquals ses:Recipients`), so M-01 stays closed. The acknowledgement needs
  its own design (brainstorming), because it re-opens M-01's threat model.
- Forensic reports (`ruf`), which carry message content and personal data.
- A null MX at the apex, MAIL FROM `-all`, and moving DNS to Cloudflare (#22). #22 will copy
  these record values into Terraform.

### Does this trigger `cd-infra`? Yes: I4 case 2 rides on the first release

`cd-infra.yml` runs on every push to `main` that touches `infra/**` except `infra/bootstrap/**`.
E3, E4 and E5 change `infra/cdk.json` and `infra/lib`, so each merge starts a run with changes.
The guard (`guardChangeSet` in `scripts/prepare-release.mjs`) stays **clean**, because it trips
only on these:

- a `Remove`;
- a possible replacement;
- an IAM, Lambda-permission or policy type;
- an `AWS::SES::EmailIdentity`;
- a bucket lifecycle change.

A TXT value change is an in-place `Modify` of `AWS::Route53::RecordSet`, and a new TXT record is
an `Add`. Neither changes the site edge or the contact function, so on their own they would
exercise the freeze, `prod` approval and execute, but **not** the chained deploys or supersession
that case 2 must prove (review F-01).

So release 1 is **I4 case 2, unchanged, with E3 and E5 added to its change A.** Change A then
also carries the two reversible markers (the headers-policy `Comment` and the contact function's
`Description`), so `site-edge-changed` and `lambda-changed` are true and both chains run. Case 2's
revert R removes only the markers, and DMARC and SPF stay. E4's later stages are plain runs with
changes and no chains (Part C). E6 and E5's grant are a toolkit update, which must go live
**before** change A merges, because the execution role can't create an apex TXT record today
(`policy.test.mjs` denies `example.com TXT`).

## Open questions (owner decides before Task 1; recommendation first)

| #   | Question                                    | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Where do aggregate reports go?              | **A hosted DMARC report service with a free tier** (owner picks it in Task 0.4). It publishes the external-destination authorization record and turns the XML into a readable digest. Reports hold sending IPs and counts, not message content. A Gmail or other third-party mailbox **doesn't work**: RFC 7489 §7.1 needs `iwamototech.ca._report._dmarc.<their domain>`, which only the receiving domain can publish. Self-hosting through SES inbound would add a receipt rule set, a bucket and bucket policy (guarded), an apex MX and IAM, for reports that are only counts. |
| Q2  | How far to enforce?                         | **`quarantine` after 14 clean days of reports, then `reject` after 14 more.** The only legitimate sender is SES with `d=iwamototech.ca` DKIM, which aligns.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Q3  | Publish apex `v=spf1 -all`?                 | **Yes, if Task 0.2 finds no apex TXT and no other service sending as the domain.** Otherwise drop Task 3 and E5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Q4  | Delete the owner email-address identity?    | **Yes, after release 1's test message.** Then send one more test message. Rollback: recreate it and click the verification link.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Q5  | Narrow the certificate grant to what?       | **Two exact names from toolkit parameters** (`CertValidationToken1`, apex; `CertValidationToken2`, www), as the DKIM tokens already work. A `_` plus 32 `?` pattern is shorter, but a padded `_….\_domainkey` name of the same length would still match.                                                                                                                                                                                                                                                                                                                           |
| Q6  | Bundle E3 and E5 into I4 case 2's change A? | **Yes** (see above). The alternative is a markers-only change A followed by a separate DNS release, which means one more freeze cycle and the same evidence.                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Global Constraints

- The agent never runs AWS commands and never merges. The operator runs, pastes back and merges.
- One production write in flight at a time. Don't overlap with H5 (from 2026-12-17) or any operator
  release. Update the toolkit only when `FreezeAssets=false`, `PortfolioStack` is `*_COMPLETE` and
  no change set is `AVAILABLE`.
- No account ID or change-set ARN goes into the repo (Decision 17). Record run IDs and row shapes.
- DMARC record format: exactly `v=DMARC1; p=<none|quarantine|reject>; rua=<mailto:addr>[,<mailto:addr>]`.
  It is one TXT string of at most 255 characters, with no `ruf`, `pct` or `sp`.
- Every mail record keeps TTL 300 and `DeletionPolicy`/`UpdateReplacePolicy: Retain`.
- The inline application policy stays at or below 9,740 resolved characters (it is 8,337 on 2026-12-11),
  and the mail-domain managed policy at or below 6,144.
- The gate is `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` (use `pnpm.cmd` on
  Windows), plus `git diff --check`.

## Review Focus

1. **A `rua` value that breaks the record:** one containing `;`, `,` inside an address, a space or a non-`mailto:` scheme, or one that pushes the
   string past 255 characters. Expected: `loadConfig` refuses it. Test in Task 1.
2. **Enforcement without reporting:** `p=quarantine` or `p=reject` with no `rua`. Expected:
   `loadConfig` refuses it, so enforcement is never blind. Test in Task 1.
3. **An existing apex TXT record** (for example a site verification) that the stack doesn't own.
   CloudFormation's `Add` would fail and roll back the whole change A. Expected: Task 0.2 is a
   hard gate. If one exists, stop and decide between importing it and dropping E5.
4. **Narrowed certificate names that miss or over-match:** the exact `_<token>.<domain>` and
   `_<token>.www.<domain>` CNAMEs stay allowed. `_x.<domain>`, `_x._domainkey.<domain>` and
   `_<token>._domainkey.<domain>` are denied, and a toolkit with the tokens left `unused` fails its rule. Test in Task 2.
5. **Change A meets a release in flight** (H5, a freeze, another `cd-infra` run). Expected: B0's
   gate, and `cd-infra`'s concurrency and freshness checks, refuse it. Nothing executes partially.

---

## Task 0 (operator read-only; agent records): facts

- [ ] **0.1 Production access.** `aws sesv2 get-account --profile admin --region us-east-1 --query '{Production:ProductionAccessEnabled,Enforcement:EnforcementStatus,Quota:SendQuota,Suppression:SuppressionAttributes}'`.
      Expected: `Production: true`, `Enforcement: HEALTHY`. Record the quota and the suppressed
      reasons (`BOUNCE`, `COMPLAINT` expected).
- [ ] **0.2 Apex records (gate for Task 3).** `dig +short TXT iwamototech.ca` and `dig +short MX iwamototech.ca`
      (agent; public DNS). Expected: both empty. The owner confirms that no service sends mail as
      `@iwamototech.ca` other than SES's `noreply`.
- [ ] **0.3 Certificate validation names (Task 2, B1).** `aws acm describe-certificate --certificate-arn "$(aws acm list-certificates --region us-east-1 --profile admin --query "CertificateSummaryList[?DomainName=='iwamototech.ca'].CertificateArn | [0]" --output text)" --region us-east-1 --profile admin --query 'Certificate.DomainValidationOptions[].[DomainName,ResourceRecord.Name]' --output text`.
      Expected: `iwamototech.ca` → `_<32 hex>.iwamototech.ca.` and `www.iwamototech.ca` →
      `_<32 hex>.www.iwamototech.ca.`. These are public DNS names. The agent records the two tokens here.
- [ ] **0.4 Report destination (Q1).** The owner signs up with the chosen service and pastes its
      `rua` address. The agent checks authorization:
      `dig +short TXT iwamototech.ca._report._dmarc.<service domain>`, and a wildcard
      `*._report._dmarc.<service domain>` also counts. Expected: `"v=DMARC1"`. Stop if it's missing.
- [ ] **0.5 Identities.** `aws sesv2 list-email-identities --profile admin --region us-east-1 --query 'EmailIdentities[].[IdentityType,SendingEnabled]'`.
      Expected: one `DOMAIN` and one `EMAIL_ADDRESS` (the owner), and nothing else.

## Part A — Code changes

Three PRs, in this order:

- **PR 0**, this worktree's branch: the plan and the roadmap. Docs only, so no pipeline runs.
- **PR 1**, `feat/toolkit-mail-dns`: Task 2. It touches `infra/bootstrap/` only, so `cd-infra`
  doesn't run.
- **PR 2**, `feat/dmarc-reporting`: Tasks 1, 3 and 4. **Merging it is I4 case 2's "merge change
  A"**. Hold it until B1 is done and B2 says merge.

### Task 1: DMARC configuration and record (E3)

**Files:**

- Modify: `infra/lib/config.ts` (`DomainConfig`, new `dmarcConfig`)
- Modify: `infra/lib/constructs/mail-domain.ts` (`MailDomainProps.dmarc`, drop `IMPORTED_IDENTITY.dmarcValue`)
- Modify: `infra/lib/portfolio-stack.ts:84` (pass `config.domain.dmarc`)
- Modify: `infra/cdk.json` (`portfolio.domain.dmarc`)
- Test: `infra/test/portfolio-app.test.ts`, `infra/test/mail-domain.test.ts`

**Interfaces:**

- Produces: `export type DmarcPolicy = 'none' | 'quarantine' | 'reject'`;
  `export interface DmarcConfig { policy: DmarcPolicy; reportTo: string[] }` in `config.ts`.
  `DomainConfig.dmarc: DmarcConfig` is required when `domain` is set, defaulting to
  `{ policy: 'none', reportTo: [] }` when absent.
  `export function dmarcRecordValue(dmarc: DmarcConfig): string` in `mail-domain.ts`.
  `MailDomainProps.dmarc: DmarcConfig`.

- [ ] **Step 1: Failing tests.**
  - `mail-domain.test.ts`: `dmarcRecordValue({ policy: 'none', reportTo: [] })` is
    `'v=DMARC1; p=none;'` (unchanged live value, so a release without config change has no DMARC row). `dmarcRecordValue({ policy: 'none', reportTo: ['mailto:a@r.example'] })` is
    `'v=DMARC1; p=none; rua=mailto:a@r.example'`. Two addresses are joined with `,`. The synth
    with `dmarc: { policy: 'quarantine', reportTo: ['mailto:a@r.example'] }` publishes
    `_dmarc.example.com.` TXT `['"v=DMARC1; p=quarantine; rua=mailto:a@r.example"']`, TTL `'300'`.
  - `portfolio-app.test.ts` (the `loadConfig` path): it reads `dmarc` from `cdk.json` and
    defaults to `none` with no reports. It throws `/portfolio.domain.dmarc/` for each of these:
    policy `'monitor'`;
    `reportTo: ['https://x']`, `['mailto:a@b;p=none']`, `['mailto:a@b,c@d']`, `['mailto:a b@c']`;
    a list that makes the value longer than 255 characters; and `policy: 'quarantine'` or
    `'reject'` with `reportTo: []`.
- [ ] **Step 2:** Run `pnpm --filter @portfolio/infra test mail-domain portfolio-app`. Expected: the new cases fail.
- [ ] **Step 3: Implement.**
  - `dmarcConfig(raw: unknown): DmarcConfig` follows the `cspConfig` pattern.
  - An address must match `/^mailto:[^\s;,!@]+@[a-z0-9.-]+\.[a-z]{2,}$/i`.
  - The length check calls `dmarcRecordValue`. Import it from the construct, or move it to
    `config.ts` and re-export it, whichever avoids a cycle.
  - `MailDomain` uses `dmarcRecordValue(props.dmarc)`.
  - The `IMPORTED_IDENTITY` doc comment says the DMARC value now comes from `cdk.json`.
  - Set `cdk.json` `portfolio.domain.dmarc` to `{ "policy": "none", "reportTo": ["mailto:<Task 0.4 address>"] }`.
- [ ] **Step 4:** Run the gate. Expected: green. Check that `infra/cdk.check.out`'s `MailDmarc…`
      value contains `rua=`.
- [ ] **Step 5:** Commit `feat(infra): send DMARC aggregate reports from cdk.json configuration`.

### Task 2: Toolkit grants for the apex SPF record and exact certificate names (E5 grant, E6)

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs` (two parameters, one rule)
- Modify: `infra/bootstrap/portfolio-execution-policy.json` (`DnsValidationAndAliases`)
- Modify: `infra/bootstrap/portfolio-mail-domain-policy.json` (new `ApexSpfRecord` Sid)
- Modify: `infra/bootstrap/README.md` (parameter table; "Replacing a CloudFront or ACM resource": a new certificate needs new tokens)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Produces: toolkit parameters `CertValidationToken1` and `CertValidationToken2`, each
  `stringParameter('[a-f0-9]{32}|unused', 'unused')`. Rule `CertValidationTokens` uses the same
  `RuleCondition` as `MailDomainDkimTokens`, and asserts that each is not `unused`.
  `export const CERT_VALIDATION_TOKEN_PARAMETERS = ['CertValidationToken1', 'CertValidationToken2']`.

- [ ] **Step 1: Failing tests** in `policy.test.mjs`.
  - Extend `resolveMailName` to substitute `CertValidationToken[12]`, using fixture tokens
    `'d'.repeat(31) + '1'` and `'e'.repeat(31) + '2'`.
  - In `mail DNS changes are limited…`:
    - **Allowed:** `example.com TXT`, `_<cert1>.example.com CNAME` and
      `_<cert2>.www.example.com CNAME`.
    - **Denied:** `_x.example.com CNAME`, `_x._domainkey.example.com CNAME`,
      `_<cert1>._domainkey.example.com CNAME`, `_<cert2>.example.com CNAME`, `www.example.com TXT`
      and `example.com MX`.
    - Remove `example.com TXT` from the denied list and `_x.example.com CNAME` from the allowed list.
  - New test: the `CertValidationTokens` rule asserts that both parameters are not `unused`,
    under the same condition as `MailDomainDkimTokens`.
  - The existing inline-size (≤ 9,740) and managed-size (≤ 6,144) tests stay unchanged.
- [ ] **Step 2:** Run `node --test infra/bootstrap/policy.test.mjs`. Expected: the new assertions fail.
- [ ] **Step 3: Implement.**
  - `DnsValidationAndAliases`: `_*.${DomainName}` becomes `_${CertValidationToken1}.${DomainName}`,
    and `_*.www.${DomainName}` becomes `_${CertValidationToken2}.www.${DomainName}`.
  - `ApexSpfRecord`: `route53:ChangeResourceRecordSets` on `hostedzone/${HostedZoneId}`, with
    `ForAllValues:StringLike` names `[${DomainName}]` and `ForAllValues:StringEquals` types `["TXT"]`.
- [ ] **Step 4:** Run the gate. Expected: green. Note the new inline size in the commit body.
- [ ] **Step 5:** Commit `feat(toolkit): grant the apex SPF record and pin certificate validation names`.

### Task 3: Apex SPF record (E5; drop if Q3 is no)

**Files:** Modify `infra/lib/constructs/mail-domain.ts`. Test: `infra/test/mail-domain.test.ts`, `infra/test/portfolio-stack.test.ts`.

**Interfaces:** Produces the construct child `ApexSpf` (`TxtRecord`, apex, logical ID `MailApexSpf…`).

- [ ] **Step 1: Failing tests.**
  - `mail-domain.test.ts`: `record('example.com.', 'TXT', ['"v=spf1 -all"'])`, retained.
    The counts become 7 records and 8 literal resources (`creates exactly six records` is renamed).
  - `portfolio-stack.test.ts`: the record list gains `MailApexSpf…`, and the total becomes `4 + 7`.
- [ ] **Step 2:** Run `pnpm --filter @portfolio/infra test mail-domain portfolio-stack`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add one `TxtRecord` (no `recordName`, `IMPORTED_IDENTITY.recordTtl`)
      to the `records` array, so it's retained.
- [ ] **Step 4:** Run the gate. Expected: green.
- [ ] **Step 5:** Commit `feat(infra): publish a no-sender SPF record at the apex`.

### Task 4: I4 case 2 markers (change A's reversible part)

**Files:**

- Modify: `infra/lib/constructs/security-headers.ts:35`
- Modify: `infra/lib/constructs/contact-service.ts:129`
- Test: `infra/test/portfolio-stack.test.ts:146`, and any test that pins the headers comment.

- [ ] **Step 1:** Change the tests to expect these:
  - comment `Site security headers; CSP ${mode}; I4 case 2`;
  - description `Contact form handler (NestJS); I4 case 2`.
- [ ] **Step 2:** Run them. Expected: FAIL. Then change the two strings. Expected: PASS, and the gate is green.
- [ ] **Step 3:** Commit `test(cd): mark the headers policy and contact function for I4 case 2`.
      Open PR 2 as a **draft** titled "I4 case 2 change A: DMARC reports, apex SPF, markers".

## Part B — Rollout (operator runs; agent gates)

- [ ] **B0: Gate.**
  - Task 0 is recorded. `FreezeAssets=false`, `PortfolioStack` is `*_COMPLETE`, and no change set
    is `AVAILABLE`.
  - No H5 or operator release is in progress, and no `cd-infra` run is queued.
  - Last `complete` job green.
- [ ] **B1: Toolkit (PR 1 merged).**
  - Follow [Update the toolkit](../../../infra/bootstrap/README.md#update-the-toolkit), with
    `--parameter-overrides CertValidationToken1=<0.3 apex> CertValidationToken2=<0.3 www>`.
  - **Gate (agent, on `review_toolkit_change_set`):** the only rows are `Modify` of
    `CloudFormationExecutionRole` (inline policy) and of the mail-domain managed policy, plus the
    two new parameters. Stop on any replacement or other resource.
  - Execute, then wait for `UPDATE_COMPLETE`.
- [ ] **B2: Release 1 = I4 case 2.** Run [the case 2 script](2026-12-02-publication-and-cicd.md#task-i4-reusable-release-build-and-cd-inframyml)
      exactly as written ("Merge change A" means merge PR 2), with these additions:
  - **A's plan (agent gate):** `guard=clean`, `has-changes=true`, `site-edge-changed=true` and
    `lambda-changed=true`. The rows must be exactly the following. Stop on any other row.
    - `Modify AWS::Route53::RecordSet MailDmarc…` (`ResourceRecords`, `Replacement: False`)
    - `Add AWS::Route53::RecordSet MailApexSpf…`
    - `Modify AWS::CloudFront::ResponseHeadersPolicy` (`Comment`)
    - `Modify AWS::Lambda::Function ContactFunction…` (`Description`)
    - `CDKMetadata`, if present
  - **After A′ executes:**
    - `dig +short TXT _dmarc.iwamototech.ca` shows the Task 1 value, and
      `dig +short TXT iwamototech.ca` shows `"v=spf1 -all"`.
    - The form submission yields one email. Its `Authentication-Results` header shows
      `dkim=pass header.d=iwamototech.ca`, `spf=pass smtp.mailfrom=mail.iwamototech.ca` and
      `dmarc=pass`. Paste only those three tokens.
  - **Revert R** reverts **Task 4's commit only**. Its plan rows: the headers policy `Modify` and
    the function `Modify` only, with DMARC and SPF untouched.
  - **Record** every run ID the script asks for, plus F-01's chained claims
    (`workflow_ref` = `cd-infra.yml@refs/heads/main`).
- [ ] **B3: First reports (24–72 h).** The owner pastes the service's summary. Expected: the only
      sources are Amazon SES, with DKIM aligned and passing on 100% of messages. An unknown source
      means stop and investigate before Part C.

## Part C — DMARC enforcement (E4)

Each stage is a one-line PR changing `cdk.json` `portfolio.domain.dmarc.policy` (Task 1's tests
update its expected value). Its `cd-infra` run must show `guard=clean`, `has-changes=true` and no
chains, with exactly one row, `Modify AWS::Route53::RecordSet MailDmarc…`. The run then needs the
freeze, the `prod` approval, execute, a green `complete` and the reopen (README › Infra CD).

- [ ] **C1: `quarantine`.** Gate: at least 14 days of reports since B2, with every SES message
      DKIM-aligned and passing, and no legitimate unaligned source. After execute, `dig` shows
      `p=quarantine`, and one test message arrives in the inbox (not spam) with `dmarc=pass`.
      Commit `feat(infra): quarantine mail that fails DMARC`.
- [ ] **C2: `reject`.** Same gate, at least 14 days after C1. Commit `feat(infra): reject mail that fails DMARC`.
- **Rollback (either stage):** revert the PR. The run restores the previous policy. TTL is 300 s.

## Part D — Records and the owner identity (E1, E2)

- [ ] **D1 (operator, Q4, after B2's test message):**
      `aws sesv2 delete-email-identity --email-identity "$OWNER_EMAIL" --profile admin --region us-east-1`.
      Then submit one test message and confirm exactly one owner email. Rollback:
      `create-email-identity`, then the verification link.
- [ ] **D2 (agent, one docs PR):**
  - ROADMAP: #6 (production access granted 2026-12-11), #24 (reporting and stage dates), the
    Phase 2 SES line.
  - SES plan: tick D1, E1 and E2 with pointers here.
  - Publication plan: the J2 table gains the case 2 run IDs, and "I4 case 2" moves to done.
  - README: the Alarms paragraph's "While SES is in the sandbox…" sentence changes to say
    production access is enabled and the IAM recipient condition is what keeps mail owner-only.
  - This plan: the Task 0 results and evidence.
  - Commit `docs: record SES production access, DMARC reporting and I4 case 2`.
