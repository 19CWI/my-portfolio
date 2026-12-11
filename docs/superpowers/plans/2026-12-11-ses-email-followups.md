# SES and Email Follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Parts B and D are interactive: the operator runs the AWS commands and pastes the output back. The agent parses it, applies the gates and never runs AWS commands itself.

**Goal:** Close the SES and email items that can ship before Cloudflare (#22), now that SES has
production access. They are an apex SPF record, a narrower certificate-validation DNS grant in the
toolkit, and the production-access records. The one stack change also serves as `cd-infra`'s
verification case 2 (I4). DMARC reporting and enforcement wait for #22 (roadmap #24).

**Architecture:** An apex `v=spf1 -all` TXT record joins the `MailDomain` construct. The toolkit's
mail-domain policy gets an exact apex-TXT grant, and its `_*` certificate-validation patterns
become two exact names passed as toolkit parameters, the way the DKIM tokens already are. The
stack change ships through `cd-infra`, and the toolkit change through the operator's toolkit
review flow.

**Tech Stack:** AWS CDK (TypeScript, Vitest), the `PortfolioToolkit` CloudFormation template
(`infra/bootstrap/toolkit.mjs`, `node --test`), Route 53, SES v2, GitHub Actions (`cd-infra.yml`).

**Spec:** [ROADMAP.md](../../../ROADMAP.md) #6 and #24. This plan finishes
[SES domain identity, Parts D–E and their follow-ups](2026-12-02-ses-domain-identity.md#part-d--ses-production-access-deferred-decision-5)
and runs [I4 verification case 2](2026-12-02-publication-and-cicd.md#task-i4-reusable-release-build-and-cd-inframyml).

## Outstanding SES and email changes

| #   | Change                                                                                  | Status                                         | Where it lands                        | Triggers `cd-infra`?                                       |
| --- | --------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------- | ---------------------------------------------------------- |
| E1  | Record SES production access (ROADMAP #6, SES plan D1/E1/E2, README's sandbox note)     | This plan                                      | Docs only                             | No: docs aren't under `infra/`                             |
| E2  | Retire the owner email-address identity (SES plan E1)                                   | **Kept** (Decision 4)                          | n/a                                   | No                                                         |
| E3  | DMARC aggregate reporting (`rua`)                                                       | **Deferred to #24, after #22** (Decisions 1–2) | Terraform, Cloudflare DMARC reporting | No: Terraform runs through `terraform.yml`                 |
| E4  | DMARC enforcement, `none` → `quarantine` → `reject`                                     | **Deferred to #24, after #22**                 | Terraform                             | No                                                         |
| E5  | Apex `v=spf1 -all` (the apex never sends; SES uses `mail.<domain>`)                     | This plan (Decision 3)                         | `infra/lib` + toolkit grant           | **Yes:** `Add` of a `RecordSet` (the toolkit part doesn't) |
| E6  | Narrow the toolkit's `_*.${DomainName}` CNAME grant, which also matches `_x._domainkey` | This plan (Decision 5)                         | `infra/bootstrap/`                    | No: `cd-infra` ignores `infra/bootstrap/**`                |

**Out of scope:**

- **The visitor acknowledgement email (Phase 3).** Production access lifts only the sandbox. The
  Lambda role and the workload boundary still allow only the owner as a recipient
  (`ForAllValues:StringEquals ses:Recipients`), so M-01 stays closed. The acknowledgement needs
  its own design, because it re-opens M-01's threat model.
- Forensic DMARC reports (`ruf`), which carry message content and personal data.
- A null MX at the apex, and MAIL FROM `-all`.

### Does this trigger `cd-infra`? Yes: I4 case 2 rides on E5

`cd-infra.yml` runs on every push to `main` that touches `infra/**` except `infra/bootstrap/**`.
E5 changes `infra/lib/constructs/mail-domain.ts`, so its merge starts a run with changes. The
guard (`guardChangeSet` in `scripts/prepare-release.mjs`) stays **clean**, because it trips only
on these:

- a `Remove`;
- a possible replacement;
- an IAM, Lambda-permission or policy type;
- an `AWS::SES::EmailIdentity`;
- a bucket lifecycle change.

A new TXT record is an `Add` of `AWS::Route53::RecordSet`. On its own, though, it would exercise
the freeze, the `prod` approval and execute, but **not** the chained deploys or supersession that
case 2 must prove (review F-01).

So the release is **I4 case 2, unchanged, with E5 added to its change A** (Decision 6). Change A
also carries the two reversible markers (the headers-policy `Comment` and the contact function's
`Description`), so `site-edge-changed` and `lambda-changed` are true and both chains run. Case 2's
revert R removes only the markers, and the SPF record stays.

E6 and E5's grant are a toolkit update, which must go live **before** change A merges, because
the execution role can't create an apex TXT record today (`policy.test.mjs` denies
`example.com TXT`).

## Decisions (2026-12-11, owner)

1. **DMARC reports go to Cloudflare's DMARC reporting,** which is available only once Cloudflare
   is the zone's DNS (#22). Self-hosting through SES inbound and a hosted third-party service
   were both declined. A Gmail address can't receive them: RFC 7489 §7.1 needs an authorization
   record that only the receiving domain can publish.
2. **#24 stays a separate roadmap item, blocked on #22.** #22 moves `_dmarc` into Terraform with
   its current value (`v=DMARC1; p=none;`). #24 then adds Cloudflare's `rua` and tightens the
   policy in Terraform.
3. **Apex `v=spf1 -all` ships now in CDK,** if Task 0.2 finds no apex TXT and no other sender.
   #22 copies the value into Terraform.
4. **Keep the owner email-address identity.** It's no longer required as a sandbox recipient,
   and it's harmless.
5. **Exact certificate-validation names** come from two toolkit parameters: `CertValidationToken1`
   (apex) and `CertValidationToken2` (www). The `_` plus 32 `?` pattern was declined, because a
   padded `_…._domainkey` name of the same length would still match.
6. **E5 rides in I4 case 2's change A.**
7. **#24's enforcement path, for its own plan:** `quarantine` after 14 days of reports showing
   only SES with aligned DKIM, then `reject` after 14 more.

## Global Constraints

- The agent never runs AWS commands and never merges. The operator runs, pastes back and merges.
- One production write in flight at a time. Don't overlap with H5 (from 2026-12-17) or any operator
  release. Update the toolkit only when `FreezeAssets=false`, `PortfolioStack` is `*_COMPLETE` and
  no change set is `AVAILABLE`.
- No account ID or change-set ARN goes into the repo (Decision 17 of the publication plan). Record
  run IDs and row shapes.
- The apex SPF value is exactly `v=spf1 -all`. It keeps TTL 300 and
  `DeletionPolicy`/`UpdateReplacePolicy: Retain`, like the other mail records.
- The inline application policy stays at or below 9,740 resolved characters (it is 8,337 on
  2026-12-11), and the mail-domain managed policy at or below 6,144.
- The gate is `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` (use `pnpm.cmd` on
  Windows), plus `git diff --check`.

## Review Focus

1. **An existing apex TXT record** (for example a site verification) that the stack doesn't own.
   CloudFormation's `Add` would fail and roll back the whole change A. Expected: Task 0.2 is a
   hard gate. If one exists, stop and decide between importing it and dropping E5.
2. **Narrowed certificate names that miss or over-match:** the exact `_<token1>.<domain>` and
   `_<token2>.www.<domain>` CNAMEs stay allowed. `_x.<domain>`, `_x._domainkey.<domain>`,
   `_<token1>._domainkey.<domain>` and swapped tokens (`_<token2>.<domain>`) are denied. A toolkit
   with the tokens left `unused` fails its rule. Test in Task 1.
3. **A later certificate replacement with new validation names.** Expected: the stack update fails
   with an access denial before any DNS change, and the README's replacement procedure says to
   update both tokens first. Documented in Task 1.
4. **Change A meets a release in flight** (H5, a freeze, another `cd-infra` run). Expected: B0's
   gate, and `cd-infra`'s concurrency and freshness checks, refuse it. Nothing executes partially.

---

## Task 0 (operator read-only; agent records): facts

- [ ] **0.1 Production access.** `aws sesv2 get-account --profile admin --region us-east-1 --query '{Production:ProductionAccessEnabled,Enforcement:EnforcementStatus,Quota:SendQuota,Suppression:SuppressionAttributes}'`.
      Expected: `Production: true` and `Enforcement: HEALTHY`. Record the quota and the
      suppressed reasons (`BOUNCE` and `COMPLAINT` expected).
- [ ] **0.2 Apex records (gate for Task 2).** The agent runs `dig +short TXT iwamototech.ca` and
      `dig +short MX iwamototech.ca` (public DNS). Expected: both empty. The owner confirms that
      no service sends mail as `@iwamototech.ca` other than SES's `noreply`.
- [ ] **0.3 Certificate validation names (Task 1, B1).** Run:
      `aws acm describe-certificate --certificate-arn "$(aws acm list-certificates --region us-east-1 --profile admin --query "CertificateSummaryList[?DomainName=='iwamototech.ca'].CertificateArn | [0]" --output text)" --region us-east-1 --profile admin --query 'Certificate.DomainValidationOptions[].[DomainName,ResourceRecord.Name]' --output text`.
      Expected: `iwamototech.ca` → `_<32 hex>.iwamototech.ca.` and `www.iwamototech.ca` →
      `_<32 hex>.www.iwamototech.ca.`. These are public DNS names. The agent records the two
      tokens here.

## Part A — Code changes

Three PRs, in this order:

- **PR 0**, this worktree's branch: the plan and the roadmap. Docs only, so no pipeline runs.
- **PR 1**, `feat/toolkit-mail-dns`: Task 1. It touches `infra/bootstrap/` only, so `cd-infra`
  doesn't run.
- **PR 2**, `feat/apex-spf`: Tasks 2 and 3. **Merging it is I4 case 2's "merge change A".** Hold
  it until B1 is done and B2 says merge.

### Task 1: Toolkit grants for the apex SPF record and exact certificate names (E5 grant, E6)

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs` (two parameters, one rule)
- Modify: `infra/bootstrap/portfolio-execution-policy.json` (`DnsValidationAndAliases`)
- Modify: `infra/bootstrap/portfolio-mail-domain-policy.json` (new `ApexSpfRecord` Sid)
- Modify: `infra/bootstrap/README.md`. Add the two parameters to the parameter table, and add to
  "Replacing a CloudFront or ACM resource" that a new certificate needs new tokens before its
  stack update.
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Produces: toolkit parameters `CertValidationToken1` and `CertValidationToken2`, each
  `stringParameter('[a-f0-9]{32}|unused', 'unused')`. Rule `CertValidationTokens` uses the same
  `RuleCondition` as `MailDomainDkimTokens`, and asserts that each is not `unused`. Also
  `export const CERT_VALIDATION_TOKEN_PARAMETERS = ['CertValidationToken1', 'CertValidationToken2']`.

- [ ] **Step 1: Failing tests** in `policy.test.mjs`.
  - Extend `resolveMailName` to substitute `CertValidationToken[12]`, using fixture tokens
    `'d'.repeat(31) + '1'` and `'e'.repeat(31) + '2'`.
  - In `mail DNS changes are limited…`:
    - **Allowed:** `example.com TXT`, `_<cert1>.example.com CNAME` and
      `_<cert2>.www.example.com CNAME`.
    - **Denied:** `_x.example.com CNAME`, `_x._domainkey.example.com CNAME`,
      `_<cert1>._domainkey.example.com CNAME`, `_<cert2>.example.com CNAME`,
      `www.example.com TXT` and `example.com MX`.
    - Remove `example.com TXT` from the denied list and `_x.example.com CNAME` from the allowed
      list.
  - New test: the `CertValidationTokens` rule asserts that both parameters are not `unused`,
    under the same condition as `MailDomainDkimTokens`.
  - The existing inline-size (≤ 9,740) and managed-size (≤ 6,144) tests stay unchanged.
- [ ] **Step 2:** Run `node --test infra/bootstrap/policy.test.mjs`. Expected: the new assertions
      fail.
- [ ] **Step 3: Implement.**
  - `DnsValidationAndAliases`: `_*.${DomainName}` becomes `_${CertValidationToken1}.${DomainName}`,
    and `_*.www.${DomainName}` becomes `_${CertValidationToken2}.www.${DomainName}`.
  - `ApexSpfRecord`: `route53:ChangeResourceRecordSets` on `hostedzone/${HostedZoneId}`, with
    `ForAllValues:StringLike` names `[${DomainName}]` and `ForAllValues:StringEquals` types
    `["TXT"]`.
- [ ] **Step 4:** Run the gate. Expected: green. Note the new inline size in the commit body.
- [ ] **Step 5:** Commit `feat(toolkit): grant the apex SPF record and pin certificate validation names`.

### Task 2: Apex SPF record (E5)

**Files:** Modify `infra/lib/constructs/mail-domain.ts`. Test: `infra/test/mail-domain.test.ts`,
`infra/test/portfolio-stack.test.ts`.

**Interfaces:** Produces the construct child `ApexSpf` (`TxtRecord` at the apex, logical ID
`MailApexSpf…`).

- [ ] **Step 1: Failing tests.**
  - `mail-domain.test.ts`: `record('example.com.', 'TXT', ['"v=spf1 -all"'])`, retained. The
    counts become 7 records and 8 literal resources (rename `creates exactly six records`). The
    DMARC test still expects `'"v=DMARC1; p=none;"'`.
  - `portfolio-stack.test.ts`: the record list gains `MailApexSpf…`, and the total becomes
    `4 + 7`.
- [ ] **Step 2:** Run `pnpm --filter @portfolio/infra test mail-domain portfolio-stack`. Expected:
      FAIL.
- [ ] **Step 3: Implement.** Add one `TxtRecord` (no `recordName`, `IMPORTED_IDENTITY.recordTtl`)
      to the `records` array, so it's retained.
- [ ] **Step 4:** Run the gate. Expected: green.
- [ ] **Step 5:** Commit `feat(infra): publish a no-sender SPF record at the apex`.

### Task 3: I4 case 2 markers (change A's reversible part)

**Files:**

- Modify: `infra/lib/constructs/security-headers.ts:35`
- Modify: `infra/lib/constructs/contact-service.ts:129`
- Test: `infra/test/portfolio-stack.test.ts:146`, and any test that pins the headers comment.

- [ ] **Step 1:** Change the tests to expect these:
  - comment `Site security headers; CSP ${mode}; I4 case 2`;
  - description `Contact form handler (NestJS); I4 case 2`.
- [ ] **Step 2:** Run them. Expected: FAIL. Then change the two strings. Expected: PASS, and the
      gate is green.
- [ ] **Step 3:** Commit `test(cd): mark the headers policy and contact function for I4 case 2`.
      Open PR 2 as a **draft** titled "I4 case 2 change A: apex SPF and markers".

## Part B — Rollout (operator runs; agent gates)

- [ ] **B0: Gate.**
  - Task 0 is recorded. `FreezeAssets=false`, `PortfolioStack` is `*_COMPLETE`, and no change set
    is `AVAILABLE`.
  - No H5 or operator release is in progress, and no `cd-infra` run is queued.
  - The last `complete` job was green.
- [ ] **B1: Toolkit (PR 1 merged).**
  - Follow [Update the toolkit](../../../infra/bootstrap/README.md#update-the-toolkit), with
    `--parameter-overrides CertValidationToken1=<0.3 apex> CertValidationToken2=<0.3 www>`.
  - **Gate (agent, on `review_toolkit_change_set`):** the only rows are a `Modify` of
    `CloudFormationExecutionRole` (its inline policy) and of the mail-domain managed policy, plus
    the two new parameters. Stop on any replacement or any other resource.
  - Execute, then wait for `UPDATE_COMPLETE`.
- [ ] **B2: The release = I4 case 2.** Run [the case 2 script](2026-12-02-publication-and-cicd.md#task-i4-reusable-release-build-and-cd-inframyml)
      exactly as written ("Merge change A" means merge PR 2), with these additions:
  - **A's plan (agent gate):** `guard=clean`, `has-changes=true`, `site-edge-changed=true` and
    `lambda-changed=true`. The rows must be exactly the following. Stop on any other row.
    - `Add AWS::Route53::RecordSet MailApexSpf…`
    - `Modify AWS::CloudFront::ResponseHeadersPolicy` (`Comment`)
    - `Modify AWS::Lambda::Function ContactFunction…` (`Description`)
    - `CDKMetadata`, if present
  - **After A′ executes:**
    - `dig +short TXT iwamototech.ca` shows `"v=spf1 -all"`.
    - The form submission yields one email. Its `Authentication-Results` header shows
      `dkim=pass header.d=iwamototech.ca`, `spf=pass smtp.mailfrom=mail.iwamototech.ca` and
      `dmarc=pass`. Paste only those three tokens. The apex record doesn't affect SES mail,
      which uses the `mail.` MAIL FROM domain.
  - **Revert R** reverts **Task 3's commit only**. Its plan rows: the headers-policy `Modify` and
    the function `Modify` only. The SPF record stays.
  - **Record** every run ID the script asks for, plus F-01's chained claims
    (`workflow_ref` = `cd-infra.yml@refs/heads/main`).

## Part C — Deferred to #24, after #22

#24's own plan, written once #22 has moved DNS, does these:

- Turn on Cloudflare's DMARC reporting for the zone, and add its `rua` address to the
  Terraform-managed `_dmarc` record. Check first that #22 moved the record unchanged
  (`v=DMARC1; p=none;`).
- Enforce with Decision 7's gates: `quarantine` after 14 days of reports showing only SES with
  aligned DKIM, then `reject` after 14 more. Each stage needs one test message with `dmarc=pass`
  that lands in the inbox.
- Ship each change through `terraform.yml`'s reviewed plan and apply, not `cd-infra`.

## Part D — Records (E1)

- [ ] **D1 (agent, one docs PR after B2):**
  - ROADMAP: #6 (production access granted 2026-12-11), the Phase 2 SES line, and #24 left
    blocked on #22.
  - SES plan: tick D1, E1 (the owner identity is kept by decision) and E2, with pointers here.
  - Publication plan: the J2 table gains the case 2 run IDs, and "I4 case 2" moves to done.
  - README: the Alarms paragraph's "While SES is in the sandbox…" sentence changes to say
    production access is enabled and the IAM recipient condition is what keeps mail owner-only.
  - This plan: the Task 0 results and the evidence.
  - Commit `docs: record SES production access, the apex SPF record and I4 case 2`.
