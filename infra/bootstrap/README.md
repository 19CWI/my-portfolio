# Portfolio AWS operator setup

GitHub builds an assembly. Use AWS operator credentials to prepare the change set and a separate
execution session to apply the exact reviewed ARN. The toolkit template contains the role policies
and asset bucket the application synthesizer expects.

## Create the toolkit

1. Choose two distinct IAM role principals for preparation and execution (production uses
   `portfolio-preparer` and `portfolio-executor`). Give each principal permission to assume only its
   assigned toolkit role. The administrator who assumes them must be an IAM principal: the account
   root user can't assume IAM roles. Keep toolkit administration on a separate
   operator path. The preparer and executor's source roles should have no direct workload mutation
   privileges. IAM enforces role capabilities. The operator enforces review of the actual change set
   before execution.
2. Render the template with `node infra/bootstrap/toolkit.mjs <temporary-template.json>`. Review it
   before use. Create `PortfolioToolkit` in the intended account and region with the approved
   bootstrap administrator. Use the AWS console or `aws cloudformation deploy` with
   `CAPABILITY_NAMED_IAM` and the parameters below. Supply private inputs through the operator's
   local session. Avoid saving email values in shared parameter files.
3. For validation use `PortfolioSecurityValidationToolkit`, `AppStackName=PortfolioSecurityValidationStack`,
   `Qualifier=portval`, separate source principals and test SES identities. Set
   `PORTFOLIO_VALIDATION=true` for synthesis and preparation. Validation uses a distinct asset
   bucket and CloudFront's default domain. For initial creation, pass `AllowWildcardIds=true`
   with the wildcard IDs required by the rehearsal.

| Parameters                                                                                                         | Values                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AppStackName`, `Qualifier`                                                                                        | `PortfolioStack` and `portfolio` in production. Match the assembly and AWS operator settings.                                                                                                                                                                                                                             |
| `PrepareOperatorArn`, `ExecuteOperatorArn`                                                                         | Exact IAM role ARNs approved for the two operator sessions.                                                                                                                                                                                                                                                               |
| `SiteBucketPattern`, `MessagesBucketPattern`, `LogsBucketPattern`                                                  | `portfoliostack-sitesitebucket*`, `portfoliostack-contactmessagesbucket*` and `portfoliostack-sitelogsbucket*` (the stack-specific generated prefixes), or the exact bucket names. No defaults.                                                                                                                           |
| `OwnerEmail`, `SenderEmail`                                                                                        | Runtime boundary values, matching the two private release parameters. For address changes, review the toolkit and application change sets together.                                                                                                                                                                       |
| `DistributionId`, `OriginRequestPolicyId`, `SiteOacId`, `ContactOacId`, `CertificateId`, `ResponseHeadersPolicyId` | Use the physical IDs from the stack resources (`ResponseHeadersPolicyId`: the `<stack>-site-headers` policy). Initial creation or a reviewed replacement can use `*` with `AllowWildcardIds=true`.                                                                                                                        |
| `LogDeliveryId`                                                                                                    | The access log delivery's ID (`aws logs describe-deliveries`, the delivery whose source is `<stack>-site-access`). No default. `*` only with `AllowWildcardIds=true`, for the release that creates the delivery or a reviewed replacement; reads, updates, deletes and tags are scoped to this ID.                        |
| `AllowWildcardIds`                                                                                                 | Defaults to `false`. Set back to `false` after replacing temporary wildcards with physical IDs.                                                                                                                                                                                                                           |
| `HostedZoneId`, `DomainName`                                                                                       | The hosted zone and domain in use.                                                                                                                                                                                                                                                                                        |
| `DkimToken1`, `DkimToken2`, `DkimToken3`                                                                           | The domain identity's Easy DKIM tokens, from `node.exe infra/bootstrap/dkim-token-overrides.mjs` (`portfolio.domain.dkimTokens` in `infra/cdk.json`). Keep the `unused` defaults only while `DomainName` is `unused.invalid`.                                                                                             |
| `CertValidationToken1`, `CertValidationToken2`                                                                     | The ACM validation CNAME tokens of the site certificate: the label before the first dot of each validation record name, without the leading underscore (the apex name's and the `www` name's). Read them from the certificate or the hosted zone. Keep the `unused` defaults only while `DomainName` is `unused.invalid`. |
| `FreezeAssets`                                                                                                     | Start with `false` to prepare and publish. Set `true` before inspecting and executing.                                                                                                                                                                                                                                    |
| `GitHubSubjectPrefix`                                                                                              | The repo's OIDC `sub_claim_prefix` (`gh api repos/<owner>/<repo>/actions/oidc/customization/sub --jq .sub_claim_prefix`), never typed by hand. `unused` (the default) creates no GitHub resources. See [GitHub deployment roles](#github-deployment-roles).                                                               |
| `GitHubRepository`                                                                                                 | `owner/repo` for the workflow paths in each role's subject. Required when `GitHubSubjectPrefix` is set.                                                                                                                                                                                                                   |
| `SiteBucketName`                                                                                                   | The site bucket's exact physical name, the only site bucket the GitHub roles can reach. Required when `GitHubSubjectPrefix` is set; no wildcard. See [GitHub deployment roles](#github-deployment-roles).                                                                                                                 |
| `CreateGitHubOidcProvider`                                                                                         | `true` only when the account has no `token.actions.githubusercontent.com` provider; otherwise the roles trust the existing one. Defaults to `false`.                                                                                                                                                                      |
| `TerraformState`                                                                                                   | `true` creates the Terraform state bucket and the two Terraform roles. Requires `GitHubSubjectPrefix`. Defaults to `false`.                                                                                                                                                                                               |

The toolkit does not create a general-purpose deployment or lookup role. The prepare role creates
change sets and may assume the file-publishing role. The execute role can inspect and execute a
change set for the application. The CloudFormation role can manage scoped stack resources and uses
a permissions boundary for roles it creates. CDK's standard bootstrap gives that role
`AdministratorAccess`, which hides what CloudFormation needs. The application policy also covers the
bootstrap version SSM parameter. It grants no Lambda invoke or layer permissions: the stack has no
BucketDeployment, because frontend CD uploads the site. A separate managed policy
attached to the same role covers the stack's metric alarms and SNS topic, and the contact log metric
filter and SES event destination. A second managed policy covers the imported SES domain identity
(read and update only, never create or delete) and its DKIM, MAIL FROM and DMARC records, allowed by
record name and type only, plus `route53:ListHostedZones`, which the record read handler needs to
import them. The three DKIM names are pinned by the `DkimToken1`–`DkimToken3` parameters, so the
role can't publish another DKIM selector for the domain. The temporary apex TXT grant
(`ApexSpfRecord`) was withdrawn once the stack had created its `v=spf1 -all` record (step W of the
[follow-ups plan](../../docs/superpowers/plans/2026-12-11-ses-email-followups.md)). The stack
retains that record (`RetainExceptOnCreate` / `Retain`), so later updates that leave it unchanged
make no Route 53 call for it. Any change to the apex TXT record first needs the grant re-added
through a reviewed toolkit update (or moves to Terraform with roadmap #22). A rule rejects the
`unused` defaults once
`DomainName` is set. Take the values from `cdk.json` with
`node.exe infra/bootstrap/dkim-token-overrides.mjs`, which prints the `--parameter-overrides`
arguments; later toolkit updates keep them. If the SES identity is ever recreated, its DKIM tokens
change: update `cdk.json`, then redeploy the toolkit with the new overrides **before** the
application release. In the other order CloudFormation is denied the DNS changes and rolls the
release back, which is safe but blocks the release. A third managed policy
([site edge policy](portfolio-site-edge-policy.json)) covers the site's response headers policy
(`ResponseHeadersPolicyId`) and its CloudFront access log delivery: the `<stack>-site-access`
delivery source, the `<stack>-site-access-s3` destination, the delivery (`LogDeliveryId`; only
`logs:CreateDelivery` may name a not-yet-known delivery ID), and
`cloudfront:AllowVendedLogDeliveryForResource` on the distribution. It grants no bucket policy
actions; the access log bucket itself is in the application policy's bucket statement
(`LogsBucketPattern`). The contact configuration set (`<stack>-contact-mail`) is allowed
in both the application policy and the boundary,
because SES authorizes `SendEmail` against the configuration set as well as the identity. A new
resource type will likely need a policy addition here before its release.

The toolkit template publishes bootstrap version 34 in the SSM parameter and stack output. The
policy tests compare it with the standard template from the pinned release CLI.

| Standard bootstrap change                                              | Portfolio decision                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BootstrapVariant`                                                     | Use a distinct fixed value. The standard CDK bootstrap compares variants before overwriting an existing toolkit.                                                                                                                                           |
| `DenyExternalId` (v29)                                                 | Require an absent external ID when assuming the prepare, execute, and file-publishing roles.                                                                                                                                                               |
| `sts:TagSession` (v22, v28)                                            | Allow session tags only when the prepare role assumes the file-publishing role.                                                                                                                                                                            |
| `aws:ResourceAccount` (v21)                                            | Scope asset access by the prepare, file-publishing, CloudFormation execution, and bounded workload roles to buckets owned by this account.                                                                                                                 |
| Staging lifecycle (v24, v25)                                           | Expire noncurrent versions after 30 days and abort incomplete multipart uploads after one day. Retain current release objects.                                                                                                                             |
| Read bootstrap version (v20)                                           | Allow the prepare role to call `ssm:GetParameter` and `ssm:GetParameters` on the qualifier's version parameter.                                                                                                                                            |
| Early validation and hook diagnostics (v30, v31)                       | Allow `DescribeEvents` on the application stack. Omit `GetHookResult` because AWS lists no resource-level scope for it. [Service Authorization Reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_awscloudformation.html). |
| Version (v34)                                                          | Publish the same version as the reviewed standard template from the pinned CLI.                                                                                                                                                                            |
| Stack mutation, termination protection, and refactor grants (v23, v28) | Preserve the prepare/execute split and separate recovery path.                                                                                                                                                                                             |
| Broad read policy, PassRole and cross-account pipeline access          | Retain the scoped stack reads and existing constrained PassRole grant.                                                                                                                                                                                     |
| Administrator execution role and trusted account or boundary inputs    | Keep the application execution policy and mandatory workload boundary.                                                                                                                                                                                     |
| KMS key, ECR and image publishing, lookup role                         | Keep SSE-S3 and file publishing. The app uses no image assets or lookups.                                                                                                                                                                                  |
| File-publishing delete and wildcard S3 actions                         | Keep the explicit publishing actions.                                                                                                                                                                                                                      |
| `aws-cdk:bootstrap-role` tags (v6, v8)                                 | Keep the existing role tags to avoid changing which policies in the account can match these roles.                                                                                                                                                         |
| Bucket ACL and extra outputs                                           | Keep bucket-owner-enforced ownership and the outputs that the release uses.                                                                                                                                                                                |

## Update the toolkit

An IAM administrator deploys changes to `PortfolioToolkit`. Parameters omitted from
`--parameter-overrides` keep their current values. Save the original live template for rollback
and use the compact, size-checked JSON helper for both the saved live template and the proposed
template. CloudFormation accepts up to 51,200 bytes inline. [Toolkit rollout and Git Bash helper](../../docs/superpowers/plans/2026-12-02-toolkit-hardening.md#step-2-operator-read-only-infrastructure-preflight-physical-ids-toolkit-state-standard-template).

On the first production upgrade with `NarrowResourceIds`, finish and verify R1 before deploying
the guarded template. R1 uses the current live template to set and verify all five physical IDs.
Before R2, confirm the legacy HTTP API is absent. Repeat that inventory for any active validation
environment before applying the same template there. [R1 narrowing and R2 prerequisites](../../docs/superpowers/plans/2026-12-02-toolkit-hardening.md#b1-r1--narrow-the-five-ids-11-parameter-only).

```sh
node.exe infra/bootstrap/toolkit.mjs "$TMPDIR/toolkit-review.json"
write_inline_toolkit "$TMPDIR/toolkit.json" < "$TMPDIR/toolkit-review.json"
```

After both commands succeed, compare the proposed template with the saved live template and
create the toolkit change set for review:

```sh
aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" \
  --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1
```

Proceed only if the deploy succeeded and printed a new change-set ARN. Stop if it printed no
ARN, even if the command returned success. Copy that ARN into the prompt and review its resources
and parameters before execution:

```sh
read -r -p 'Paste the new toolkit change-set ARN: ' toolkit_change_set_arn
review_toolkit_change_set "$toolkit_change_set_arn"
```

Execute only the reviewed ARN:

```sh
aws cloudformation execute-change-set --change-set-name "$toolkit_change_set_arn" \
  --profile admin --region us-east-1
aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit \
  --profile admin --region us-east-1
```

The SES domain identity and its six mail records were created in the console and imported into the
application stack once, with a manual IMPORT change set
([plan, Part B](../../docs/superpowers/plans/2026-12-02-ses-domain-identity.md);
[mail domain policy](portfolio-mail-domain-policy.json)). They carry
`DeletionPolicy: Retain`. The mail domain policy allows only reading and updating the identity, so a
change that would replace it fails, and the prepare script flags its removal.

### Replacing a CloudFront or ACM resource

Review any change set that adds, removes, or replaces a CloudFront distribution, origin access
control, origin request policy, or ACM certificate. If provisioning needs access beyond the
current physical ID, complete a reviewed toolkit update with `AllowWildcardIds=true` and `*`
for the affected ID before preparing the application change set. After the release, use the
new physical ID and return `AllowWildcardIds` to `false` through a reviewed toolkit update. A
replaced site bucket or distribution also needs `SiteBucketName` or `DistributionId` updated before
frontend CD can publish
([after creating or recovering the stack](../../README.md#frontend-cd)).

Certificate validation records are limited to the two names the tokens pin, so renewal and
same-name replacement reuse `CertValidationToken1` and `CertValidationToken2` unchanged. A new
certificate name needs its validation record read first. Then a reviewed toolkit template change
widens `RequestCertificate` and adds an exact validation name and token, keeping the old ones,
which are removed only after cutover.

When no certificate exists yet, in a first custom-domain deployment or a recovery without the
validation records, the bootstrap administrator reads the tokens from a discovery request. The
administrator does this, not the execution role, because the role's `RequestCertificate` covers
only the current names. A new certificate name uses the same steps, listing exactly the names
the new certificate will cover:

```sh
domain=iwamototech.ca # the DomainName parameter
names=("www.$domain") # the other names on the certificate
arn=$(aws acm request-certificate --domain-name "$domain" --subject-alternative-names "${names[@]}" \
  --validation-method DNS --region us-east-1 --profile admin --query CertificateArn --output text)
aws acm describe-certificate --certificate-arn "$arn" --region us-east-1 --profile admin \
  --query 'Certificate.DomainValidationOptions[].[DomainName,ResourceRecord.Name]' --output text
```

ACM may take a few seconds to fill in the record names. ACM creates these records for the domain
and the account
([ACM DNS validation](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html)), so the
certificate the stack requests later uses the same names. Deploy the toolkit with those tokens,
then delete the discovery certificate (`aws acm delete-certificate`).

## GitHub deployment roles

With `GitHubSubjectPrefix` set, the toolkit creates one role per pipeline (the H-01 relaxation).
Production runs with `GitHubSubjectPrefix`, `GitHubRepository`, `SiteBucketName` and
`TerraformState=true`, so all six roles and the Terraform state bucket exist.
Each trusts only `sts:AssumeRoleWithWebIdentity` from the GitHub OIDC provider, with
`StringEquals` on the audience (`sts.amazonaws.com`) and on the full subject
`<prefix>:environment:<env>:job_workflow_ref:<repo>/.github/workflows/<file>@refs/heads/main`. No
role uses `StringLike`, so a pull request, another branch, another workflow or another environment
can't assume it.

| Role (`portfolio-<qualifier>-…`) | Environment and workflow           | Permissions                                                                                                                                                                                                                                 |
| -------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gh-frontend`                    | `prod`, `cd-frontend.yml`          | List the site bucket (`SiteBucketName`), put objects, delete `static/*`, with an explicit deny on writing or deleting `assets/*`. Create and read invalidations on the distribution, read the spa-rewrite function, describe the app stack. |
| `gh-backend`                     | `prod`, `cd-backend.yml`           | Update, publish, alias and invoke the contact function and its versions; describe the app stack. The only GitHub role that may read the function configuration, whose environment holds the addresses.                                      |
| `gh-infra-plan`                  | `prod-plan`, `cd-infra.yml`        | Assume the prepare role. Read-only deployment state: describe the app stack and its resources, `lambda:GetAlias`, read the spa-rewrite function and `_release/*` in the site bucket (`SiteBucketName`).                                     |
| `gh-infra-execute`               | `prod`, `cd-infra.yml`             | Assume the execute role, nothing else.                                                                                                                                                                                                      |
| `gh-tf-plan`                     | `cloudflare-plan`, `terraform.yml` | List and read `cloudflare/terraform.tfstate` in the state bucket (`TerraformState=true`).                                                                                                                                                   |
| `gh-tf-apply`                    | `cloudflare`, `terraform.yml`      | Also write the state, and read, write and delete its `.tflock` object. Never delete the state.                                                                                                                                              |

The site grants of `gh-frontend` and `gh-infra-plan` name the exact bucket in `SiteBucketName`,
never `SiteBucketPattern`, and also require the bucket to be in this account. The media deny covers
both the broader pattern and the exact bucket, so it holds even if the two disagree. Find the name
read-only:

```sh
aws cloudformation describe-stack-resources --stack-name PortfolioStack --profile admin   --query "StackResources[?ResourceType=='AWS::S3::Bucket' && starts_with(LogicalResourceId,'SiteSiteBucket')].PhysicalResourceId"
```

The prepare and execute roles add the matching infra role as a second principal only while
`GitHubSubjectPrefix` is set, and keep rejecting external IDs. The execute role also reads the
staged assets and the staging bucket policy, so a pipeline release can run `release:verify` with the
asset freeze required. No pipeline role, and neither toolkit role they chain into, can change
`PortfolioToolkit` or `FreezeAssets` (Decision 14): toolkit updates stay with the administrator.

The Terraform state bucket (`portfolio-<qualifier>-tfstate-<account>-<region>`, output
`TerraformStateBucketName`) is private, versioned, SSE-S3 encrypted and SSL-only, keeps noncurrent
versions for 90 days and is retained if the stack removes it. Terraform locks through its native S3
lock file.

## Previous deployment path (retired)

Earlier versions deployed from GitHub Actions through OIDC, using CDK's default bootstrap. On
2026-12-01, the production account removed `PortfolioGithubOidcStack`, the default `CDKToolkit`
stack (whose execution role had `AdministratorAccess`) and its staging bucket, and the GitHub
`AWS_*` deploy secrets. `PortfolioStack` was then recreated through `PortfolioToolkit` at the signed
contact origin. For any other account still on that path, do the same: delete those stacks, delete
the GitHub OIDC provider if nothing else uses it, and confirm no IAM role trusts it for this
repository.

The 2026-11-30 review's H-01 finding removed GitHub federation while the repository was private and had no environment protection. Since publication (2026-12-08), the toolkit can federate again, through one role per pipeline (`gh-frontend`, `gh-backend`, `gh-infra-plan`, `gh-infra-execute`, `gh-tf-plan` and `gh-tf-apply`). Each role trusts one exact environment-and-workflow subject on `main`, and the `prod` and `cloudflare` environments require a reviewer. Each pipeline also has its own compensating controls:

- the build in a separate job without OIDC;
- the change-set guard, and the parameter check and asset freeze for pipeline infra releases;
- the Terraform plan digest.

F4 proved the trust boundary. Frontend CD (G3), backend CD (H3) and Terraform (K6, the import)
have each deployed to production. Infra CD (I4) has run its no-op path, and its first stack change
is still to come.

The current roles are under [GitHub deployment roles](#github-deployment-roles).

## Prepare, freeze and execute

- Install the standalone CDK CLI at the exact version pinned in `infra/package.json`. Fetch that
  package from your trusted registry, verify its integrity against the `aws-cdk` entry in
  `pnpm-lock.yaml`, and disable lifecycle scripts. Set `PORTFOLIO_CDK_CLI` to the absolute
  `bin/cdk` entry point. Use `pnpm release:prepare` in the prepare session. It runs CDK against a
  verified temporary copy of the release. On an update, CDK first deletes its earlier change sets,
  which the prepare role allows. See the [release checklist](../../README.md#aws-releases).
- Before preparing a routine production release, check the live toolkit template and ID parameters.
  A pre-R2 template can still freeze or reopen with its current values. If the live template
  contains `NarrowResourceIds` and any of the seven IDs is `*`, resolve narrowing before preparing
  the release. The one expected exception: `ResponseHeadersPolicyId=*` and `LogDeliveryId=*` with
  `AllowWildcardIds=true` between B2 and B6a of the [CSP plan](../../docs/superpowers/plans/2026-12-02-csp-and-access-logs.md)'s
  first release, which creates the headers policy and the log delivery. Both IDs are narrowed as
  soon as the first stack update completes, or the pre-B2 toolkit is restored if that rollout
  fails. Reserve `AllowWildcardIds` overrides for initial creation or a reviewed replacement.
- Record the prepared change-set ARN and verified artifact digest. Finish all preparation and
  have the toolkit administrator fetch the current toolkit template with `fetch_toolkit_template`
  and set `FreezeAssets=true` as the sole parameter override, using the compact file and the
  [toolkit review steps](#update-the-toolkit). For this parameter-only freeze,
  `node infra/bootstrap/freeze-assets.mjs true` runs those steps. It refuses while any toolkit
  change set is being created, available or executing. It creates its own change set with
  `--use-previous-template`, sending only `FreezeAssets` and `UsePreviousValue` for every other
  parameter. It prints the name as `Change set freeze-assets-<true|false>-<yyyymmdd-HHMMss>-<hex>`
  and works on the ARN that CloudFormation returns. It stops, and deletes that change set, unless
  the change set is the one it created, on the stack's ID, with a proposed template equal to the
  deployed one, `FreezeAssets` as the only change and one in-place `Modify` of
  `StagingBucketPolicy`. It executes only after you type `execute`. Wait for the toolkit update,
  then run
  `pnpm release:verify <release-directory> <commit> <run-id> <assembly-sha256> <change-set-arn>`
  in a read-only administrator session. [It](../../scripts/verify-release-assets.mjs) exits nonzero
  unless the bucket policy holds the unconditional deny for all principals on the resolved release
  bucket, the change-set template equals the reviewed template, every Lambda code, layer and
  BucketDeployment source it reads is in the release manifest, and every frozen object has the
  SHA-256 of its release file. The GitHub build zips directory assets into the fingerprinted
  release, so the publisher uploads those exact archives. Don't execute after a failure.
- **If `freeze-assets` leaves a change set behind** (`STOP: could not delete the change set`,
  or an interruption while AWS was still working), recover as admin before rerunning. Take
  `<name>` from its `Change set freeze-assets-…` line, and add `--profile admin --region us-east-1`
  to each command:
  1. `aws cloudformation list-change-sets --stack-name PortfolioToolkit` shows the set. If its
     `ExecutionStatus` is `EXECUTE_IN_PROGRESS` or `EXECUTE_COMPLETE`, the execute was submitted:
     don't delete anything. Run
     `aws cloudformation wait stack-update-complete --stack-name PortfolioToolkit`, then read
     `FreezeAssets` from `describe-stacks` and treat that as the current state.
  2. `aws cloudformation wait change-set-create-complete --stack-name PortfolioToolkit --change-set-name <name>`
     waits until it has left `CREATE_IN_PROGRESS` (it fails harmlessly for a `FAILED` set).
  3. `aws cloudformation delete-change-set --stack-name PortfolioToolkit --change-set-name <name>`.
- Review the entire change set from the execute session. Approve any managed SES identity removal
  or replacement explicitly. Apply only the reviewed ARN. Wait for the application stack and run
  the smoke checks before the toolkit administrator reopens publication. Fetch the currently
  deployed toolkit template, then repeat the toolkit review steps with `FreezeAssets=false` as
  the sole parameter override (`node infra/bootstrap/freeze-assets.mjs false`).
- Handle `UPDATE_ROLLBACK_FAILED` with the separate AWS recovery operator. Review the failed
  rollback operation, repair the scoped permission if necessary, and continue the rollback.
  Restore the intended execution role after any use of a recovery execution role.
