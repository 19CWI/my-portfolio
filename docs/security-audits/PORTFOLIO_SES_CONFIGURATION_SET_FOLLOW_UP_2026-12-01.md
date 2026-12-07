# SES configuration set review follow-up

Commit IDs updated after the 2026-12 history purge; the findings are unchanged.

December 1, 2026 · `eaeaeec` → `c179478` · [Original review](PORTFOLIO_SES_CONFIGURATION_SET_DIFFERENTIAL_REVIEW_2026-12-01.md)

**Correct the asset verification in B3b before production execution.** The plan now requires the freeze. Its commands still allow an operator to proceed without verifying every object the reviewed change set will use. The SES changes for L-01 and L-03 close those findings. The remaining Lambda availability risk is reasonable to accept for this rollout with an accurate rollback note and log query.

| Finding | Disposition | Remaining work |
| --- | --- | --- |
| M-01 · Mutable release assets | Partially remediated in `c179478` | Make the reference and download checks stop on failure. Verify the exact freeze deny and the actual asset locations. |
| L-01 · Toolkit configuration-set scope | Closed in `40eee0d` | The execution grant and workload boundary use the exact set name. The sender and recipient conditions remain in place. |
| L-02 · Lambda update and rollback availability | Runtime risk accepted | Fix the log filter and qualify the statements about update order and duration. |
| L-03 · Old configuration-set cleanup | Closed for this rollout in `c179478` | B6 defers detachment and deletion to a separate change with a sender inventory. |

## M-01 · The required freeze needs a reliable verification step

- **Match actual asset locations.** B3b searches for strings that look like content-addressed keys. It discards the bucket and resource property and reports success even when it recognizes zero references. Unexpected keys only produce a diagnostic on stdout. Confirm the retrieved change-set template matches the reviewed assembly, then validate the actual bucket and key pairs against the release manifest. Cover Lambda code, Lambda layer content, and the paired source buckets and keys for site deployment. Treat missing or unrecognized references and mismatches as errors. [B3b template check](../superpowers/plans/2026-12-01-ses-configuration-set.md#L289) · [Release manifest validation](../../scripts/release-assembly.mjs#L111) · [CloudFormation Lambda code properties](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html#cfn-lambda-function-code)
- **Stop on download and comparison errors.** The loop uses the same output path for every object and continues after `get-object` fails. A failed fetch can leave the preceding file available for comparison. Both mismatch branches print a message and exit successfully. Use a fresh temporary target, check that the download succeeded before comparing, and return a failure for any missing object, unpacking error, or mismatch. Make this a prerequisite for executing the recorded ARN. [B3b download loop](../superpowers/plans/2026-12-01-ses-configuration-set.md#L298)
- **Verify the deny applies to the intended bucket.** B3b prints the action names from every deny statement. Check that the live policy contains the expected unconditional deny for all principals on the actual release bucket's objects. Resolve and validate the account or bucket in the operator shell first. `release:prepare` can read the account from `.env` without exporting it to the shell that runs B3b. [B3b freeze check](../superpowers/plans/2026-12-01-ses-configuration-set.md#L270) · [Toolkit deny](../../infra/bootstrap/toolkit.mjs#L105) · [Prepare configuration](../../scripts/prepare-release.mjs#L89)

Use the corrected verification procedure in both sets of release instructions. Exercise it against a synthesized validation assembly with known matching assets and verify that a missing reference, a failed download, and a mismatch each return nonzero. [Root release instructions](../../README.md#L216)

## L-02 · Accept the runtime risk and correct the rollback instructions

The application requires the configuration set at startup. A mismatched invocation will fail before the archive write and can surface an error to the visitor. Leaving this risk accepted is proportionate for the portfolio form. AWS documents separate sequential calls for configuration and code and warns that invocations can occur in between. The reference gives no duration bound or explicit forward and rollback ordering guarantee. Describe a possible transient failure, including during rollback, and retain the mandatory environment variable. [Config](../../backend/apps/contact/src/contact.config.ts#L33) · [Lambda bootstrap](../../backend/libs/common/src/bootstrap.ts#L44) · [Frontend error handling](../../frontend/src/components/contact/ContactForm.tsx#L59) · [AWS Lambda update behavior](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html)

B4 directs the operator to the B5 query to find the startup error. Its filter only matches `Stored message` and `notification failed`. Add `Missing required environment variable: SES_CONFIGURATION_SET` to that filter or give B4 a separate rollback query. [B4 and B5](../superpowers/plans/2026-12-01-ses-configuration-set.md#L315)

## Verification

Reviewed both follow-up commits, the generated IAM policy assertions, the CDK assembly shape, and the deployment instructions. A loopback fixture confirmed the installed AWS CLI returns a parsed object for a JSON CloudFormation template with the documented query. No live change set, asset bucket, or SES account was queried.

`pnpm check` passed with the repository's CI fixture variables. A fresh parallel run exceeded the infrastructure suite's 10-second setup timeout. The uncached serial rerun passed all 10 Turbo tasks and all 24 tool tests.
