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
   bucket and CloudFront's default domain.

| Parameters                                                                              | Values                                                                                                                                              |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AppStackName`, `Qualifier`                                                             | `PortfolioStack` and `portfolio` in production. Match the assembly and AWS operator settings.                                                       |
| `PrepareOperatorArn`, `ExecuteOperatorArn`                                              | Exact IAM role ARNs approved for the two operator sessions.                                                                                         |
| `SiteBucketPattern`, `MessagesBucketPattern`                                            | `portfoliostack-sitesitebucket*` and `portfoliostack-contactmessagesbucket*` (the stack-specific generated prefixes), or the exact bucket names.    |
| `OwnerEmail`, `SenderEmail`                                                             | Runtime boundary values, matching the two private release parameters. For address changes, review the toolkit and application change sets together. |
| `DistributionId`, `OriginRequestPolicyId`, `SiteOacId`, `ContactOacId`, `CertificateId` | `*` until the stack exists (production was created this way). Then narrow them to the physical IDs from the stack resources.                        |
| `HostedZoneId`, `DomainName`, `LegacyHttpApiId`                                         | The hosted zone and domain in use. Leave `LegacyHttpApiId` at its default: the legacy HTTP API no longer exists.                                    |
| `FreezeAssets`                                                                          | Start with `false` to prepare and publish. Set `true` before inspecting and executing.                                                              |

The toolkit does not create a general-purpose deployment or lookup role. The prepare role creates
change sets and may assume the file-publishing role. The execute role can inspect and execute a
change set for the application. The CloudFormation role can manage scoped stack resources and uses
a permissions boundary for roles it creates. CDK's standard bootstrap gives that role
`AdministratorAccess`, which hides what CloudFormation needs. The application policy covers the
bootstrap version SSM parameter and the BucketDeployment CLI layers. A separate managed policy
attached to the same role covers the stack's metric alarms and SNS topic, and the contact log metric
filter and SES event destination. A second managed policy covers the imported SES domain identity
(read and update only, never create or delete) and its DKIM, MAIL FROM and DMARC records, allowed by
record name and type only, plus `route53:ListHostedZones`, which the record read handler needs to
import them. The contact configuration set (`<stack>-contact-mail`) is allowed
in both the application policy and the boundary,
because SES authorizes `SendEmail` against the configuration set as well as the identity. A new
resource type will likely need a policy addition here before its release.

The toolkit publishes bootstrap version 6, the minimum the release requires, so the CDK CLI shows
a "Bootstrap stack outdated" notice (< 21). That notice concerns CDK's standard template. Bringing
this template up to date is on the [roadmap](../../ROADMAP.md).

## Update the toolkit

Updates to `toolkit.mjs` or the toolkit's policy files take effect after an IAM administrator
redeploys `PortfolioToolkit`. Parameters left out of `--parameter-overrides` keep their current values.
For the alarms release, update the toolkit first and check that the CloudFormation execution role
has the attached `portfolio-<qualifier>-alarms-<region>` policy before preparing the application
change set. [Toolkit template](toolkit.mjs) · [Application policy](portfolio-execution-policy.json) · [Alarm provisioning policy](portfolio-alarms-policy.json) · [Mail domain policy](portfolio-mail-domain-policy.json)

```sh
node infra/bootstrap/toolkit.mjs /tmp/toolkit.json
aws cloudformation deploy --stack-name PortfolioToolkit --template-file /tmp/toolkit.json   --capabilities CAPABILITY_NAMED_IAM --region us-east-1
```

Compare the rendered template with `aws cloudformation get-template --stack-name PortfolioToolkit`
before preparing a release that depends on the change.

The SES domain identity and its six mail records were created in the console and imported into the
application stack once, with a manual IMPORT change set
([plan, Part B](../../docs/superpowers/plans/2026-12-02-ses-domain-identity.md)). They carry
`DeletionPolicy: Retain`. The mail domain policy allows only reading and updating the identity, so a
change that would replace it fails, and the prepare script flags its removal.

## Previous deployment path (retired)

Earlier versions deployed from GitHub Actions through OIDC, using CDK's default bootstrap. On
2026-12-01, the production account removed `PortfolioGithubOidcStack`, the default `CDKToolkit`
stack (whose execution role had `AdministratorAccess`) and its staging bucket, and the GitHub
`AWS_*` deploy secrets. `PortfolioStack` was then recreated through `PortfolioToolkit` at the signed
contact origin. For any other account still on that path, do the same: delete those stacks, delete
the GitHub OIDC provider if nothing else uses it, and confirm no IAM role trusts it for this
repository.

## Prepare, freeze and execute

- Install the standalone CDK CLI at the exact version pinned in `infra/package.json`. Fetch that
  package from your trusted registry, verify its integrity against the `aws-cdk` entry in
  `pnpm-lock.yaml`, and disable lifecycle scripts. Set `PORTFOLIO_CDK_CLI` to the absolute
  `bin/cdk` entry point. Use `pnpm release:prepare` in the prepare session. It runs CDK against a
  verified temporary copy of the release. On an update, CDK first deletes its earlier change sets,
  which the prepare role allows. See the [release checklist](../../README.md#aws-releases).
- Record the prepared change-set ARN and verified artifact digest. Finish all preparation and
  have the toolkit administrator set `FreezeAssets=true`. Wait for the toolkit update, then run
  `pnpm release:verify <release-directory> <commit> <run-id> <assembly-sha256> <change-set-arn>`
  in a read-only administrator session. [It](../../scripts/verify-release-assets.mjs) exits nonzero
  unless the bucket policy holds the unconditional deny for all principals on the resolved release
  bucket, the change-set template equals the reviewed template, every Lambda code, layer and
  BucketDeployment source it reads is in the release manifest, and every frozen object has the
  SHA-256 of its release file. The GitHub build zips directory assets into the fingerprinted
  release, so the publisher uploads those exact archives. Don't execute after a failure.
- Review the entire change set from the execute session. Approve any managed SES identity removal
  or replacement explicitly. Apply only the reviewed ARN. Wait for the application stack and run
  the smoke checks before the toolkit administrator reopens publication for the next release.
- Handle `UPDATE_ROLLBACK_FAILED` with the separate AWS recovery operator. Review the failed
  rollback operation, repair the scoped permission if necessary, and continue the rollback.
  Restore the intended execution role after any use of a recovery execution role.
