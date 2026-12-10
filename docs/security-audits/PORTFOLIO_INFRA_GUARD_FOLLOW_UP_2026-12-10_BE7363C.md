# Infrastructure change-set guard follow-up

Reviewed December 10, 2026 on `feat/infra-guard` at `be7363ca0dc92aa21bbd5cef9119045c2a1d6904`, compared with the original review head `72b5d86`. The follow-up covers eight changed files, with 794 additions and 139 deletions including the checked-in original review. [Original differential review](PORTFOLIO_INFRA_GUARD_DIFFERENTIAL_REVIEW_2026-12-10_72B5D86.md)

## Decision

**Keep I1-02 and I1-03 open before enabling I4 in production.** The revision narrows both cases and adds meaningful regression coverage. Two assumptions still prevent the controls from establishing what they report. No new high or critical findings were identified.

| Finding | Disposition |
| --- | --- |
| I1-01 · Medium · Masked ARN handoff | Resolved in the script contract. The plan outputs the change-set name and unique ID without the account ID, and the verifier reconstructs the ARN from its configured target. I4 still needs to prove the hosted runner carries that reference and that verify and execute use the same ARN. |
| I1-02 · Medium · Unresolved changes skip guarded review | Partially resolved. The guard now checks replacement state and follows dependencies. Its stability rules still apply to all resource types. |
| I1-03 · Medium · Hidden parameters reported unchanged | Partially resolved. Add-only and resource-level conditional consumers now fail closed. The verifier can still count a property expression that does not use the parameter at execution. |
| I1-04 · Low · Missing plan reported as a no-op | Resolved for unexplained absence and the ordinary unavailable-set path. The script captures both CDK streams and requires `CREATE_COMPLETE` and `AVAILABLE` for a prepared set. |
| I1-05 · Low · Lifecycle rows leave follow-up flags unset | Resolved for adds, removes and definite replacement. The Lambda check now targets the contact function. Conditional replacements and dynamic-only modifications still rely on I4's state checks. |

## I1-02 · Medium · Attribute stability needs the source resource type

The dependency walk in [prepare-release.mjs:85–128](../../scripts/prepare-release.mjs#L85) accepts five attribute names globally. It also accepts a bare cause as a physical ID and treats a source absent from the change rows as unchanged without checking it against the reviewed stack template. The filters for definite and conditional replacement and the revised CDK metadata rule work as intended. The unresolved assumption is that keeping a physical resource also keeps any of the five named attributes.

CloudFormation defines `Fn::GetAtt` values by resource type. For custom resources, the provider can return different data attributes on update while returning the same physical ID. An attribute named `Id` can therefore change without a corresponding replacement. AWS also documents `Ref` return values by type and represents resource references separately from resource attributes in change details. The current guard has no type evidence when it exempts a guarded dependent row. The unit test at [prepare-release.test.mjs:99–112](../../scripts/prepare-release.test.mjs#L99) exercises the intended Lambda ARN case, including a source with no row, but does not establish the same rule for other resource types. [Custom resource update and data contract](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/crpg-ref.html) · [CloudFormation Ref return values](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/intrinsic-function-reference-ref.html) · [CloudFormation change source categories](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChangeDetail.html)

The four checked-in fixtures retain their expected verdicts. This finding concerns the general exemption in future templates. When a changing attribute feeds a permission or conditionally replaced resource and no other row trips the guard, I4 can omit the explicit guarded dispatch. The planned `prod` approval still applies.

Keep the contact-code noise exception using the reviewed template to validate the source logical ID, resource type and documented stable attribute. Require the same evidence at each hop. Leave unrecognized references subject to the existing guard rules. Update the earlier I1 interface description, which still says all dynamic-only rows qualify regardless of type. [I1 interface in the plan](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2626)

## I1-03 · Medium · A template reference can be present without affecting the resource

[verify-release-assets.mjs:110–131](../../scripts/verify-release-assets.mjs#L110) searches all property values for a matching `Ref` or `Fn::Sub` placeholder. It skips a resource with a top-level `Condition`, but still searches both branches of a property-level `Fn::If`. CloudFormation evaluates only the selected branch. An `Fn::Sub` variable map can also supply the placeholder's value independently of the parameter. In either case, a resource can satisfy the code's test while its effective properties are independent of the hidden value. Its row can legitimately be absent when the value changes. [CloudFormation condition functions](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/intrinsic-function-reference-conditions.html#intrinsic-function-reference-conditions-if) · [CloudFormation substitution rules](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/intrinsic-function-reference-sub.html)

The implementation also accepts any `Modify` row as a witness. CloudFormation marks both `Details` and `CausingEntity` optional, and the new test treats a `Modify` row without details as evidence of equality. That can turn a lack of attribution into an assertion that the emails match. The stack currently has direct references in the contact Lambda and SES policy, so the conditional-property case is a gap in the verifier's general rule. The recorded probe still covers unchanged values only. [Parameter status logic](../../scripts/verify-release-assets.mjs#L145) · [Modify witness test](../../scripts/verify-release-assets.test.mjs#L420) · [Contact Lambda and SES references](../../infra/lib/constructs/contact-service.ts#L139) · [CloudFormation resource change contract](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChange.html) · [CloudFormation detail contract](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChangeDetail.html)

The verifier should use trusted, change-set-bound evidence that the prepare request preserved hidden values, or require independently verified equality in a context allowed to read them. If the resource evidence is retained, qualify only known effective property paths whose evaluation and before/after behavior are established. Treat optional or incomplete details as unverified when they are the only evidence. Keep the fail-closed operator override and parameter-name-only reporting.

## Covered fixes and remaining integration checks

- **Handoff.** [prepare-release.mjs:294–329](../../scripts/prepare-release.mjs#L294) emits the reference and [verify-release-assets.mjs:330–364](../../scripts/verify-release-assets.mjs#L330) validates and resolves it. The I4 acceptance test should confirm the account remains masked in logs and the resolved ARN remains identical between verification and execution.
- **Prepare outcome.** [prepare-release.mjs:243–286](../../scripts/prepare-release.mjs#L243) and [prepare-release.mjs:407–475](../../scripts/prepare-release.mjs#L407) cover the fixed paths. The installed CDK CLI `2.1149.0` contains the two recognized phrases. The helper checks the output text ahead of a successfully described set's status. During I4 integration, verify that only the exact stack result yields a no-op and that a described executable set, unexpected subprocess error or conflicting evidence cannot produce a clean no-op.
- **Follow-up flags.** [prepare-release.mjs:167–202](../../scripts/prepare-release.mjs#L167) covers lifecycle rows without details and limits the backend handoff to the contact function. Exercise the planned completion checks for dynamic or conditional component changes that these flags do not classify.

## Verification

- All **348 tooling tests passed** on Node 26.14.0 using `node --test scripts/*.test.mjs infra/bootstrap/policy.test.mjs`. Oxlint with `--deny-warnings`, Prettier `--check .`, and the commit-range whitespace check passed.
- Ran the offline guard CLI against each recorded fixture. G1 and H1 returned exit 1. Contact-code and H4 returned exit 0. The contact-code fixture preserves its documented reconstructed provenance.
- Reviewed the commit's script, test, fixture and documentation changes. The remaining medium findings are based on the committed code and documented CloudFormation contracts. Live AWS behavior, GitHub Actions job output transfer and the future I4 wiring were outside the verified scope.
