# SES and email follow-ups security review

Follow-up for the [original differential review](PORTFOLIO_SES_EMAIL_FOLLOWUPS_DIFFERENTIAL_REVIEW_2026-12-11_AFA053A.md). Reviewed on 2026-12-11 against worktree head `df0966c9ccbdce4d46609820dc11c2b0ec55dc52` and the local PR branch heads below.

## Disposition

| Finding | Status | Verification |
| --- | --- | --- |
| SES-01 · Staged rollout | Addressed in local branch structure | Each PR branch descends from `origin/main` at `2724fd9`. Their 14 changed paths are disjoint, and every file blob matches the aggregate worktree. The three merge gates still need operator evidence. |
| SES-02 · Persistent apex TXT authority | Partially addressed | Step W covers a successful SPF rollout. It needs an already-absent outcome and a safe cleanup path for a drill stopped after B1. B2 now reports the zone comparison without the ID, but its comparison needs explicit input validation. |
| SES-03 · Certificate token discovery | Addressed in the runbook | The bootstrap administrator can obtain the tokens before the stack requests its certificate. ACM documents that its validation records are specific to the domain and AWS account and support same-name replacement. [ACM DNS validation](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html). |
| SES-04 · DNS values in Git history | Addressed in the runbook | The preflight and D1 now direct the operator to retain TXT values in the private snapshot and record the comparison result. [Snapshot handling](../superpowers/plans/2026-12-11-ses-email-followups.md#L180), [D1](../superpowers/plans/2026-12-11-ses-email-followups.md#L548). |

**Recommendation** Correct the two remaining SES-02 runbook details before B1. Treat the finding as closed operationally once the deployed policy confirms the apex TXT grant is absent.

## Remaining SES-02 work

### Step W needs outcomes for an absent grant and a stopped rollout

When Task 0.2 selects the early marker-only path, PR 1 omits the apex grant and B1 has no mail-domain policy change. W still calls for exactly one managed-policy modification. In this case absence is already the desired outcome and there is no policy modification to review. Verify that absence and mark W complete without a toolkit write. The late marker-only path also points to W immediately after the replacement A′ snapshot check, while the W section calls for a green I4 `complete` and a reopened toolkit. Use one timing rule. [Early marker-only path](../superpowers/plans/2026-12-11-ses-email-followups.md#L241), [late fallback](../superpowers/plans/2026-12-11-ses-email-followups.md#L249), [step W](../superpowers/plans/2026-12-11-ses-email-followups.md#L274).

The grant is attached when B1 executes and stays attached until the W toolkit update succeeds. If B2 stops on a guard trip, the rollout is abandoned or rollback requires operator recovery, a green I4 completion may never arrive. Add a cleanup branch for any stopped rollout after B1. Cancel or resolve pending executions, wait for the stack and any rollback to settle, and reopen the toolkit before revoking the grant. Record the removal or verified absence as part of closing the rollout. Keep the grant available while CloudFormation may still need to delete a newly created record during rollback. [B1 toolkit update](../superpowers/plans/2026-12-11-ses-email-followups.md#L397), [B2 stop conditions](../superpowers/plans/2026-12-11-ses-email-followups.md#L451), [CloudFormation deletion policy](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html).

### The B2 zone comparison needs to fail closed on missing input

Task 0.2 reads a shell variable, while B2 relies on it being exported to Node. A shell-only value therefore blocks an otherwise matching template. Conversely, equality can report `match` if both the environment variable and the proposed record's `HostedZoneId` are absent. CDK also strips a leading `/hostedzone/` from the configured ID. Pass the preflight value explicitly to the summary, normalize it to the synthesized form, and require both IDs to be present before printing `match`. Keep the ID out of shared output. [Task 0.2](../superpowers/plans/2026-12-11-ses-email-followups.md#L157), [B2 summary](../superpowers/plans/2026-12-11-ses-email-followups.md#L436), [stack zone normalization](../../infra/lib/portfolio-stack.ts#L67).

## Branch and verification notes

| PR | Branch | Head | Changed files |
| --- | --- | --- | ---: |
| 0 | `docs/ses-email-followups` | `08627a6` | 3 |
| 1 | `feat/toolkit-mail-dns` | `54b3357` | 5 |
| 2 | `feat/apex-spf` | `252d14d` | 6 |

PR 0 still needs D0, which adds the root README to its diff. Recheck the branch set after that change. PR 1 remains gated on Task 0.2, and PR 2 remains gated on B1 and the case-2 merge point. In the reviewed PR 2 history, `0bf6c48` is the marker-only commit for R. [Plan merge gates](../superpowers/plans/2026-12-11-ses-email-followups.md#L208), [revert instructions](../superpowers/plans/2026-12-11-ses-email-followups.md#L506).

The bootstrap policy suite passed all 79 tests. Prettier passed for the changed docs. The original audit has three intentional Markdown hard breaks that Git flags as trailing whitespace in PR 0. That is a formatting issue in the original review artifact. The two amended runbook files passed the whitespace check. The runtime code and tests are identical to the original reviewed aggregate head. The full pinned `pnpm check` was not rerun in this follow-up. No live cloud state, remote PR status or operator evidence was verified.

The certificate discovery flow is sound for same-account requests. The shell example can be made copyable by assigning and quoting the actual domain names. The angle-bracket placeholders are shell redirection syntax if pasted verbatim. For a new SAN, the request should use the exact new name instead of assuming it is `www`. [Certificate discovery runbook](../../infra/bootstrap/README.md#L167).
