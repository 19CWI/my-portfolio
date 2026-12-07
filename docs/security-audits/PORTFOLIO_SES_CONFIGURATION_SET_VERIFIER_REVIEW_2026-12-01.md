# SES release verifier review

Commit IDs updated after the 2026-12 history purge; the findings are unchanged.

December 1, 2026 · `c179478` → `7a8c74c` · [Prior follow-up](PORTFOLIO_SES_CONFIGURATION_SET_FOLLOW_UP_2026-12-01.md)

| Finding | Disposition |
| --- | --- |
| M-01 · Release asset integrity | The verifier closes the previous reference, freeze, and download gaps. Verification of ZIP assets still needs a change before production execution. |
| L-01 · Toolkit configuration-set scope | Closed. The exact ARN remains in place. |
| L-02 · Lambda update and rollback availability | Runtime risk remains accepted. The plan now describes the timing accurately and searches for the startup error. B4 needs to resolve the function before querying its logs. |
| L-03 · Old configuration-set cleanup | Closed for this rollout. |

## M-01 · The ZIP comparison leaves deployment-relevant differences unchecked

**Medium, with high confidence in the source behavior.** Frozen file assets are compared byte for byte. For directory assets, `readZip` constructs a map of names and decompressed payloads and `sameFiles` compares only that map. The verifier skips file attributes and CRC checks and treats the local and central headers independently. A ZIP with the same payloads can therefore pass verification with different deployment-relevant metadata or invalid archive records. File permissions matter to Lambda, so a successful verification can still precede an unreadable deployment package or a function that cannot load its code. The relevant prerequisite is the ability to publish a ZIP before the freeze. AWS handling of specific malformed archives remains unverified. [ZIP reader and comparison](../../scripts/verify-release-assets.mjs#L108) · [ZIP format specification](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT) · [Lambda package permissions](https://docs.aws.amazon.com/lambda/latest/dg/troubleshooting-deployment.html)

Package directory assets once in the reviewed build, include the resulting archives or their SHA-256 digests in the fingerprinted release, and compare the frozen objects against that evidence. Ensure the publisher uploads those exact archives. This makes verification independent of archive extraction behavior. If packaging must remain at publication time, use a maintained archive validator and verify the ZIP structure and deployment-relevant attributes alongside entries and contents. Exercise the verification with the archive format the pinned CDK publisher actually emits. [Asset verification and digest check](../../scripts/verify-release-assets.mjs#L168) · [Release fingerprinting](../../scripts/release-assembly.mjs#L26)

## L-02 · Initialize the Lambda lookup before the rollback query

B4 now searches for the right startup error. Its query uses `$fn` before the plan directs the operator to resolve it in B5. Run the function lookup in B4 or move it into a shared setup step, with the target Region explicit for the nested Lambda call. The accepted risk remains a failed invocation before storage during a code and configuration mismatch. [Rollback query](../superpowers/plans/2026-12-01-ses-configuration-set.md#L295) · [Function lookup](../../README.md#L249)

## Verification

All 34 tool tests passed. The uncached serial repository check passed all 10 Turbo tasks using the CI fixture environment. On a local CDK synthesis, all six extracted references matched the manifest, representing five referenced objects and one additional template object for six manifest objects total. The verifier's test suite uses fixture templates and archives. Live change-set, S3, and Lambda behavior remain unverified.
