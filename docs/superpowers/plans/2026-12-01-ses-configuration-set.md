# Stack-Owned SES Configuration Set Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The contact Lambda sends owner notifications through an SES configuration set that `PortfolioStack` creates and its role is scoped to, so an out-of-stack default (`my-first-configuration-set`) can no longer cause `AccessDenied` on `ses:SendEmail`.

**Architecture:** `ContactService` creates an `AWS::SES::ConfigurationSet` named `<stack>-contact-mail` and passes its name to the Lambda as `SES_CONFIGURATION_SET`. `SesMailer` sets `ConfigurationSetName` on every `SendEmail`, which overrides any default the identity has. The Lambda role, the `WorkloadBoundary` and the CloudFormation execution policy in `PortfolioToolkit` each allow exactly that set (`configuration-set/${AppStackName}-contact-mail`). Ops order: merge → redeploy `PortfolioToolkit` → build → prepare → freeze and verify assets → execute → verify → reopen publication.

**Tech Stack:** AWS CDK v2 (`aws-cdk-lib/aws-ses`), `@aws-sdk/client-sesv2`, NestJS, Vitest, `node:test`, hand-written CloudFormation for the toolkit.

**Spec:** No separate spec. The incident and decisions come from the session that produced this plan:
the CloudWatch log for request `940cfc18-de11-4a0a-b508-1acabcaa9aca` (2026-12-01) shows `ses:SendEmail` denied on
`arn:aws:ses:us-east-1:<account>:configuration-set/my-first-configuration-set`. The role only allows `identity/*`.

## Global Constraints

- Configuration set name: `` `${Stack.of(this).stackName}-contact-mail` `` (e.g. `PortfolioStack-contact-mail`, at most 64 chars). The toolkit names it exactly: `configuration-set/${AppStackName}-contact-mail`.
- Lambda env var: `SES_CONFIGURATION_SET`. Required when running in Lambda (`isLambda()`), optional for local `aws` mode (`pnpm dev` with `MESSAGES_BUCKET`).
- Keep the existing `ses:SendEmail` conditions as they are everywhere: `StringEquals ses:FromAddress = SenderEmail`, `ForAllValues:StringEquals ses:Recipients = OwnerEmail`, `Null ses:Recipients = false`.
- Grant a single configuration-set ARN in the Lambda role, never `configuration-set/*`. The toolkit grants the exact `${AppStackName}-contact-mail` name, not a prefix: configuration sets share an account-wide namespace with other workloads (security review L-01).
- Delivery option `TlsPolicy: REQUIRE`. No event destinations (YAGNI).
- Don't change the SES identity resources: the prepare script's exit code 2 (SES identity removal/replacement) must not trigger.
- Full gate before each commit: `pnpm check` from the repo root.

## Review Focus

1. **Lambda started without `SES_CONFIGURATION_SET`** (e.g. an old env or a manual console edit): config load must throw at startup, naming the variable. It must not send without a set and quietly fall back to the identity default. Covered: Task 1, `contact.config.spec.ts`.
2. **Local `pnpm dev` with `MESSAGES_BUCKET` and no set:** it must keep working and send without `ConfigurationSetName`. Covered: Task 1, `ses-mailer.spec.ts` "omits the set when not configured".
3. **Validation stack (`PortfolioSecurityValidationStack`):** the set name must equal the validation toolkit's `${AppStackName}-contact-mail` grant. Covered: Task 2, named-resources test extended.
4. **CloudFormation needs an action the execution policy omits** (create succeeds, update or delete later fails into `UPDATE_ROLLBACK_FAILED`): the action list must come from the resource schema's create, read, update and delete handlers, not from memory. Covered: Task 3 Step 1 (operator command) and test.
5. **Toolkit deployed after the app, or not at all:** the boundary would deny `SendEmail` on the new set, and the same `AccessDenied` would return under a new name. Covered: ordering in Part B (B1 before B3) and smoke check B5.

---

## Part A — Code changes (this worktree, branch `worktree-ses-configuration-set`)

### Task 1: Backend sends through the configured set

**Files:**

- Modify: `backend/apps/contact/src/contact.config.ts`
- Modify: `backend/apps/contact/src/adapters/ses-mailer.ts`
- Modify: `backend/apps/contact/src/contact.module.ts:65`
- Create: `backend/apps/contact/src/contact.config.spec.ts`
- Create: `backend/apps/contact/src/adapters/ses-mailer.spec.ts`
- Modify: `backend/apps/contact/src/contact.lambda.spec.ts` (env stubs ~line 88, assertion ~line 135)

**Interfaces:**

- Produces: `ContactConfig.sesConfigurationSet?: string`. `new SesMailer(ses: SESv2Client, from: string, configurationSet?: string)`. Env var `SES_CONFIGURATION_SET`, consumed by Task 2.

- [ ] **Step 1: Write failing tests**

`ses-mailer.spec.ts` (spy on `SESv2Client.prototype.send`, resolving `{ $metadata: {} }`):

- `it('sends through the configured configuration set')`: `new SesMailer(client, 'sender@example.com', 'Stack-contact-mail').send({...})`. Expect `input.ConfigurationSetName === 'Stack-contact-mail'` and `input.FromEmailAddress === 'sender@example.com'`.
- `it('omits the set when not configured')`: no third argument. Expect `input` not to have the property `ConfigurationSetName`.

`contact.config.spec.ts` (use `vi.stubEnv`, and `vi.unstubAllEnvs()` in `afterEach`):

- `it('requires SES_CONFIGURATION_SET inside Lambda')`: set `AWS_LAMBDA_FUNCTION_NAME=contact`, `MESSAGES_BUCKET`, `OWNER_EMAIL`, and stub `SES_CONFIGURATION_SET` to `''`. Expect `loadContactConfig` to throw `/SES_CONFIGURATION_SET/`.
- `it('reads the set inside Lambda')`: same, with `SES_CONFIGURATION_SET=Stack-contact-mail`. Expect `sesConfigurationSet` to be `'Stack-contact-mail'`.
- `it('leaves the set optional for local aws mode')`: stub `AWS_LAMBDA_FUNCTION_NAME` to `''`, set `MESSAGES_BUCKET` and `OWNER_EMAIL`. Expect `mode` to be `'aws'` and `sesConfigurationSet` to be undefined.

`contact.lambda.spec.ts`: add `vi.stubEnv('SES_CONFIGURATION_SET', 'fixture-config-set')` in `beforeAll`. Add `ConfigurationSetName: 'fixture-config-set'` to the existing `toMatchObject`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/backend exec vitest run apps/contact`
Expected: the new mailer and config tests fail, and the Lambda spec fails because `ConfigurationSetName` is missing.

- [ ] **Step 3: Implement**

- `contact.config.ts`: in the `aws` branch, set `sesConfigurationSet: isLambda() ? requireEnv('SES_CONFIGURATION_SET') : process.env.SES_CONFIGURATION_SET || undefined`. Document the field in `ContactConfig`, and say why it is mandatory in Lambda (an identity default set would otherwise apply and be denied).
- `ses-mailer.ts`: add an optional third constructor parameter `configurationSet?: string`. Set `ConfigurationSetName: this.configurationSet` in `SendEmailCommand` (the SDK drops `undefined`; the "omits" test checks this).
- `contact.module.ts`: `new SesMailer(new SESv2Client({}), config.senderEmail, config.sesConfigurationSet)`.

- [ ] **Step 4: Run them and see them pass**

Run: `pnpm --filter @portfolio/backend exec vitest run apps/contact`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add backend/apps/contact
git commit -m "fix(contact): send owner notifications through an explicit SES configuration set"
```

### Task 2: `ContactService` creates the set and scopes the role to it

**Files:**

- Modify: `infra/lib/constructs/contact-service.ts`
- Test: `infra/test/portfolio-stack.test.ts` (tests at ~lines 140, 167, 319)

**Interfaces:**

- Consumes: env var `SES_CONFIGURATION_SET` (Task 1).
- Produces: `AWS::SES::ConfigurationSet` named `<stack>-contact-mail`, which Task 3's toolkit pattern must match.

- [ ] **Step 1: Write failing tests**

- In `'runs the contact Lambda on Node 24 / arm64 …'`: add `SES_CONFIGURATION_SET: { Ref: Match.stringLikeRegexp('^ContactMailConfigurationSet') }` to the env `objectLike`.
- New `it('creates a TLS-required configuration set for contact mail')`: `template.hasResourceProperties('AWS::SES::ConfigurationSet', { Name: 'TestStack-contact-mail', DeliveryOptions: { TlsPolicy: 'REQUIRE' } })` and `resourceCountIs('AWS::SES::ConfigurationSet', 1)`.
- In `'requires every recipient to match the owner …'`: add `Resource` to the matched statement. It must include the existing identity ARN (`arn:aws:ses:<region>:<account>:identity/*`) and `arn:aws:ses:<region>:<account>:configuration-set/TestStack-contact-mail`, and no `configuration-set/*`. Use `config.region`/`config.account`. If CDK renders the name as a token, assert with `Fn::Join` containing the `Ref`.
- In `'names CloudFront functions and the web ACL within the execution policy pattern'`: add `named.hasResourceProperties('AWS::SES::ConfigurationSet', { Name: stackName + '-contact-mail' })` and assert the name is at most 64 chars.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @portfolio/infra exec vitest run`
Expected: the four changed or new assertions fail.

- [ ] **Step 3: Implement in `contact-service.ts`**

- Import `ConfigurationSet, ConfigurationSetTlsPolicy` from `aws-cdk-lib/aws-ses`.
- Before the Function: `const mailConfig = new ConfigurationSet(this, 'MailConfigurationSet', { configurationSetName: `${Stack.of(this).stackName}-contact-mail`, tlsPolicy: ConfigurationSetTlsPolicy.REQUIRE })`. The logical ID becomes `ContactMailConfigurationSet…`.
- Env: `SES_CONFIGURATION_SET: mailConfig.configurationSetName`.
- Policy `resources`: add `` `arn:aws:ses:${region}:${account}:configuration-set/${mailConfig.configurationSetName}` ``. Update the least-privilege comment: SES authorizes `SendEmail` against both the identity and the configuration set.
- Update the class doc comment to mention the configuration set.

- [ ] **Step 4: Run them and see them pass**

Run: `pnpm --filter @portfolio/infra exec vitest run && pnpm synth`
Expected: tests pass and synth succeeds.

- [ ] **Step 5: Commit**

```bash
git add infra/lib/constructs/contact-service.ts infra/test/portfolio-stack.test.ts
git commit -m "feat(infra): provision the contact SES configuration set and scope SendEmail to it"
```

### Task 3: `PortfolioToolkit` allows the set (boundary and execution policy)

**Files:**

- Modify: `infra/bootstrap/toolkit.mjs:84-89` (boundary)
- Modify: `infra/bootstrap/portfolio-execution-policy.json` (new statement after `ManagedEmailIdentities`)
- Modify: `infra/bootstrap/README.md:40-42` (one clause)
- Test: `infra/bootstrap/policy.test.mjs`

**Interfaces:**

- Consumes: the name pattern `<AppStackName>-contact-mail` (Task 2).

- [ ] **Step 1 (operator, YOU run): get CloudFormation's required permissions**

```sh
aws cloudformation describe-type --type RESOURCE --type-name AWS::SES::ConfigurationSet \
  --region us-east-1 --profile admin --query Schema --output text \
  | node -e "const s=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify(s.handlers,null,2))"
```

Paste the output back. The action list in Step 4 is the union of the `create`, `read`, `update` and `delete` permissions, all of which act on a configuration-set ARN. Leave out `list`: it needs `Resource: "*"` and CloudFormation doesn't call it for stack operations. Expected roughly: `ses:CreateConfigurationSet`, `ses:GetConfigurationSet`, `ses:DescribeConfigurationSet`, `ses:PutConfigurationSet*Options`, `ses:DeleteConfigurationSet`, and tag actions. The command output is authoritative.

- [ ] **Step 2: Write failing tests in `policy.test.mjs`**

- `test('the workload boundary allows SendEmail through the stack configuration set only')`: find the `WorkloadBoundary` statement whose `Action` is `ses:SendEmail`. Its `Resource` `Fn::Sub` values are exactly `…:identity/*` and `…:configuration-set/${AppStackName}-contact-mail`. Its `Condition` deep-equals the three existing conditions (refs `SenderEmail`/`OwnerEmail`).
- `test('the stack execution role manages only the stack contact configuration set')`: the statement with `Sid === 'ContactConfigurationSet'` has exactly the 13-action schema union. Its only `Resource` is `…:configuration-set/${AppStackName}-contact-mail`. `Action` has no `*` wildcard, and no other execution statement grants a `ses:*ConfigurationSet*` action.

- [ ] **Step 3: Run them and see them fail**

Run: `pnpm test:tools`
Expected: both new tests fail.

- [ ] **Step 4: Implement**

- `toolkit.mjs` boundary: change the `ses:SendEmail` resource to `[arn('ses', 'identity/*'), arn('ses', 'configuration-set/${AppStackName}-contact-mail')]`. Update the comment: SES also authorizes the configuration set named in the request.
- `portfolio-execution-policy.json`: add `{"Sid": "ContactConfigurationSet", "Effect": "Allow", "Action": [<Step 1 union, sorted>], "Resource": [{"Fn::Sub": "arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:configuration-set/${AppStackName}-contact-mail"}]}`.
- `README.md`: extend "The first deployment surfaced … now in the policy." to also name the contact configuration set.

- [ ] **Step 5: Run the gate**

Run: `pnpm test:tools && pnpm check`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add infra/bootstrap
git commit -m "feat(toolkit): allow the stack's SES configuration set in the boundary and execution policy"
```

### Task 4: Review, push and merge

- [ ] Request a whole-branch review (superpowers:requesting-code-review) and fix any findings.
- [ ] Push the branch and open a PR to `main`. CI must pass.
- [ ] Merge. The release workflow builds only from `main` (`--ref main`).

---

## Part B — Stack changes, in the required order (operator runs, results pasted back)

The order matters. The toolkit changes only add permissions, so they're safe with the current app, but the new app needs them. Deploying the app first fails: the change set can't create the set, and the stack rolls back. The boundary and the execution policy ship in the same toolkit deploy, so one can't be live without the other.

The asset freeze in B3b is **required**, not optional (security review M-01). The contact Lambda references its code zip by bucket and key, with no version ID. Until the freeze, the prepare and file-publishing roles can still overwrite that key, so the reviewed change-set ARN alone doesn't prove which bytes the Lambda gets. Keep the freeze in place from verification through execution and the B5 checks.

The [release close-out](2026-12-01-security-audit-remediation.md#close-out-evidence-2026-12-02)
tied the live deployment to the successful main release and matched the live Lambda digest to
the reviewed ZIP. The current toolkit template and workload boundary match, and publication
is open. CloudTrail and the live stack establish execution and completion. The original
prepare output, change-set inspection and freeze verification were unavailable for this release.
The remaining timing and startup-log steps reflect those evidence gaps.

### B0: Pre-flight

- [ ] Confirm the toolkit's current parameters, especially `FreezeAssets` (it must be `false` to prepare):

```sh
aws cloudformation describe-stacks --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query "Stacks[0].Parameters[?ParameterKey!='OwnerEmail' && ParameterKey!='SenderEmail']" --output table
```

- [x] Record where the stray default comes from. This is informational only: this rollout doesn't change identity defaults (see B6):

```sh
aws sesv2 get-email-identity --email-identity "$SENDER_EMAIL" --profile admin --region us-east-1 \
  --query '{ConfigurationSet:ConfigurationSetName,Type:IdentityType}'
```

If the sender is verified through its domain, run the same command for the domain identity too.

### B1: Redeploy `PortfolioToolkit` (admin profile)

- [ ] On up-to-date `main`:

```sh
node infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit.json"
aws cloudformation get-template --stack-name PortfolioToolkit --profile admin --region us-east-1 \
  --query TemplateBody --output json > "$TMPDIR/toolkit-live.json"
diff <(node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(process.argv[1])),null,2))" "$TMPDIR/toolkit-live.json") "$TMPDIR/toolkit.json"
```

Expected diff: only the boundary `ses:SendEmail` resource and the new `ContactConfigurationSet` statement.

- [ ] Deploy. Unlisted parameters keep their values; add `--parameter-overrides FreezeAssets=false` only if B0 showed `true`.

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" \
  --capabilities CAPABILITY_NAMED_IAM --profile admin --region us-east-1
```

Expected: `Successfully created/updated stack - PortfolioToolkit`.

- [x] Verify the live boundary:

```sh
arn=$(aws iam list-policies --scope Local --profile admin \
  --query "Policies[?PolicyName=='portfolio-portfolio-workload-boundary'].[Arn,DefaultVersionId]" --output text)
aws iam get-policy-version --policy-arn "$(cut -f1 <<<"$arn")" --version-id "$(cut -f2 <<<"$arn")" --profile admin \
  --query "PolicyVersion.Document.Statement[?Action=='ses:SendEmail'].Resource"
```

Expected: both `identity/*` and `configuration-set/PortfolioStack-contact-mail`.

### B2: Build the release

- [x] Run the release workflow from `main` exactly as in [README › Releasing step 1](../../../README.md#releasing). Record `run_id`, `commit`, `assembly_sha256` and `release_dir`. The linked close-out record identifies the run, commit and fingerprint of the retrieved assembly.

### B3: Prepare the change set (prepare profile)

- [ ] README › Releasing step 2 (`pnpm release:prepare …`). Record `change_set_arn`.
- [ ] Inspect it (execute profile):

```sh
aws cloudformation describe-change-set --change-set-name "$change_set_arn" --profile portfolio-execute --region us-east-1 --output table \
  --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]'
```

Expected: `Add AWS::SES::ConfigurationSet ContactMailConfigurationSet…`, and `Modify` on the contact `AWS::Lambda::Function` (`Replacement: False`) and its `AWS::IAM::Policy`. There must be no `Remove`, no `Replacement: True`, and no change to `AWS::SES::EmailIdentity`. The prepare script must not have exited with code 2. Other changes in the list mean `main` has unrelated commits; review those separately.

### B3b: Freeze and verify the release assets (required)

This follows the [freeze procedure](../../../infra/bootstrap/README.md#prepare-freeze-and-execute). Finish all preparation first: preparing again after the freeze fails, because publishing is denied.

- [ ] Freeze (admin profile), using the same template rendered in B1. Unlisted parameters keep their values:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" \
  --capabilities CAPABILITY_NAMED_IAM --parameter-overrides FreezeAssets=true --profile admin --region us-east-1
```

- [ ] Verify the frozen release (admin profile, read-only), with the same release values as B3:

```sh
AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"
```

[`scripts/verify-release-assets.mjs`](../../../scripts/verify-release-assets.mjs) resolves the account, region and qualifier the same way `release:prepare` does (shell, then root `.env`), and checks the release digest. It exits nonzero on the first failure:

1. **Freeze:** the live bucket policy must contain an unconditional `Deny` of `s3:PutObject*` and `s3:DeleteObject*` for `Principal: "*"` on exactly `arn:aws:s3:::cdk-<qualifier>-assets-<account>-<region>/*`.
2. **Template:** the change set's original template must equal the reviewed assembly template.
3. **References:** every asset read (Lambda `Code`, LayerVersion `Content`, BucketDeployment `SourceBucketNames`/`SourceObjectKeys` pairs) must name the release bucket and a key in the release manifest. A template with no references, an unpaired or other-bucket reference, or an asset-like key anywhere else is an error.
4. **Bytes:** each manifest object is downloaded into a fresh temporary directory and its SHA-256 must equal the assembly file's. The GitHub build already zipped every directory asset into the fingerprinted release ([`release-assembly.mjs`](../../../scripts/release-assembly.mjs)), so there's no archive to unpack: the frozen object is the reviewed archive, file attributes and all, or it's an error. A failed download is an error too.

Expected: `Verified N frozen objects in cdk-portfolio-assets-… and M change-set asset references for <arn>`, and exit code 0. Anything else means stop: don't execute. Reopen publication and prepare a fresh release.

### B4: Execute (execute profile, assets still frozen)

- [ ] README › Releasing step 3: `describe-change-set` (it must match B3), then `execute-change-set` for the recorded ARN only, then `wait stack-update-complete`.
- [ ] If it fails, paste the failed-events query output from README step 3. An `is not authorized to perform ses:…ConfigurationSet…` failure means Task 3's action list is missing an action: add it with a test and repeat B1.
- [ ] After the update, and after any rollback, look for contact requests that failed at startup. Resolve the function first; B5 reuses `$fn` and `$log_group`:

```sh
fn=$(aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin --region us-east-1 --output text \
  --query "StackResources[?ResourceType=='AWS::Lambda::Function' && starts_with(LogicalResourceId,'ContactFunction')].PhysicalResourceId | [0]")
log_group=$(aws lambda get-function-configuration --function-name "$fn" --profile admin --region us-east-1 \
  --query LoggingConfig.LogGroup --output text)
echo "$fn $log_group"   # both must be non-empty and not "None"
aws logs tail "$log_group" --since 30m --profile admin --region us-east-1 \
  | grep -F 'Missing required environment variable: SES_CONFIGURATION_SET'
```

CloudFormation updates a function's configuration and its code in separate calls, and invocations can run in between. AWS doesn't promise an order or a duration, for forward updates or for rollbacks. If a request runs the new code without the variable, it fails before the message is stored, and the visitor sees "Something went wrong." This is accepted; see L-02 under Security review dispositions. A match here is a lost submission to follow up on. It isn't a reason to drop the requirement.

### B5: Verify

- [x] The set exists with TLS required:

```sh
aws sesv2 get-configuration-set --configuration-set-name PortfolioStack-contact-mail --profile admin --region us-east-1 \
  --query '{Name:ConfigurationSetName,Tls:DeliveryOptions.TlsPolicy}'
```

- [x] The Lambda has the variable (`$fn` from B4):

```sh
aws lambda get-function-configuration --function-name "$fn" --profile admin --region us-east-1 \
  --query Environment.Variables.SES_CONFIGURATION_SET
```

- [x] Verify normal submission through the live contact form. The operator observed one owner
      email and one `Stored message …` log entry with no `Owner notification failed` for that submission.

```sh
aws logs tail "$log_group" --since 10m --profile admin --region us-east-1 \
  | grep -E 'Stored message|notification failed|Missing required environment variable'
```

- [ ] Record an existing unsigned-origin rejection observation attributable to this deployment
      for the origin verification in README step 4. This remains an open evidence item.

- [ ] Reopen publication for the next release (admin profile), only after the checks above pass:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" \
  --capabilities CAPABILITY_NAMED_IAM --parameter-overrides FreezeAssets=false --profile admin --region us-east-1
```

### B6: Console default cleanup — not part of this rollout

The app doesn't depend on identity defaults any more: an explicit `ConfigurationSetName` replaces any default. So `my-first-configuration-set` and its identity associations stay as they are (security review L-03). The event-destination list only shows event routing. It doesn't show other identities that use the set as their default, or applications that name it explicitly. Detaching a domain-level default also changes delivery settings for every sender under that domain.

Detach or delete it only in a separate change, after the SES operator has:

- [ ] listed every identity's default set (`aws sesv2 list-email-identities`, then `get-email-identity --query ConfigurationSetName` for each), including domain identities that addresses inherit from;
- [ ] searched every workload that sends from this account and region for explicit `ConfigurationSetName` / `X-SES-CONFIGURATION-SET` references to it;
- [ ] checked its event destinations (`get-configuration-set-event-destinations`);
- [ ] agreed a validation send for each affected sender.

**Done 2026-12-02, after the rollout:**

- [x] Identity defaults: the domain identity and the one email-address identity both used `my-first-configuration-set`. No other identities.
- [x] Workloads: the only Lambda functions are the contact function, which names `PortfolioStack-contact-mail` explicitly, and the BucketDeployment handler, which doesn't send mail. The repository has no references to the old set.
- [x] Event destinations: none. No tags. Only reputation metrics were enabled.
- [x] Validation send: the contact form.

Both identity defaults were cleared with `put-email-identity-configuration-set-attributes` (no set name). The empty `my-first-configuration-set` is kept, so this is reversible: reattach it with `--configuration-set-name my-first-configuration-set`.

---

## Security review dispositions

From [`PORTFOLIO_SES_CONFIGURATION_SET_DIFFERENTIAL_REVIEW_2026-12-01.md`](../../security-audits/PORTFOLIO_SES_CONFIGURATION_SET_DIFFERENTIAL_REVIEW_2026-12-01.md) (up to `<pre-purge commit>`), its [follow-up](../../security-audits/PORTFOLIO_SES_CONFIGURATION_SET_FOLLOW_UP_2026-12-01.md) (up to `<pre-purge commit>`) and the [verifier review](../../security-audits/PORTFOLIO_SES_CONFIGURATION_SET_VERIFIER_REVIEW_2026-12-01.md) (up to `<pre-purge commit>`).

| Finding                                                                    | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Where                                                                                                        |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **M-01** Rollout permits execution with mutable release assets             | **Amended, then corrected after the follow-up.** The freeze is required. B3b runs `pnpm release:verify`, a tested script that exits nonzero unless: the exact deny covers the resolved release bucket; the change-set template equals the reviewed template; every Lambda code, layer and site-source bucket and key pair is in the manifest; and every frozen object matches the assembly. The freeze stays in place through B5. Both README release procedures use the script. **After the verifier review:** the GitHub build zips directory assets into the fingerprinted release (deterministic, mode 0644, keyed by their SHA-256), `verifyRelease` rejects any asset left for the publisher to zip, and the verifier compares each frozen object's SHA-256 with the release file instead of unpacking it. | Part B intro, B3b, B4, B5; `scripts/verify-release-assets.mjs`, `scripts/release-assembly.mjs`; both READMEs |
| **L-01** Toolkit grants management of every `<stack>-*` configuration set  | **Fixed.** The execution policy and the workload boundary name `${AppStackName}-contact-mail` exactly. The policy tests pin the exact ARN; they failed against the prefix first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `infra/bootstrap/toolkit.mjs`, `portfolio-execution-policy.json`, `policy.test.mjs`                          |
| **L-02** A Lambda update or rollback can briefly break contact submissions | **Accepted and documented**, with the update-order and duration claims removed and a startup-error log query added. B4 now resolves `$fn` and the log group itself, with the region explicit on every call. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | B4 rollback note, B5                                                                                         |
| **L-03** Old configuration set cleanup checks only event destinations      | **Amended.** Cleanup is removed from this rollout and replaced with the inventory needed before a separate change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | B0, B6                                                                                                       |

**L-02 rationale.** CloudFormation updates a function's configuration and its code in separate calls, and AWS warns that invocations can run in between. It gives no ordering guarantee, for forward updates or for rollbacks, and no bound on how long the gap lasts. So a request may reach the new code without `SES_CONFIGURATION_SET` during the update or during a rollback. The failure is visible, not silent: Nest stops before the S3 write, the Function URL returns an error, and the form shows "Something went wrong.", so the visitor knows to retry. Nothing is stored in a half-finished state. B4 and B5 search the logs for the startup error.

Alternatives considered:

- **Staged two-release rollout** (set, policy and environment first, code second): doubles the prepare, freeze, verify and execute cycle. For a low-traffic portfolio form, that isn't worth it to avoid a transient gap during one update.
- **Versioned Lambda behind an alias-qualified Function URL:** changes ingress architecture and is out of scope for this fix.
- **Making the variable non-fatal:** would let a misconfigured Lambda fall back to the identity's default set. That is the exact silent `AccessDenied` this change removes, and it would happen in steady state rather than transiently.

Cost if this judgment is wrong: a submission sent between the two update calls fails visibly and has to be resent.
