# Infrastructure change-set guard differential review

Reviewed December 10, 2026 on `feat/infra-guard`. The comparison is the local `origin/main` merge base `24cfeef3164bdffeba8021979ac0c07a0400278c` through `72b5d8650d767c8720c7795c77646da94f611a62`.

## Decision

**Conditional approval.** Resolve the three medium findings before I4 can execute production change sets. The hidden-parameter finding also applies to the existing operator verifier. The branch implements the preparation and verification scripts. The planned `cd-infra.yml` and its deployment-state checks are still pending.

| Severity | Count |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 3 |
| Low | 2 |

Overall risk is medium. The review covered 10 of 10 changed files, identified five groups of coverage gaps, and found one widened trust boundary in the prepare CLI. No changed function exceeds five direct production call sites. The existing role split, asset freeze, template verification, and planned production reviewer limit the consequences of the guard findings.

## Findings

### I1-01 · Medium · The masked ARN cannot be passed as a job output

**Evidence.** `ab90fd8` adds the raw AWS change-set ARN to the plan's step output at [prepare-release.mjs:218–224](../../scripts/prepare-release.mjs#L218). Decision 17 requires the account ID to be masked in each deployment job. I4 calls the separate execute job with the plan's exact ARN, and the verifier requires a full ARN for the expected account and region. [Decision 17](../superpowers/plans/2026-12-02-publication-and-cicd.md#L84) · [I4 handoff](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2868) · [Verifier argument check](../../scripts/verify-release-assets.mjs#L289)

**Impact.** If I4 promotes this step output to the plan job output as specified, GitHub drops the ARN because it contains the masked account ID. The independent `has-changes=true` output can still reach execute. A real change would then reach the approval and verification path with the required identifier missing. This is a pre-integration blocker established from the output contract and GitHub's documented behavior. It does not require unusual AWS state or a privileged user. [GitHub Actions job outputs](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idoutputs)

**Remediation.** Carry the original ARN inside the encrypted, run-bound plan record already contemplated by Decision 17, or carry the validated change-set name and unique ID separately and reconstruct the full ARN inside the execute job from its trusted account and region. Use the same immutable identifier for verify and execute. Keep account masking enabled. Cover the plan-to-execute handoff on GitHub Actions, including a missing handoff value.

### I1-02 · Medium · Dynamic evaluation can suppress required guard review

**Evidence.** `ab90fd8` exempts a `Modify` row with exclusively dynamic `ResourceAttribute` details before checking resource type or conditional replacement. This is the exact rule in the I1 plan. CloudFormation uses `Dynamic` when a value is unresolved at plan time. A property that requires recreation and is evaluated dynamically can produce `Replacement: Conditional`. The contact-code fixture assigns `RequiresRecreation: Never` to both conditional Lambda permission rows, so it leaves the documented recreation case untested. The branch test explicitly expects a conditional permission with dynamic-only details to pass. [Guard classifier](../../scripts/prepare-release.mjs#L85) · [Permission test](../../scripts/prepare-release.test.mjs#L79) · [Fixture](../../scripts/fixtures/change-set-contact-code.json#L87) · [CloudFormation replacement semantics](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChange.html#API_ResourceChange_Contents) · [CloudFormation change details](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChangeDetail.html)

**Impact.** A dependent permission, policy, SES identity, or other conditionally replaced resource can change during execution even when its row contains only dynamic details. If no other row triggers the guard, I4 would send the plan to ordinary `prod` review without the explicit guarded-change dispatch. The stack's CloudFront invocation grants depend on resource references and protect the contact origin. A changed grant can interrupt origin access or alter the effective permission. The reviewed branch contains no new infrastructure template, and the report makes no claim that the recorded contact-code change actually replaced a permission. [CloudFront invocation grants](../../infra/lib/portfolio-stack.ts#L114) · [Lambda permission semantics](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-permission.html)

**Remediation.** Require guarded review for conditional replacement and unresolved changes to guarded resource types. Keep any noise exception specific to known dependent properties and require evidence that the source attribute stays stable for the proposed update. Limit the CDK metadata exception to conditional replacement, as the plan describes. Test both an unresolved recreation and a genuine no-effect re-evaluation using an actual sanitized alias-era response when available.

### I1-03 · Medium · Masked parameters are reported as unchanged without equality evidence

**Evidence.** `72b5d86` compares visible inputs and requires the change-set parameter names to match the reviewed template. For a masked value, `checkParameters` reports `unchanged (hidden)` whenever it finds no matching `ParameterReference` detail. AWS documents those details for resource modifications. Documented add and remove rows can have empty details even when the added resources reference parameters. The repository's probe used previous values with an unchanged template, and the fixture supplies the exact event the verifier expects when an email changes. Neither establishes that every changed email will produce such an event. The SES conditions also depend on the two creation flags, while the addresses feed the identities, the Lambda environment and its SES permissions. [Parameter comparator](../../scripts/verify-release-assets.mjs#L119) · [Existing email test](../../scripts/verify-release-assets.test.mjs#L194) · [Probe](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2677) · [Contact parameters and identities](../../infra/lib/constructs/contact-service.ts#L71) · [Lambda and SES consumers](../../infra/lib/constructs/contact-service.ts#L139) · [CloudFormation add and remove example](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets-samples.html#using-cfn-updating-stacks-changesets-samples-add-remove)

**Impact.** When a release adds or replaces parameter consumers and CloudFormation provides no attributable modification detail, the verifier can attest to an unchanged email without observing its value or the create request. The current verified template has multiple consumers, and a routine update can produce a usable reference detail. The gap arises when the available rows cannot establish equality. The affected path is the manual verifier now and the planned verifier later. An unintended owner change can affect recipient selection and alarm delivery, while a sender change can disrupt SES delivery. The frozen asset and template checks cannot distinguish parameter values. The prepare and execute roles and the reviewer gate still apply. [Alarm subscription](../../infra/lib/constructs/operational-alarms.ts#L55) · [Frozen release verification](../../scripts/verify-release-assets.mjs#L183)

**Remediation.** Treat absent evidence as unverified. Bind parameter preservation to the trusted preparation request and the exact change-set ID, or use an independently authorized comparison that keeps the raw email values out of GitHub and its logs. Keep `ParameterReference` useful as a rejection signal. Test a masked input alongside add and remove rows, an incomplete parameter response, and the unchanged-value path. The publication review's M-01 is partially addressed. Visible values and key sets are checked. The equality assertion for masked values remains open. [Prior M-01](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2612)

### I1-04 · Low · A missing plan can be reported as a successful no-op

In `ab90fd8`, a `ChangeSetNotFound` error from the post-CDK describe exits successfully with `has-changes=false`, even without a positive empty-change-set result. A missing set can also result from deletion during concurrent preparation or operator cleanup. The prepare role can delete change sets. Under I4, the result skips the execute job, and the final job treats the stack as current when the plan reports nothing to execute. A legitimate security update can therefore be reported as unnecessary. The current tests cover no-change detection through helpers and leave the CDK-to-CloudFormation handoff uncovered. [Prepare control flow](../../scripts/prepare-release.mjs#L311) · [Prepare role](../../infra/bootstrap/toolkit.mjs#L107) · [I4 completion check](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2917) · [AWS error semantics](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeChangeSet.html#API_DescribeChangeSet_Errors)

Require an explicit, scoped no-change signal from CDK or a CloudFormation empty-set failure reason. Fail on unexplained absence or other errors. Require `ExecutionStatus=AVAILABLE` before reporting a prepared set as executable. Add a CLI contract test for an ordinary empty plan, disappearance after successful preparation, and an unavailable set.

### I1-05 · Low · Add and remove rows leave downstream deployment flags unset

`ab90fd8` requires a `Static` detail for the site-edge flag and requires a static `Modify` for the Lambda flag. CloudFormation add and remove rows typically have no details. An added or removed CSP response policy or SPA rewrite can change what clients receive without setting `site-edge-changed`. The same issue affects the Lambda flag when an approved update changes the logical resource's lifecycle. I4 uses these flags and the pre-execute pending state to select downstream jobs. Its final check can detect incompatible live state after execution, but the run can skip the follow-up deployment that would have reconciled it. The current layout uses fixed names and logical IDs, which limits the cases. [Component flag filters](../../scripts/prepare-release.mjs#L131) · [I4 chaining and final check](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2904) · [CloudFormation change rows](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChange.html)

Classify lifecycle changes for the actual CSP policy, SPA rewrite, and contact function explicitly, or derive chaining from post-execute state. Cover a relevant add and remove with no details and an unrelated resource that should leave the flags clear.

## Baseline and trust boundaries

Before the branch, GitHub's manual release workflow built a strict synth and published an encrypted assembly without AWS credentials. The operator prepare CLI refused GitHub Actions, checked the dedicated AWS prepare role, verified the source assembly and its temporary copy, and provided four explicit SES-related parameters. The execute operator reviewed a specific change-set ARN after freezing the asset bucket and verifying the template and asset bytes. The current IAM definitions retain different prepare and execute roles. GitHub role trust keys on the repository, workflow, branch and environment through the OIDC subject. The prepare script's workflow-ref check is a local context check. [Release workflow](../../.github/workflows/deploy.yml) · [Assembly verifier](../../scripts/release-assembly.mjs#L204) · [Operator procedure](../../README.md#releasing) · [IAM and role separation](../../infra/bootstrap/toolkit.mjs#L30)

```mermaid
flowchart LR
  A[Reviewed assembly and digest] --> P[Prepare role and CDK]
  P --> C[CloudFormation change set]
  C --> G[Plan classification]
  G -. Planned handoff .-> R[Production reviewer]
  C --> V[Frozen release verifier]
  F[Frozen asset bucket and live stack] --> V
  R -. Planned execute job .-> V
  V --> E[Execute role]
```

The invariants traced were exact target and artifact binding, separation of preparation and execution, immutability of reviewed asset bytes, explicit review of guarded actions, and preservation of parameter values. The branch preserves the digest, role, template and freeze checks and adds stack-name validation. Matching bytes and stack name do not establish what CloudFormation will resolve at execution. The scripts rely on the AWS response and the workflow to preserve the reviewed change-set identity.

## Change inventory

Both commits are dated December 10, 2026. `ab90fd8` adds pipeline preparation and classification. `72b5d86` adds parameter verification and its operator documentation. The range adds 1,493 lines and removes 57 across 10 files.

| Changed file | Lines added | Lines removed | Review risk and dependency |
| --- | ---: | ---: | --- |
| `scripts/prepare-release.mjs` | 237 | 47 | High · operator path and planned pipeline, plus offline guard CLI |
| `scripts/verify-release-assets.mjs` | 118 | 5 | High · operator verification and planned execute gate |
| `scripts/prepare-release.test.mjs` | 273 | 0 | Low · guard rules, pipeline helpers and offline CLI |
| `scripts/verify-release-assets.test.mjs` | 131 | 4 | Low · frozen release fixtures and parameter tests |
| `scripts/fixtures/change-set-contact-code.json` | 235 | 0 | Low · 11 rows, pre-alias contact-code shape, eight dynamic-only |
| `scripts/fixtures/change-set-g1-removals.json` | 234 | 0 | Low · 15 rows, seven removals and one direct bucket policy change |
| `scripts/fixtures/change-set-h1-alias.json` | 108 | 0 | Low · nine rows, six Lambda permission additions or removals |
| `scripts/fixtures/change-set-h4-cutover.json` | 111 | 0 | Low · five rows, four alias record re-evaluations |
| `README.md` | 8 | 0 | Low · operator parameter review instructions |
| `docs/superpowers/plans/2026-12-02-publication-and-cicd.md` | 38 | 1 | Low · I1 implementation record and evidence for the pending I4 contract |

## Test coverage and blast radius

All **331 tooling tests passed** with Node 26.14.0 using `node --test scripts/*.test.mjs infra/bootstrap/policy.test.mjs`. A targeted 50-test coverage run measured 63.82% line coverage for the full prepare module and 70.24% for the full verifier module. Those figures include pre-existing code. The AWS-backed prepare path and verifier CLI/AWS adapter were unexecuted in the coverage run. The four fixture files were reviewed as data, including which details were observed versus reconstructed. [Fixture provenance](../superpowers/plans/2026-12-02-publication-and-cicd.md#L2698)

| Coverage gap | Existing evidence | Missing evidence |
| --- | --- | --- |
| Dynamic guarded resource updates | Static guard triggers and an expected-clean conditional permission fixture | AWS-consistent recreation conditions and the current alias-era permission shape |
| Masked parameter assurance | Synthetic changed-email case with a `ParameterReference` | Result for masked values with missing or ambiguous attribution |
| Cross-job change-set identity | Unit test of the emitted ARN | GitHub job output transfer with account masking in force |
| Prepare outcomes and availability | No-change predicates and the offline guard CLI | End-to-end child-process result handling and executable status |
| Component lifecycle changes | Static site changes and dynamic noise | Add/remove rows and the I4 chaining behavior |

Counts below use direct production call sites in the reviewed tree. CLI entry points count as one, tests are excluded, and planned workflow callers are shown separately. All counted surfaces are low fan-out. Their blast radius includes production infrastructure because of the downstream permissions and sequencing.

| Surface | Direct call sites | Reach |
| --- | ---: | --- |
| `prepareContext` and `cdkPrepareArgs` | 1 each | One AWS-backed prepare CLI path with operator and pipeline modes |
| `guardChangeSet` | 2 | Pipeline outputs and saved-change-set CLI. I4 plans to use its result at the guarded dispatch gate |
| `noChanges` and `pipelineOutputs` | 2 each | Normal completion and no-op/error handling in prepare |
| `siteEdgeChanged` and `lambdaChanged` | 1 each | One pipeline output producer and two planned downstream component jobs collectively |
| `verifyFrozenRelease`, `checkParameters` and `allowedParameterChanges` | 1 each | One verifier CLI. README documents its operator use and I4 plans one execute-job caller |

## History, recommendations and scope

- `4273b17` introduced the security remediation that kept prepare operator-only and required the dedicated role. `ab90fd8` deliberately relaxes the GitHub refusal for the planned main-branch workflow. Git blame confirmed the original refusal and the unchanged role check. The AWS OIDC trust remains the authorization boundary.
- `468fe6d` added frozen-object verification, and `85c3be7` tied frozen objects to bytes packaged in the reviewed build. `72b5d86` augments those checks. Its masked equality inference is new and reopens the unresolved portion of the publication review's M-01.
- Before enabling I4, carry the exact identifier through the masked job boundary, handle unresolved guarded rows conservatively, and establish independent evidence for protected parameter preservation. Close the no-op and lifecycle gaps in the I4 acceptance tests. Reuse the prior role and asset tests alongside the workflow contract tests.
- The review used a surgical pass over a tree of 249 tracked files, with deep inspection of both changed release scripts and their dependencies and a file-by-file read of the remaining diff. Evidence includes baseline reads, Git history and blame, direct call-site counts, AWS and GitHub documentation, and existing local tests. `git diff --check 24cfeef..72b5d86` passed.
- Confidence is high in the local code paths and the documented platform contracts. Confidence in the exact production shapes is moderate. The 2026-12-10 parameter probe was taken from the plan, and only the H4 fixture's detail provenance comes from a direct query recorded there. Production AWS state, hosted-runner behavior, and eventual I4 wiring were outside the verified scope.

## References

- [Publication and CI/CD differential review](PORTFOLIO_PUBLICATION_CICD_DIFFERENTIAL_REVIEW_2026-12-08.md)
- [Publication and CI/CD follow-up](PORTFOLIO_PUBLICATION_CICD_FOLLOW_UP_2026-12-08.md)
- [CloudFormation DescribeChangeSet](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeChangeSet.html)
- [CloudFormation template parameter syntax](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/parameters-section-structure.html)
