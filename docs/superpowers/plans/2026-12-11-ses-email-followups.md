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
  release. B1's toolkit **policy** update runs only when `FreezeAssets=false`, `PortfolioStack` is
  `*_COMPLETE` and no change set is `AVAILABLE`. The parameter-only `FreezeAssets` updates that
  case 2 uses (freeze before an approval, reopen after) are part of the release itself and are
  exempt.
- No account ID or change-set ARN goes into the repo (Decision 17 of the publication plan). Record
  run IDs and row shapes.
- The apex SPF value is exactly `v=spf1 -all`, with TTL 300. Its record uses
  `RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE`, which CDK 2.278 renders as `DeletionPolicy:
RetainExceptOnCreate` and `UpdateReplacePolicy: Retain`. A rolled-back release then deletes the
  record it just created, instead of leaving an orphan. This repo can't import an orphaned simple
  record: SES plan B3/B4 found CloudFormation requires a `SetIdentifier`. Every other mail record
  keeps plain `Retain`.
- Merge PR 1 and PR 2 with a **merge commit** (the repo also allows squash), so Task 3's marker
  commit survives as its own commit. R is defined as a content patch either way (B2).
- The inline application policy stays at or below 9,740 resolved characters (it is 8,337 on
  2026-12-11), and the mail-domain managed policy at or below 6,144.
- The gate is `env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check` (use `pnpm.cmd` on
  Windows), plus `git diff --check`.

## Review Focus

1. **An existing apex TXT record** (for example a site verification) that the stack doesn't own.
   CloudFormation's `Add` would fail and roll back the whole change A. Expected: Task 0.2 is a
   hard gate, rechecked authoritatively in B0. If one exists, **drop E5 from change A** (I4 case 2
   still runs with the two markers). Moving the existing set into the stack is a separately
   reviewed migration that keeps all its values. It can't be an import (Global Constraints).
2. **Narrowed certificate names that miss or over-match:** the exact `_<token1>.<domain>` and
   `_<token2>.www.<domain>` CNAMEs stay allowed. `_x.<domain>`, `_x._domainkey.<domain>`,
   `_<token1>._domainkey.<domain>` and swapped tokens (`_<token2>.<domain>`) are denied. A toolkit
   with the tokens left `unused` fails its rule. Names and types are now paired, so
   `<domain> CNAME`, `_<token1>.<domain> A` and `www.<domain> TXT` are denied as well. Test in Task 1.
3. **A later certificate change.** Ordinary renewal, and a same-name replacement in the same
   account, reuse ACM's validation records, so the tokens stay valid. A certificate for a **new
   name** gets a new record, and the two parameters are fixed to apex and www. Expected: its stack
   update fails with an access denial before any DNS change. The README procedure is a reviewed
   toolkit **template** change, not just a parameter change:
   - widen `RequestCertificate`'s `acm:DomainNames` to the new name;
   - add a parameter and an exact `CertificateValidation` name for its record, keeping the old
     names;
   - read the new record from ACM, release, and remove the old names only after cutover.

   Documented in Task 1.

4. **Change A meets a release in flight** (H5, a freeze, another `cd-infra` run). Expected: B0's
   gate, and `cd-infra`'s concurrency and freshness checks, refuse it. Nothing executes partially.
5. **A failed change A.** If a marker update fails after the SPF record was created, the rollback
   deletes the new record (`RetainExceptOnCreate`), and a re-plan creates it again cleanly. Test
   in Task 2: the template carries `RetainExceptOnCreate` on `MailApexSpf…` only.
6. **The apex TXT grant allows any TXT value at the apex,** not just SPF. Route 53 conditions can
   scope a change by name, type and action, but not by record value. The toolkit review in B1
   calls it apex TXT access, and the stack is its only writer. It exists only for the release:
   step W withdraws it on every path once the rollout settles, and B2 checks that the record's
   hosted zone is the one Task 0.2 inspected.

---

## Task 0 (operator read-only; agent records): facts

- [x] **0.1 Production access.**
      `aws sesv2 get-account --profile admin --region us-east-1 --query '{Production:ProductionAccessEnabled,Sending:SendingEnabled,Enforcement:EnforcementStatus,Quota:SendQuota,Suppression:SuppressionAttributes}'`.
      Expected: `Production: true`, `Sending: true` (account-level sending) and
      `Enforcement: HEALTHY`. Record the quota and the suppressed reasons (`BOUNCE` and
      `COMPLAINT` expected). Once this is recorded, D0 records production access right away,
      independent of the I4 drill.
  - **Result (2026-12-11):** `Production: true`, `Sending: true`, `Enforcement: HEALTHY`. Quota
    50,000 per 24 hours at 14 per second. Suppressed reasons `BOUNCE` and `COMPLAINT`.
- [x] **0.2 Apex TXT and senders (decides E5 before B1; the zone check repeats in B0 and B2).**
      **The gate is the absence of an apex `TXT` set.** Apex `MX`, `CAA` or other types can
      coexist with SPF and don't block it.
  - **Zone.**
    `aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --profile admin --query "ResourceRecordSets[?Name=='iwamototech.ca.'].Type" --output text`.
    Expected: no `TXT` in the list.
  - **Delegation.** Compare
    `aws route53 get-hosted-zone --id "$HOSTED_ZONE_ID" --profile admin --query DelegationSet.NameServers --output text`
    with `dig +short NS iwamototech.ca` (agent). Expected: the same four name servers, so the
    zone checked is the zone the public resolves.
  - **Authoritative answer** (agent), against one of those name servers:
    `dig +norecurse +noall +comments +answer TXT iwamototech.ca @<name server>`. Expected:
    `status: NOERROR`, the `aa` flag set, and no `TXT` answer. A failed lookup (`SERVFAIL`, a
    timeout, no `aa`) is not "empty", so stop.
  - **Senders (owner).** No legitimate sender uses the apex `iwamototech.ca` as its SMTP MAIL
    FROM (envelope sender) or HELO name. SES sends from `noreply@iwamototech.ca` with MAIL FROM
    `mail.iwamototech.ca`.
  - **SES identity.**
    `aws sesv2 get-email-identity --email-identity iwamototech.ca --profile admin --region us-east-1 --query '{Verified:VerifiedForSendingStatus,Dkim:DkimAttributes.Status,MailFrom:MailFromAttributes.MailFromDomainStatus,OnMxFailure:MailFromAttributes.BehaviorOnMxFailure}'`.
    Expected: `true`, `SUCCESS`, `SUCCESS`, `USE_DEFAULT_VALUE`. Account-level sending is 0.1's
    `Sending`. If the custom MAIL FROM ever fails, SES falls back to an `amazonses.com` envelope
    sender, never the apex, so the apex record still doesn't apply. DKIM alignment keeps DMARC
    passing either way.
  - **Outcome.** No apex TXT means the **SPF path**. An existing apex TXT means the
    **marker-only path** (see "Marker-only fallback"). Record which one.
  - **TXT snapshot** (used whenever an apex TXT set is found: here, in B0, or in the late path).
    The type-only zone query above can't capture values, so save the full set in the private
    folder:

    ```sh
    WORK="$HOME/portfolio-releases/ses-email" && mkdir -p "$WORK"
    aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --profile admin --output json \
      --query "ResourceRecordSets[?Name=='iwamototech.ca.' && Type=='TXT']" > "$WORK/apex-txt-snapshot.json"
    ```

    A later **snapshot match** saves the same query to `apex-txt-now.json` and compares the two
    files with `cmp`. Values aren't shared, only `match` or `differ`.

  - **Result (2026-12-11): the SPF path.**
    - `HOSTED_ZONE_ID` is the only public `iwamototech.ca` zone.
    - Apex types: `A`, `AAAA`, `NS` and `SOA`, with no `TXT` and no `MX`.
    - The four Route 53 name servers match the public delegation.
    - An authoritative query (`nslookup -type=TXT`, sent directly to `ns-394.awsdns-49.com`)
      answers with the zone's SOA and no TXT: NOERROR, no data.
    - SES identity: `true`, `SUCCESS`, `SUCCESS`, `USE_DEFAULT_VALUE`.
    - Every record in the zone is accounted for: the site's A/AAAA records, the two ACM validation
      CNAMEs, SES's three DKIM CNAMEs (matching `infra/cdk.json`), the MAIL FROM MX and TXT, and
      `_dmarc`.
    - The domain is SES's only identity.
    - A delivered notification shows `mailed-by: mail.iwamototech.ca` and
      `signed-by: iwamototech.ca`.
    - The owner confirmed that nothing else sends as `@iwamototech.ca`.
    - No snapshot was needed.
- [x] **0.3 Certificate validation names (Task 1, B1).** Identify the live certificate from the
      stack, not by name:
  - `res() { aws cloudformation list-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --query "StackResourceSummaries[?ResourceType=='$1'].PhysicalResourceId" --output text; }`
    (`list-stack-resources` paginates; `describe-stack-resources` stops at 100 resources.)
  - `cert_arn=$(res AWS::CertificateManager::Certificate)` and
    `distribution_id=$(res AWS::CloudFront::Distribution)`. Expected: exactly one value each.
  - Cross-check:
    `aws cloudfront get-distribution-config --id "$distribution_id" --profile admin --query DistributionConfig.ViewerCertificate.ACMCertificateArn --output text`.
    Expected: equal to `cert_arn`.
  - `aws acm describe-certificate --certificate-arn "$cert_arn" --region us-east-1 --profile admin --query "Certificate.DomainValidationOptions[].[DomainName,ResourceRecord.Name,ResourceRecord.Type]" --output text`.
    Match each row by domain name. Expected: `iwamototech.ca` → `_<32 hex>.iwamototech.ca.` and
    `www.iwamototech.ca` → `_<32 hex>.www.iwamototech.ca.`, both `CNAME`.
  - Only the two tokens are recorded here. They are public DNS names, and the ARNs and IDs stay
    private.
  - **Result (2026-12-11):**
    - The stack has one certificate (`ISSUED`) and one distribution, and the distribution serves
      that certificate.
    - `CertValidationToken1` = `31cd495dbdb9dfe3219851973df7d8e3` (apex).
    - `CertValidationToken2` = `0bbc42b2cad07dd7d5738766b9aa6c5a` (`www`).
    - Both are `CNAME` with validation status `SUCCESS`, and both resolve on the zone's name
      servers.

## Part A — Code changes

Three PRs, in this order:

- **PR 0**, this worktree's branch: the plan and the roadmap. Docs only, so no pipeline runs. It
  merges only with D0 folded in (Task 0.1's production-access evidence recorded and the root
  README's "While SES is in the sandbox…" sentence updated), so ROADMAP and README never disagree.
- **PR 1**, `feat/toolkit-mail-dns`: Task 1. It touches `infra/bootstrap/` only, so `cd-infra`
  doesn't run. It merges only after Task 0.2's result is recorded. On the marker-only path, drop
  `ApexSpfRecord` and its test cases from PR 1 before it merges (rather than only before B1).
- **PR 2**, `feat/apex-spf`: Tasks 2 and 3. **Merging it is I4 case 2's "merge change A".** Hold
  it until B1 is done and B2 says merge.

### Execution and review model

- **Task 1:** a fresh implementer. A separate reviewer signs off before B1 by checking the
  **resolved** policies (toolkit rendered with the validation values) and every allowed and
  denied Route 53 name and type case in Task 1's tests.
- **Tasks 2 and 3:** one implementer, because their risk is how they combine in A, A′ and R.
  Before PR 2 merges, a reviewer checks the combined synthesized diff:
  `pnpm --filter @portfolio/infra exec tsx scripts/template-diff.ts <main>/infra/cdk.check.out/PortfolioStack.template.json <branch>/infra/cdk.check.out/PortfolioStack.template.json`.
  Expected: exactly the paths listed in B2's inspection for A (with no `Code` path), and nothing
  else.
- **Docs tasks (D0, D1):** the orchestrator, inline.
- **A′ and R:** the operator's read-only change-set inspection in B2 is the independent review
  before each write.

### Marker-only fallback (an apex TXT set exists)

The SPF record is never forced onto an existing set. Even if every check missed it,
CloudFormation's `Add` would fail because the record set already exists, and roll back; it can't
overwrite the set. How to fall back depends on when the set is found:

- **Before B1 (Task 0.2).**
  - Task 1 omits `ApexSpfRecord`, its test keeps `example.com TXT` denied, and the mail-domain
    Sid list stays unchanged.
  - Task 2 isn't done, and PR 2 is Task 3 only.
  - B1's gate expects no mail-domain policy row.
- **After B1, before PR 2 merges (B0's recheck).**
  - Rebuild PR 2 without Task 2's commit, and continue marker-only.
  - The unused grant is withdrawn in step W.
- **After A merged, before A′ executes (B2's recheck, publication frozen).** A corrective merge
  alone would stall. `cd-infra` doesn't cancel in-progress runs, so the replacement run queues
  behind A′. A′'s freshness check runs only after an approval, and the replacement's plan can't
  stage assets while publication is frozen. So, in this order:
  1. **Capture the TXT set now:** take the TXT snapshot (0.2). Task 0.2 found no set, so this is
     the first snapshot, and steps 5 and 6 compare against it.
  2. **Don't approve A′.** Cancel its run (`gh run cancel <A′ run ID>`), and wait until
     `gh run view <A′ run ID>` reports `cancelled` with `execute` not run.
  3. Delete A′'s unexecuted change set (admin, `aws cloudformation delete-change-set`), as the
     SES rollout's B0 did, so no stale change set stays `AVAILABLE`.
  4. **Reopen publication** (`FreezeAssets=false`, toolkit review flow), and wait for
     `UPDATE_COMPLETE`.
  5. **Merge the correction:** a commit that removes Task 2's record and its tests. Its
     `cd-infra` run becomes A′ under the same script. Inspect it with the marker-only gate,
     freeze, run the marker-only recheck (B2), then approve.
  6. After it executes, a snapshot match against step 1 reports `match`. Step W follows under its own timing rule.
- **On the marker-only path, B2's checks change:**
  - the effective changes are the headers-policy and function rows only;
  - the recheck before approving A′ is a snapshot match, not the absence gate;
  - after A′, a snapshot match reports `match` against the snapshot taken when the set was found
    (in 0.2, in B0, or in the late path's step 1), instead of the SPF check.
- **D1 records E5 as deferred,** with the fact that an apex TXT set exists and the snapshot
  match results. The set's values stay in the private snapshot and never go into the repo. It
  updates #22's inventory to "the existing apex TXT set; `v=spf1 -all` deferred to #22".

### Step W: withdraw the apex TXT grant (every path)

The grant is needed only while the release can create the record or roll it back. W closes
SES-02 on every path, including a rollout that stops after B1.

**Timing (one rule): W runs once the rollout has settled.** That means:

- no `cd-infra` run of this release is waiting or running;
- no unexecuted change set of this release is left;
- `PortfolioStack` is out of every `*_IN_PROGRESS` status;
- publication is reopened (`FreezeAssets=false`).

There are two ways to settle:

- **Case 2 completes:** its `complete` is green, on either path.
- **The rollout stops after B1:** a guard trip, an abandoned drill, or a rollback.
  1. Cancel each waiting run (`gh run cancel <run ID>`), and wait for `cancelled`.
  2. Delete this release's unexecuted change sets (admin, `aws cloudformation delete-change-set`).
  3. Wait for the stack to reach `UPDATE_COMPLETE` or `UPDATE_ROLLBACK_COMPLETE`. If it ends in
     `UPDATE_ROLLBACK_FAILED`, **keep the grant** until the operator's recovery
     (`continue-update-rollback`) has finished, because the rollback may still need to delete
     the record it created.
  4. Reopen publication through the toolkit review flow.

**Outcomes:**

- **The grant is present** (the SPF path, or marker-only found after B1):
  - A toolkit PR removes `ApexSpfRecord`, and its test denies `example.com TXT` again.
  - Deploy it through the reviewed toolkit flow.
  - Gate: exactly one `Modify` of the mail-domain managed policy.
- **The grant was never added** (marker-only found in Task 0.2, before B1): no toolkit write.
  The check below confirms it's absent.

**Check (operator, read-only, every outcome):**

```sh
arn=$(aws cloudformation describe-stack-resource --stack-name PortfolioToolkit --logical-resource-id MailDomainProvisioningPolicy --profile admin --region us-east-1 --query StackResourceDetail.PhysicalResourceId --output text)
version=$(aws iam get-policy --policy-arn "$arn" --profile admin --query Policy.DefaultVersionId --output text)
aws iam get-policy-version --policy-arn "$arn" --version-id "$version" --profile admin --query 'PolicyVersion.Document.Statement[].Sid' --output text
```

Expected: the statement IDs, with no `ApexSpfRecord`. Share only that list. D1 records W as
done with that result.

On the SPF path, the record stays in the stack:

- Later stack updates that leave it unchanged make no Route 53 call for it.
- A future change to the record fails with an access denial and rolls back. Restoring the grant
  for such a change is a reviewed toolkit PR.
- #22's move to Terraform removes the record from the template. `RetainExceptOnCreate` keeps the
  live record without a Route 53 call.

### Task 1: Toolkit grants for the apex SPF record and exact certificate names (E5 grant, E6)

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs` (two parameters, one rule)
- Modify: `infra/bootstrap/portfolio-execution-policy.json`. `DnsValidationAndAliases` becomes
  two statements: `SiteAliases` and `CertificateValidation`.
- Modify: `infra/bootstrap/portfolio-mail-domain-policy.json` (new `ApexSpfRecord` Sid)
- Modify: `infra/bootstrap/README.md`. Add the two parameters to the parameter table. In
  "Replacing a CloudFront or ACM resource", add: renewal and same-name replacement reuse the
  tokens. A new name needs its validation record read first and its token added while keeping the
  old ones, which are removed only after cutover.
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
      `www.example.com TXT`, `example.com MX`, `example.com CNAME`, `www.example.com CNAME`,
      `_<cert1>.example.com A` and `_<cert2>.www.example.com AAAA`.
    - Remove `example.com TXT` from the denied list and `_x.example.com CNAME` from the allowed
      list. `example.com A` and `www.example.com AAAA` stay allowed.
  - New test: the `CertValidationTokens` rule asserts that both parameters are not `unused`,
    under the same condition as `MailDomainDkimTokens`.
  - Update the existing assertions that this change breaks:
    - The exact Sid list in `the mail-domain policy is a separate managed policy…` (near line 651) gains `ApexSpfRecord`, before `FindHostedZonesForRecordImport`.
    - The `validationValues` size fixture (near line 1029) gains `CertValidationToken1` and
      `CertValidationToken2` (32 hex characters each), so the inline-size test resolves real
      names.
    - Any test that names `DnsValidationAndAliases` now names `SiteAliases` and
      `CertificateValidation`.
  - The size limits stay at 9,740 inline and 6,144 managed.
- [ ] **Step 2:** Run `node --test infra/bootstrap/policy.test.mjs`. Expected: the new assertions
      fail.
- [ ] **Step 3: Implement.**
  - `SiteAliases`: names `${DomainName}` and `www.${DomainName}`, types `A` and `AAAA`.
  - `CertificateValidation`: names `_${CertValidationToken1}.${DomainName}` and
    `_${CertValidationToken2}.www.${DomainName}`, type `CNAME`.
  - Both keep `DnsValidationAndAliases`'s action, its hosted-zone resource and its
    `ForAllValues` condition keys.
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
  - `mail-domain.test.ts`:
    - `record('example.com.', 'TXT', ['"v=spf1 -all"'])`.
    - The retention test: `MailApexSpf…` has `DeletionPolicy: 'RetainExceptOnCreate'` and
      `UpdateReplacePolicy: 'Retain'`. Every other record and the identity keep `Retain`/`Retain`.
    - The counts become 7 records and 8 literal resources: rename `creates exactly six records`,
      and update the `MailDomain for a new identity` block (near line 115), which also expects 6.
    - The DMARC test still expects `'"v=DMARC1; p=none;"'`.
  - `portfolio-stack.test.ts`: the record list gains `MailApexSpf…`, and the total becomes
    `4 + 7`.
- [ ] **Step 2:** Run `pnpm --filter @portfolio/infra test mail-domain portfolio-stack`. Expected:
      FAIL.
- [ ] **Step 3: Implement.** Add one `TxtRecord` (no `recordName`, `IMPORTED_IDENTITY.recordTtl`)
      outside the `records` array. Give it
      `applyRemovalPolicy(RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE)`, not `retain`.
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

- [x] **B0: Gate.**
  - Task 0 is recorded. `FreezeAssets=false`, `PortfolioStack` is `*_COMPLETE`, and no change set
    is `AVAILABLE`.
  - No H5 or operator release is in progress, and no `cd-infra` run is queued.
  - The last `complete` job was green.
  - Immediately before merging PR 2, repeat 0.2's zone, delegation and authoritative checks. On
    the SPF path, if an apex TXT set has appeared, take the TXT snapshot and follow the
    marker-only fallback. On the marker-only path, run a snapshot match instead.
  - **Result (2026-12-11):** clean on the SPF path. `FreezeAssets=false`, both stacks
    `UPDATE_COMPLETE` with no change set `AVAILABLE`, no run in flight, and the last `cd-infra`
    run green. The apex still had `A`, `AAAA`, `NS` and `SOA` only. The name servers matched, and
    an authoritative query returned no TXT.
- [x] **B1: Toolkit (PR 1 merged).**
  - Follow [Update the toolkit](../../../infra/bootstrap/README.md#update-the-toolkit), with
    `--parameter-overrides CertValidationToken1=<0.3 apex> CertValidationToken2=<0.3 www>`.
  - **Gate (agent, on `review_toolkit_change_set`):** the only rows are a `Modify` of
    `CloudFormationExecutionRole` (its inline policy: `SiteAliases` and `CertificateValidation`
    replace `DnsValidationAndAliases`) and, on the SPF path only, of the mail-domain managed
    policy (adds **apex TXT access**, `ApexSpfRecord`), plus the two new parameters. Stop on any
    replacement or any other resource.
  - Execute, then wait for `UPDATE_COMPLETE`.
  - **Result (2026-12-11):** the gate held.
    - The live and proposed templates differed only by the two new parameters, the
      `CertValidationTokens` rule, the role (adds `SiteAliases` and `CertificateValidation`, drops `DnsValidationAndAliases`) and the mail-domain policy (`+ApexSpfRecord`).
    - The change set changed only the two token parameters; the other 28 were unchanged and
      `FreezeAssets=false`.
    - It had two `Modify` rows, both `Replacement=False`, with every detail `Never`.
    - After execution: `UPDATE_COMPLETE`, the tokens deployed, and the deployed statement IDs
      match.
- [x] **B2: The release = I4 case 2.** Run [the case 2 script](2026-12-02-publication-and-cicd.md#task-i4-reusable-release-build-and-cd-inframyml)
      exactly as written ("Merge change A" means merge PR 2), with these additions:
  - **Change-set inspection (operator, read-only), for A, A′ and R.** The pipeline summary has
    only the guard result and the `re-evaluated only` labels, so the operator collects the rest
    into a private folder. Use the execute profile, or `admin` if it lacks `GetTemplate`; both
    are read-only here.

    ```sh
    read -r -p 'Run label (A, A2 or R): ' run
    # From the selected run's plan job log, line "Prepared change set: …:changeSet/<name>/<uuid>"
    # (Actions masks the account ID): paste only the <name>/<uuid> suffix.
    read -r -p 'Change-set reference (<name>/<uuid>): ' ref
    WORK="$HOME/portfolio-releases/ses-email" && mkdir -p "$WORK"
    export AWS_PROFILE=portfolio-execute AWS_REGION=us-east-1
    change_set_arn="arn:aws:cloudformation:us-east-1:$(aws sts get-caller-identity --query Account --output text):changeSet/$ref"
    aws cloudformation describe-change-set --change-set-name "$change_set_arn" --include-property-values --output json > "$WORK/$run-change-set.json"
    aws cloudformation get-template --stack-name PortfolioStack --template-stage Original --output json > "$WORK/$run-deployed-raw.json"
    aws cloudformation get-template --stack-name PortfolioStack --change-set-name "$change_set_arn" --template-stage Original --output json > "$WORK/$run-proposed-raw.json"
    unset AWS_PROFILE
    # Decode TemplateBody as verify-release-assets.mjs does: a JSON string or an object.
    for stage in deployed proposed; do
      node -e "const fs = require('fs'); const { TemplateBody: t } = JSON.parse(fs.readFileSync(process.argv[1], 'utf8')); fs.writeFileSync(process.argv[2], JSON.stringify(typeof t === 'string' ? JSON.parse(t) : t))" "$WORK/$run-$stage-raw.json" "$WORK/$run-$stage.json"
    done
    # The raw diff prints full values: it stays local.
    pnpm --filter @portfolio/infra exec tsx scripts/template-diff.ts "$WORK/$run-deployed.json" "$WORK/$run-proposed.json" > "$WORK/$run-diff.txt"
    cat > "$WORK/summary.cjs" <<'JS'
    const fs = require('fs');
    const [changeSet, deployed, proposed] = process.argv.slice(2, 5).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    // Task 0.2's zone, normalized as the stack does; missing on either side fails closed.
    const zoneId = (v) => (typeof v === 'string' ? v.trim().replace(/^\/hostedzone\//, '') : '');
    const zoneCheck = (v) => { const want = zoneId(process.argv[5]), got = zoneId(v); return !want || !got ? 'MISSING' : want === got ? 'match' : 'DIFFER'; };
    console.log('change set', changeSet.StackName, changeSet.Status, changeSet.ExecutionStatus);
    for (const { ResourceChange: r } of changeSet.Changes) console.log('row', r.Action, r.ResourceType, r.LogicalResourceId, r.Replacement ?? '', (r.Details ?? []).map((d) => [d.Target?.Path ?? d.Target?.Name, d.Evaluation, d.ChangeSource, d.CausingEntity].join(' ')).join(' | '));
    const d = deployed.Resources, p = proposed.Resources;
    const id = (re) => Object.keys(p).find((k) => re.test(k));
    const spf = id(/^MailApexSpf/), headers = id(/^SiteHeadersPolicy/), fn = id(/^ContactFunction[0-9A-F]{8}$/), dist = id(/^SiteDistribution[0-9A-F]{8}$/);
    if (spf) { const { Type, Name, ResourceRecords, TTL } = p[spf].Properties; console.log('spf', JSON.stringify({ Type, Name, ResourceRecords, TTL, DeletionPolicy: p[spf].DeletionPolicy, UpdateReplacePolicy: p[spf].UpdateReplacePolicy, deployedBefore: Boolean(d[spf]), zone: zoneCheck(p[spf].Properties.HostedZoneId) })); } else console.log('spf none');
    console.log('comment', JSON.stringify(p[headers].Properties.ResponseHeadersPolicyConfig.Comment));
    console.log('description', JSON.stringify(p[fn].Properties.Description));
    const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
    console.log('distribution properties', JSON.stringify(canon(d[dist].Properties)) === JSON.stringify(canon(p[dist].Properties)) ? 'identical' : 'DIFFER');
    JS
    # Share these two outputs only: diff paths, rows and the checked values (no ARNs, no account ID).
    grep -E '^[-+~] ' "$WORK/$run-diff.txt"
    # The fourth argument is the zone ID Task 0.2 inspected; the summary prints only match, DIFFER or MISSING.
    # MSYS_NO_PATHCONV stops Git Bash on Windows from rewriting a /hostedzone/… value as a path.
    MSYS_NO_PATHCONV=1 node "$WORK/summary.cjs" "$WORK/$run-change-set.json" "$WORK/$run-deployed.json" "$WORK/$run-proposed.json" "$HOSTED_ZONE_ID"
    ```

  - **Plan gate (agent), on those outputs, for A, A′ (the run that actually executes) and R.**
    Expected outputs: `has-changes=true`, `site-edge-changed=true`, `lambda-changed=true` and
    `guard=clean`. The summary's first line must be
    `change set PortfolioStack CREATE_COMPLETE AVAILABLE`, or stop before reviewing anything
    else. If the guard trips, stop and diagnose. Never use `allow-guarded-changes` for
    this release.
    - **Template diff:** every path is listed here or stop.
      - `+ /Resources/MailApexSpf…` (A and A′ on the SPF path). The `spf` summary line must show
        type `TXT`, name `iwamototech.ca.`, records `["\"v=spf1 -all\""]`, TTL `300`,
        `RetainExceptOnCreate`, `Retain`, `deployedBefore: false` and `zone: match`.
      - `~ /Resources/SiteHeadersPolicy3220F567/Properties/ResponseHeadersPolicyConfig/Comment`.
      - `~ /Resources/ContactFunction…/Properties/Description`.
      - `CDKMetadata` paths.
      - `~ /Resources/ContactFunction…/Properties/Code/…` **only if** `backend/` or
        `packages/shared/` changed between the deployed stack's commit and the run's commit. A′
        includes B's backend comment. Name the commit that explains it.
      - **No path under the distribution:** the summary line
        `distribution properties identical`, references included.
      - The `comment` and `description` summary lines show the marker text in A and A′, and the
        original text in R.
    - **Rows:**
      - `Add AWS::Route53::RecordSet MailApexSpf…` is checked by its action, its logical ID and
        the template properties above. `Add` rows carry no details.
      - The headers-policy and function `Modify` rows have `Static` details at the paths above.
        CloudFormation may add a `Dynamic` `DirectModification` detail with no causing entity
        beside a static one, as the probe fixture shows. That's accepted on these two rows only.
      - `Modify AWS::CDK::Metadata CDKMetadata`, with `Replacement` possibly `Conditional`, is
        accepted when every diff path under it is `/Resources/CDKMetadata/…`, meaning only CDK
        metadata changed. The SES rollout recorded such an independent row.
      - Every other row is a `Modify` with `Replacement` `False` or `Conditional`, and all its
        details are `Dynamic`.
      - Each dynamic detail's `CausingEntity` is either an effective-change resource
        (`SiteHeadersPolicy…`, `ContactFunction…`) or a row that is itself tied to one in the
        same way. For example: function `Arn` → both URLs and both permissions, the `live` URL →
        distribution, the distribution `DomainName` → the four alias records.
      - The guard's `re-evaluated only` list must be a subset of those rows. The distribution may
        be missing from it: the guard can't prove the headers-policy `Ref`, because
        `STABLE_VALUES` doesn't list that type. That's accepted because its config is identical.
      - Anything else means stop.
    - The guard itself stays unchanged. Adding the headers-policy type to `STABLE_VALUES` would
      change an infra control mid-drill (ICD-01), and the row doesn't trip the guard anyway.
  - **Before approving A′'s execute** (after freezing), recheck the zone, because A and A′ are
    separated by merge B and several approvals. The check depends on the path:
    - **SPF path:** repeat 0.2's zone, delegation and authoritative checks. If an apex TXT set has
      appeared, take the TXT snapshot and follow the late fallback.
    - **Marker-only path:** repeat the delegation check, then run a snapshot match. On `differ`,
      stop: the existing set changed outside this release, and the owner decides before anything
      executes.
  - **After A′ executes:**
    - SPF path: the authoritative query from 0.2 answers `"v=spf1 -all"`. Marker-only path: a
      snapshot match reports `match`.
    - The form submission yields one email. Its `Authentication-Results` header shows
      `dkim=pass header.d=iwamototech.ca`, `spf=pass smtp.mailfrom=mail.iwamototech.ca` and
      `dmarc=pass`. Paste only those three tokens. The apex record doesn't affect SES mail,
      which uses the `mail.` MAIL FROM domain.
  - **Revert R** is a content patch that restores exactly the two strings and their two test
    expectations. Use `git revert <Task 3 commit>` if the merge kept that commit. Otherwise write
    the patch by hand. Its diff touches only `security-headers.ts`, `contact-service.ts` and
    their tests. The SPF record stays.
  - **When to merge C.** The inherited script merges C "while CloudFormation is still updating
    (the distribution update takes minutes)". Here the distribution has no effective update, so
    that window may be seconds. Instead, merge C **after** R's `execute` job has logged its
    freshness check as passed, and **before** approving R's chained `frontend` job. That job runs
    its own `--refuse` freshness check after its `prod` approval, so it still fails with
    "Superseded by `<C>`". The rest of the revert sub-case's expectations are unchanged.
  - **Record** every run ID the script asks for, plus F-01's chained claims
    (`workflow_ref` = `cd-infra.yml@refs/heads/main`).

#### B2 evidence (2026-12-11 to 2026-12-12)

| Step                      | Run                                                        | Result                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A: merge #64 (`163c86b`)  | Infra CD #2 `48873120257`                                  | Plan as expected (see below). Execute approved without a freeze after B: "Superseded by `7eb6343…`", and the stack is unchanged (`LastUpdatedTime` still 2026-12-10).                                                                                                                                                                                      |
| B: merge #65 (`7eb6343`)  | Backend CD #7 `48875434219`, Frontend CD #10 `48875434360` | Both **queued behind A's waiting `execute`** in `prod-write`. After A refused, backend promoted version 4 (previous 3), and frontend deployed.                                                                                                                                                                                                             |
| A′: dispatch at `7eb6343` | Infra CD #3 `48877156731`                                  | Without the freeze: "The asset freeze is not in effect". Frozen and re-run: `UPDATE_COMPLETE` and the SPF record created. The backend promoted version 5, whose `live` description ended in `; I4 case 2`. The frontend deployed and `complete` was green. Reopened.                                                                                       |
| R: merge #66 (`824534f`)  | Infra CD #4 `48882215864`                                  | Frozen, then executed: `UPDATE_COMPLETE`. C merged about 40 s after `execute` finished. **Deviations** (below).                                                                                                                                                                                                                                            |
| C: merge #67 (`270b8b5`)  | Frontend CD #11 `48883393987`                              | Deployed C.                                                                                                                                                                                                                                                                                                                                                |
| R′: dispatch at `270b8b5` | Infra CD #5 `48884388943`                                  | `has-changes=false`. Execute, backend and frontend skipped, and `complete` green.                                                                                                                                                                                                                                                                          |
| D1: dispatch at `fcdf367` | Infra CD #6 `48893694864`                                  | Sub-case D, with `VITE_SITE_URL` set to `https://www.iwamototech.ca`. The plan reported "frontend: pending: the live frontend build differs from this run's build" and nothing to execute. After E merged, the chained frontend refused with "Superseded by `ad0cd98…`", so the wrong-URL build never shipped. `complete` failed with "Pending: frontend". |
| E: merge #69 (`ad0cd98`)  | Frontend CD #12 `48894233551`                              | Built with `VITE_SITE_URL` restored to `https://iwamototech.ca` and deployed. The live `/about` canonical link and `og:url` are `https://iwamototech.ca/about`.                                                                                                                                                                                            |
| D2: dispatch at `ad0cd98` | Infra CD #7 `48894882813`                                  | Nothing pending. Execute, backend and frontend skipped, and `complete` green.                                                                                                                                                                                                                                                                              |

- **Change sets** were inspected for A, A′ and R with the property-values diff and summary, and
  with the change set as the guard reads it. Run each check from the repo root.
  - **A:** the SPF `Add` (`TXT`, `"v=spf1 -all"`, TTL `300`, `RetainExceptOnCreate`/`Retain`,
    zone `match`), the two marker paths, and 9 dynamic re-evaluations:
    - 4 alias records, from the distribution's `DomainName`;
    - 2 permissions and 2 URLs, from the function's `Arn`;
    - the distribution, from the live URL's `FunctionUrl`.
      The guard was `clean`, both chain flags `true`, and the distribution properties identical.
  - **A′:** the same, plus the function's `Code/S3Key` and `Metadata/aws:asset:path`. B's backend
    comment explains both, which the gate allows.
  - **R:** the two marker paths and the same 9 re-evaluations. No SPF row (`deployedBefore` is `true`).
- **The property-values view omits no-op re-evaluations.** `describe-change-set` with `--include-property-values` returned 3 rows for A, while the plain call that the guard reads
  returned 12. The 9 missing rows are exactly the dynamic re-evaluations whose values resolve
  unchanged. The B2 inspection therefore also needs the plain call, every row with its details,
  and a local replay of the guard and chain flags.
- **Git Bash and `MSYS_NO_PATHCONV`.** With path conversion off, `$HOME` paths reach Node as
  `/c/...` and resolve to `C:\c\...`. The inspection now converts the work folder with
  `cygpath -m` first.
- **A′ DNS check:** two authoritative name servers answered `"v=spf1 -all"`. The A′ contact email
  had `SPF: PASS` (SES IP), `DKIM: 'PASS'` with domain `iwamototech.ca`, and `DMARC: 'PASS'`.
- **Chained deploy claims (F-01):** A′'s chained backend and frontend both printed
  `workflow_ref: 19CWI/my-portfolio/.github/workflows/cd-infra.yml@refs/heads/main`, with
  `job_workflow_ref` naming the called `cd-backend.yml` or `cd-frontend.yml` `@refs/heads/main`.
- **Deviations in R:**
  - **R's chained frontend was rejected at its approval gate,** and **R's chained backend was
    approved**. It's the opposite of the script: the review dialog lists both waiting
    deployments. The backend's freshness check passed correctly (C is frontend-only). It
    promoted the reused version 4 (previous 5), which is the pre-marker configuration.
  - So two checks weren't exercised here:
    - **the chained frontend refusing with "Superseded by `<C>`"**, which moves to sub-case D;
    - **"Pending: backend" and its recovery by a re-plan**, which is recorded as not exercised.
      The owner accepted this on 2026-12-11, and the re-plan path did recover a pending
      frontend in R′.
  - **R's `complete` reported "Pending: frontend: the recorded frontend commit is not on main",
    not "Pending: backend".**
    - Cause: in every run, pushed or dispatched (D1 showed the same), `actions/checkout` fetches every branch, then force-moves
      `refs/remotes/origin/main` to the run's own commit (`270b8b5...824534f (forced update)`).
    - `deploy-state.mjs` compares records against `origin/main`. A run that a later commit has
      overtaken therefore sees that commit as off `main`.
    - It fails closed (a red run and a re-plan, which R′ did), but the reason is wrong. The
      plan's expectation that "the frontend isn't pending" couldn't hold in an overtaken run.
    - **Fixed in #70 (`284f9a1`):** `deploy-state.mjs` fetches `main` explicitly before
      comparing, and fails closed if the fetch fails. A real-git test covers an overtaken run.
      Infra CD #8 `49047674679`, dispatched after the merge, was green with both components current.
- [x] **W: withdraw the apex TXT grant** ([step W](#step-w-withdraw-the-apex-txt-grant-every-path))
      once the rollout settles, on every path, including a rollout stopped after B1.
  - **Done 2026-12-12** after #70 (`284f9a1`). Its own deploys succeeded without changing anything that
    serves: Backend CD #8 `49047370114` reused version 4, and Frontend CD #13 `49047370124`
    republished the same build.
  - The toolkit change set had exactly one row, a `Modify` of `MailDomainProvisioningPolicy`
    (`Replacement=False`, one `PolicyDocument` detail), and no parameter, rule, condition or
    output changes. The template diff removed only `ApexSpfRecord`.
  - After `UPDATE_COMPLETE`, the mail-domain policy holds `ContactDomainIdentity`,
    `MailDkimRecords`, `MailFromRecords`, `DmarcRecord` and `FindHostedZonesForRecordImport`.
    The execution role is unchanged since B1, and `FreezeAssets` is `false`.
  - Two authoritative name servers still answer `"v=spf1 -all"` for `iwamototech.ca`.

## Part C — Deferred to #24, after #22

#24's own plan, written once #22 has moved DNS, does these:

- #22's DNS inventory includes the apex `v=spf1 -all` record and `_dmarc` (`v=DMARC1; p=none;`).
  Check that both moved unchanged.
- **Turning on Cloudflare's DMARC reporting writes the record from the dashboard:** it adds its
  `rua` to the existing `_dmarc` record. Right after enabling it, read the live record back and
  update the Terraform value to match, then run a plan that shows **no change** before any other
  apply. Otherwise the next apply would strip reporting.
- **Enforce with Decision 7's gates.** Each 14-day window starts when the **first reports
  arrive**, not when the record changes. It must include representative legitimate traffic: at
  least a few real or test contact messages, because a window with no reports is no evidence.
  - Failures from spoofing sources are expected and don't block the next stage. Any failure from
    SES does block it.
  - Each stage needs one test message with `dmarc=pass` that lands in the inbox.
- Ship each change through `terraform.yml`'s reviewed plan and apply, not `cd-infra`.

## Part D — Records (E1)

- [x] **D0 (agent, as soon as 0.1 is recorded; in PR 0 if it hasn't merged yet).** This is
      independent of the I4 drill:
  - SES plan: tick D1, E1 (the owner identity is kept by decision) and E2, with pointers here.
  - README: the Alarms paragraph's "While SES is in the sandbox…" sentence changes to say
    production access is enabled and the IAM recipient condition is what keeps mail owner-only.
  - This plan: the 0.1 result.
  - Commit `docs: record SES production access`.
- [x] **D1 (agent, one docs PR after B2):**
  - ROADMAP: #24 left blocked on #22. On the marker-only path, E5 is deferred, and #22's
    inventory names the existing apex TXT set instead of `v=spf1 -all`.
  - Publication plan: the J2 table gains the case 2 run IDs, and "I4 case 2" moves to done.
  - This plan: the remaining Task 0 results and the B evidence.
  - Commit `docs: record the apex SPF record and I4 case 2`.

## Review response (2026-12-11)

The review was read-only. All seven findings were checked against the code and accepted, and
none needed defending:

- **B2 rejects valid change sets:** accepted. The gate now separates effective changes from
  dependent re-evaluations, for A, A′ and R. The distribution's headers-policy `Ref` is called
  out.
- **Orphaned SPF record after a rollback:** accepted. The record uses
  `RetainExceptOnCreate`/`Retain`. An existing apex TXT set drops E5 rather than triggering an
  import.
- **Inherited I4 conflicts:**
  - The toolkit constraint now applies only to B1.
  - PRs use merge commits, and R is a defined content patch.
  - C merges between R's execute freshness check and its chained frontend approval.
- **Missing test updates:** accepted. Tasks 1 and 2 name the Sid list, the size fixture and the
  new-identity count.
- **Certificate identity and type pairing:** accepted.
  - 0.3 reads the certificate from the stack and cross-checks the distribution.
  - The README documents token reuse and the new-name procedure.
  - Alias and validation grants are separate statements.
- **SPF preflight:** accepted.
  - 0.2 is authoritative and repeated in B0.
  - The owner checks envelope senders and HELO names.
  - SES sending, DKIM and MAIL FROM status are checked.
  - The grant is labelled apex TXT access.
- **#24 details:** accepted.
  - Part C handles Cloudflare's dashboard write.
  - Each 14-day window starts at the first report.
  - #22's inventory lists the apex SPF record.
  - Production access is recorded at D0.

## Second review response (2026-12-11)

All points were accepted after checking them against the code. `pipelineOutputs` prints only the
guard result and the labels, and `RequestCertificate` is fixed to apex and www.

- **B2 asked for evidence its runbook didn't collect:** B2 now has an operator inspection step.
  - It saves `describe-change-set --include-property-values` and the deployed and proposed
    templates, and shares only the sanitized rows and the template diff.
  - The gate checks the SPF `Add` by action, logical ID and template properties, and the headers
    comment at its nested `ResponseHeadersPolicyConfig/Comment` path.
  - It requires an identical `DistributionConfig`, and ties every dynamic detail to an approved
    change. That includes a `Code` change, which must be explained by a backend commit.
- **The marker-only fallback is defined end to end:** before B1 (no grant), after B1 (withdraw
  it through the reviewed toolkit flow, step W), and after A (a removal commit supersedes A′).
  It verifies the existing set is preserved, and D1 records E5 as deferred in #22's inventory.
- **Recheck before A′:** the zone, delegation (Route 53 name servers equal the public NS) and
  `aa` authoritative checks repeat before approving A′. The gate is the absence of `TXT`, and
  `MX` or `CAA` may coexist.
- **Preflight gaps:**
  - 0.1 adds account-level `SendingEnabled`.
  - 0.3 derives `distribution_id` from the stack.
  - Review Focus 3 says a new certificate name is a toolkit template change that widens
    `RequestCertificate` and adds an exact name while keeping the old ones.
- **Execution:** staged review, per "Execution and review model".

## Third review response (2026-12-11)

The reviewer confirmed `describe-change-set --include-property-values` and
`get-template --change-set-name`. The release verifier already uses the latter. All three points
were accepted after checking them against the code:

- **The late fallback could stall behind a frozen A′.** It's now ordered: capture the TXT set,
  cancel the unapproved A′ and wait for `cancelled`, delete its change set, reopen publication,
  then merge the correction and inspect the replacement run. The preservation check compares
  against the capture made when the set was found.
- **The inspection decodes and shares safely.**
  - It pins `--output json` and decodes `TemplateBody` as a string or an object, as
    `verify-release-assets.mjs` does.
  - The raw `template-diff.ts` output, which prints full values, stays in the private folder.
  - Only the diff paths and a summary of rows and checked values are shared.
  - `run` and `ref` are prompted.
- **The `CDKMetadata` row exception is restored,** limited to diffs under
  `/Resources/CDKMetadata/`.

## Fourth review response (2026-12-11)

The reviewer cleared Tasks 1–3 under the staged review model. All three runbook corrections were
accepted:

- **Marker-only recheck:** a TXT snapshot saves the full apex TXT set when it's first found (0.2,
  B0 or the late path). On the marker-only path, the recheck before A′ and the post-A′ check are
  snapshot matches (`cmp`, sharing only `match`/`differ`), not the SPF absence gate.
- **Structural distribution comparison:** `summary.cjs` compares canonicalized JSON, with
  object keys sorted and array order kept, so equivalent key order doesn't report `DIFFER`.
- **Change-set reference:** take the `<name>/<uuid>` suffix from the plan job's
  `Prepared change set:` log line (`prepare-release.mjs`). The summary's first line must show
  `PortfolioStack`, `CREATE_COMPLETE` and `AVAILABLE` before review continues.

## Fifth review response (2026-12-11): differential security review

The [differential review](../../security-audits/PORTFOLIO_SES_EMAIL_FOLLOWUPS_DIFFERENTIAL_REVIEW_2026-12-11_AFA053A.md)
of the implemented branch (`afa053a`) found two medium and two low findings. All four were
fixed:

- **SES-01 (merging the branch whole skips the staged rollout):** the worktree branch is never
  merged as is. It is split into the three PR branches from `origin/main`: PR 0 docs only, PR 1
  `infra/bootstrap/**` only, PR 2 the stack changes. Each PR's diff against `main` is checked
  before it opens. The merge gates in Part A are unchanged.
- **SES-02 (the apex TXT grant outlives the release):** step W now runs on both paths, so the
  execution role holds apex TXT access only between B1 and case 2's completion. B2's `spf` summary
  also compares the record's `HostedZoneId` with the zone Task 0.2 inspected, printing only
  `match` or `DIFFER`. No release-guard change: once W has run, the role can't write the record
  at all.
- **SES-03 (token discovery before the certificate exists):** the toolkit README gives the
  bootstrap administrator a discovery request (`request-certificate`, then `describe-certificate`,
  then delete). ACM's validation records are specific to the domain and the account, so the
  stack's own request later uses the same names. A new name uses the same steps, run by the
  administrator because the execution role's `RequestCertificate` covers only the current names.
- **SES-04 (TXT values in the repo):** D1 records only that a set exists and the snapshot match
  results. The values stay in the private snapshot.

## Sixth review response (2026-12-11): security follow-up

The [follow-up review](../../security-audits/PORTFOLIO_SES_EMAIL_FOLLOWUPS_FOLLOW_UP_2026-12-11_DF0966C.md)
of `df0966c` closed SES-01, SES-03 and SES-04 and left two SES-02 details. Both were fixed:

- **Step W covers every outcome under one timing rule.** W runs once the rollout has settled.
  The two ways to settle are case 2 completing, or a rollout stopped after B1 (cancel, delete
  the unexecuted change sets, wait for the stack, then reopen publication). It keeps the grant
  through an `UPDATE_ROLLBACK_FAILED` recovery. When the grant was never added, W makes no
  toolkit write. Every outcome ends with a read-only check of the deployed policy's statement
  IDs, so SES-02 closes on evidence that the grant is absent.
- **B2's zone check fails closed.** The summary takes Task 0.2's zone ID as an explicit argument
  and strips a leading `/hostedzone/` as the stack does. It prints `match` only when both IDs
  are present and equal, otherwise `DIFFER` or `MISSING`. The ID itself is never printed. The call
  sets `MSYS_NO_PATHCONV=1`: a dry run showed Git Bash rewriting a `/hostedzone/…` argument as a
  Windows path, which fails closed (`DIFFER`) but would stop a valid release.

Also from the follow-up:

- The toolkit README's discovery example is now copyable: the names are quoted shell variables,
  and a new certificate lists exactly its own names.
- **Not changed:** the original audit's three trailing-space hard breaks. `.editorconfig` sets
  `trim_trailing_whitespace = false` for Markdown, three earlier audits use the same breaks, and
  no CI step runs `git diff --check`. Audits are kept as written.
