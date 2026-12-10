# Contact live alias differential review follow-up

Review date **2026-12-09**. Reviewed `2f5f65551c684a1ba223cd8fba0d4f3e6c8e4849..76d545dc54fd4a4cf1ff2b2e276ff4eb71c7f71a` on `feat/contact-live-alias` in the `publication-cicd` worktree. Also compared the amended H1 template with `origin/main` at `49345d7141843e810265b7b9a9d9a9238510982b`. [Original H1 review](PORTFOLIO_CONTACT_LIVE_ALIAS_DIFFERENTIAL_REVIEW_2026-12-09.md)

## Disposition

**H1 PR ready for review.** The committed `function` stage keeps CloudFront on its existing origin and closes both original findings for this release. The later H4 cutover has one remaining medium-severity verification gap. Complete the live change-set review for H1 and strengthen H4's precondition before routing to `live`.

| Finding | Status at `76d545d` | Evidence |
| --- | --- | --- |
| H1-01 · High · Origin and grants switched together | Resolved for staged rollout | H1 leaves the entire distribution resource and the active Lambda URL identical to the baseline. H4 changes only the contact origin domain. |
| H1-02 · Medium · Deployment could leave a hotfix behind `live` | Resolved for H1 | The committed stage routes traffic to the unqualified URL, which serves `$LATEST`. H4 requires a verified backend promotion. |
| H1-FU-01 · Medium · H4 checks code hash alone | Open before H4 | Matching code hashes can coexist with different versioned Lambda configuration. |

## H1-FU-01 · H4 can accept outdated Lambda configuration

**Severity** Medium. **Confidence** High in the check's coverage. **Scope** The one contact alias and its one production route after H4. Introduced in the runbook by `2caf1f5` and carried into H4's precondition in `76d545d`.

H4 requires a successful H3 promotion and matching `CodeSha256` values for `live` and `$LATEST`. A subsequent configuration-only release can change the active function's environment or other versioned settings while preserving both code hashes. That satisfies the written gate even though H4 would move traffic to the older snapshot. The origin-only H4 change set and continuity probe verify routing and handler reachability. They do not establish that the alias has the current settings. [Release read-back](../../README.md#L321) · [H4 precondition](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2285) · [AWS Lambda version configuration](https://docs.aws.amazon.com/lambda/latest/dg/configuration-versions.html)

For example, after a successful H3 promotion, a configuration-only release can rotate the owner address. Stage `function` immediately serves the new configuration. A subsequent H4 cutover can restore the alias's old `OWNER_EMAIL` while both code hashes still match. If the toolkit's SES recipient boundary has already moved to the new address, notifications from the older configuration fail. The empty-body probe still exercises validation and can continue returning `400`. [Contact environment](../../infra/lib/constructs/contact-service.ts#L140) · [Recipient restriction](../../infra/bootstrap/toolkit.mjs#L234) · [Notification delivery](../../backend/apps/contact/src/contact.service.ts#L50) · [Continuity probe](../../README.md#L510)

**Remediation before H4.** Verify that the actual alias target matches the approved release in both code and relevant versioned configuration immediately before cutover. Reuse the configuration comparison already specified for backend version selection. Repeat the same verification after promotion of a configuration-only fix, and cover the same-hash/different-configuration case. H1 can proceed with the checked-in `function` stage while this gate is implemented. [Existing code-and-configuration requirement](../superpowers/plans/2026-12-02-publication-and-cicd.md#L171)

## Independently verified template transitions

The synthesis used the same local app build outputs for baseline, H1, and the two future stage values. The H4 and H5 settings were synthesized from a temporary archive of `76d545d` with only `portfolio.contactOrigin` varied. Each comparison used the full resource definitions.

| Transition | Observed changes |
| --- | --- |
| Baseline → H1 `function` | Adds the version, alias, alias URL and two pairs of explicitly named grants. Removes the two generated grants, modifies `CDKMetadata` and adds `ContactFunctionName`. The distribution and active URL are identical to baseline. |
| H1 → H4 `alias-with-fallback` | The only resource change is the distribution's contact origin domain. Both URLs and both pairs of grants are identical. |
| H4 → H5 `alias` | Removes the unqualified URL and its two grants. The distribution, `live` URL and alias grants are identical. `CDKMetadata` changes. |

The new active-function grants have the same actions, CloudFront service principal, exact distribution `SourceArn` and invocation conditions as the baseline grants. The function target is now obtained from `GetAtt Function.Arn` directly. Both new alias grants target the alias ARN. The distribution continues to use OAC in every stage. AWS documents removal of old resources during update cleanup. The actual H1 change set and the overlap between old and new active-function grants still need operator verification in AWS. [Stage selector](../../infra/lib/portfolio-stack.ts#L48) · [Explicit grants](../../infra/lib/portfolio-stack.ts#L99) · [CloudFormation update monitoring](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-monitor-stack.html)

Treat CDK metadata as incidental in the H4 change-set checklist. H4 currently lists `CDKMetadata` among the exact rows, but it was identical in the fixture templates for that transition. The distribution origin domain is the required service-resource change. A distribution replacement or any Lambda URL or permission change should still stop H4. [H4 change-set checklist](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2297)

## Scope and verification

`2caf1f5` adds the staged URL and IAM grant design. `76d545d` records the rollout and the original review. Reviewed nine changed paths, with 519 additions and 89 deletions in the follow-up range. The production configuration has one stage parser and one origin consumer. Its permission changes affect one CloudFront distribution and one public contact route. Git blame traces the OAC wiring to `99acc525` and the distinct per-URL grants to `2caf1f5`. The follow-up adds no toolkit permissions.

| Check | Result |
| --- | --- |
| Infra Vitest | 114 passed across eight files. |
| Tool and bootstrap tests | 260 passed. |
| Fixture synthesis and full resource comparison | Baseline, H1, H4 and H5 synthesized. All transition assertions passed. |
| Lint and infrastructure typecheck | Passed with installed tools. |
| Git diff whitespace check | Passed. |

Production AWS state, stack-event ordering and behavior at CloudFront edges remain unverified. The H3 backend workflow is future work in this branch. For H1, the expected live change set adds the staged resources and leaves the distribution out of the change set. For H4, verify the alias target and permissions before cutover and run the continuity probe through propagation.
