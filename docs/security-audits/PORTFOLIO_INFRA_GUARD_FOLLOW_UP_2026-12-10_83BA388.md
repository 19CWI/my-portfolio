# Infrastructure change-set guard follow-up

Reviewed December 10, 2026 on `feat/infra-guard` at `83ba388e65ce27fb8a60f21e16482ba093ec941f`. This review covers the two commits after `be7363c`, with 700 additions and 67 deletions across eight files. [Previous follow-up](PORTFOLIO_INFRA_GUARD_FOLLOW_UP_2026-12-10_BE7363C.md)

## Decision

**I1-02 and I1-03 are resolved for I1 and the current Portfolio stack template. I1 is ready to push.** No new blockers were identified. The hosted plan-to-execute handoff remains an I4 acceptance check because this branch does not contain `cd-infra.yml`.

| Finding | Disposition |
| --- | --- |
| I1-01 · Masked ARN handoff | Script-level fix stands. I4 must prove the reference arrives intact with account masking enabled and that both verification and execution address the same change set. |
| I1-02 · Dynamic guarded rows | Resolved. Stability is checked against a resource-type-specific list and requires the expected change-source form and a source that keeps its identity. |
| I1-03 · Masked parameter equality | Resolved for the current template. The verifier requires an unconditional direct parameter reference and excludes modifications without details. The recorded probe confirms attribution for the existing IAM policy. |
| I1-04 and I1-05 · Prepare status and lifecycle flags | Prior dispositions stand. Neither follow-up commit changes the prepare outcome rules or the component lifecycle classification. |

## I1-02 · Guard evidence

The exception now depends on the source resource type and the documented value returned by its reference or attribute. A source without a change row must exist in the verified template. Conflicting types and mismatched change-source forms leave the row subject to the guard. A provider-defined custom resource attribute falls outside the list. The prepare path passes the verified assembly's template to the classifier, and the offline CLI's template argument is optional. [Type and dependency checks](../../scripts/prepare-release.mjs#L87) · [Assembly template handoff](../../scripts/prepare-release.mjs#L397) · [Negative cases](../../scripts/prepare-release.test.mjs#L129) · [CloudFormation change source categories](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChangeDetail.html) · [Lambda alias return values](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-alias.html) · [CloudFront distribution return values](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cloudfront-distribution.html)

The recorded alias-era probe has 12 rows. The offline guard flags the IAM policy and the replacement of the SNS alarm subscription, classifies nine rows as re-evaluations, and leaves the remaining contact Lambda modification unguarded. The regression test confirms the Lambda flag is true and the site-edge flag is false. This probe exercises the chain shapes observed in an email change with the live alias. The separate recorded contact-code fixture still provides the code-change case. [Sanitized probe](../../scripts/fixtures/change-set-owner-email-probe.json) · [Guard regression](../../scripts/prepare-release.test.mjs#L563)

## I1-03 · Parameter evidence

The verifier now walks plain property paths and accepts only a direct `Ref` on an unconditional resource. A `Modify` row with empty or absent details cannot serve as evidence. Both contact addresses already have direct references in the stack's SES policy conditions, and these infrastructure definitions are unchanged across the branch. [Verifier rules](../../scripts/verify-release-assets.mjs#L116) · [SES policy paths](../../infra/test/portfolio-stack.test.ts#L247) · [Negative cases](../../scripts/verify-release-assets.test.mjs#L492)

The fixture records `Static ParameterReference OwnerEmail` on the policy document, the Lambda environment, and the subscription endpoint. The verifier regression rejects it by parameter name and accepts the specifically named operator override. The probe used the previous template and varied `OwnerEmail` only. It establishes attribution for that update shape. A future release that rewires a witness should check the direct reference in the deployed template as well as in the proposed template or treat the value as unverified. [Probe record](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2761) · [Verifier regression](../../scripts/verify-release-assets.test.mjs#L536) · [Live template API](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_GetTemplate.html)

## Verification

- All **355 tooling tests passed** with Node 26.14.0. Oxlint with `--deny-warnings`, Prettier `--check .`, and `git diff --check be7363c..83ba388` passed.
- The offline CLI returned exit 1 for G1, H1, and the email probe. It returned exit 0 for the contact-code and H4 fixtures.
- The evidence for AWS behavior is the sanitized probe checked into `83ba388` and its recorded provenance. This follow-up used local verification. The hosted GitHub Actions handoff, including reconstruction of the exact ARN in the execute job, remains for I4. [I4 handoff contract](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2955)
