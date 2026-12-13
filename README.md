# Portfolio

A professional portfolio SPA and its serverless backend and infrastructure, all in one pnpm + [Turborepo](https://turborepo.dev) monorepo.

```
frontend/         React 19 + Vite + Tailwind v4 + React Router — static SPA on S3 + CloudFront
backend/          NestJS 12 microservices — each app is compiled by SWC and bundled into its own Lambda
infra/            AWS CDK — private S3 + CloudFront + WAF + Lambda + SES
terraform/        Terraform — the Cloudflare objects (Web Analytics site; the proxy is #22)
packages/shared/  Schemas/types shared by frontend and backend (contact form)
assets/           Local media (gitignored) synced to s3://<site-bucket>/assets/
scripts/          Repo scripts (asset sync, release packaging and preparation)
docs/             Security audits and implementation plans
```

See [ROADMAP.md](ROADMAP.md) for what is built and what's next.

## Architecture

```
                         ┌──────────────── CloudFront (HTTPS only) ────────────────┐
 browser ── https ──▶    │ /*         → S3 (OAC) + SPA rewrite function → index.html│
                         │ /static/*  → S3 (OAC)  hashed bundles, immutable         │
                         │ /assets/*  → S3 (OAC)  images, résumé PDF                │
                         │ /api/*     → WAF + signed Lambda origin (no cache)     │
                         └──────────────────────────────────────┬───────────────────┘
                                                                │
                                         POST /api/contact ──▶ Lambda (NestJS, Node 26, arm64)
                                                                ├─▶ S3 messages bucket (private, versioned)
                                                                └─▶ SES → email to owner
```

- The site bucket is **never public**: Block Public Access is on, and only the CloudFront
  distribution can read it, via Origin Access Control. It's SSL-only, encrypted and versioned.
- Each contact message is stored as its own JSON object, `messages/YYYY/MM/<timestamp>-<id>.json`.
  Concurrent writes can't conflict, and no database is needed.
- The browser sends a same-origin `POST /api/contact` with a SHA-256 digest of the exact JSON body.
  CloudFront signs the origin request to the IAM-authenticated function URL of the contact
  function's `live` alias ([Contact origin](#contact-origin)). AWS WAF applies
  a per-IP limit before the aggregate API limit.
- Successful submissions show an on-page confirmation. The notification goes to the owner and uses
  the visitor's address as Reply-To.
- Every behavior uses the site's response headers policy: the managed security headers plus a
  Content-Security-Policy derived from the build at synth time, enforced
  ([Security headers and CSP](#security-headers-and-csp)).
- CloudFront access logs (standard logging v2) go to a private bucket that expires them after 30
  days. They keep no IP address, user agent, cookie, referrer or query string
  ([Access logs and analytics](#access-logs-and-analytics)).
- Production builds embed Cloudflare Web Analytics' beacon script on every page except Contact.
  There's no analytics database or server on our side, and the site isn't proxied through
  Cloudflare.

## Prerequisites

- Node 26 (`nvm use`), pnpm 11 (`npm install -g pnpm@11`: Node 25+ no longer bundles Corepack)
- AWS CLI v2. Releases use the two operator roles described in [AWS releases](#aws-releases).
  Toolkit changes and `assets:sync` need an IAM administrator. Don't use the account root user: it
  can't assume IAM roles.

## Development

```sh
pnpm install
pnpm dev          # Vite on :5173, contact service on 127.0.0.1:3000 (Vite proxies /api)
```

When run locally, the contact service **logs** emails and messages instead of calling AWS.
Set `MESSAGES_BUCKET` and `OWNER_EMAIL` to opt in to real AWS calls. The contact service listens
on `127.0.0.1` in both modes.
Put media in `assets/` (for example `assets/resume.pdf` or `assets/images/headshot.jpg`); in dev they're served at `/assets/...`.
Run photos and screenshots through `pnpm assets:prepare <input> <output>` first: it strips metadata and caps the size.

| Command                                         | What it does                                                                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build`                                    | Builds `frontend/dist` and `backend/dist/apps/*/main.js` (Turbo, cached)                                                                                            |
| `pnpm test` / `pnpm typecheck`                  | All tests (Vitest everywhere) / type checks with TS 7 (Turbo, cached)                                                                                               |
| `pnpm synth`                                    | Strict synth to `infra/cdk.out` (the release input); needs `HOSTED_ZONE_ID` when a domain is configured                                                             |
| `pnpm synth:check`                              | Check-only synth to `infra/cdk.check.out`: fixture zone and account, marked so releases refuse it                                                                   |
| `pnpm check`                                    | Everything CI runs: lint, format check, typecheck, test, build, synth via `synth:check`: fixture zone and account, output `infra/cdk.check.out`; releases refuse it |
| `pnpm lint` / `pnpm format`                     | oxlint / Prettier across the repo                                                                                                                                   |
| `pnpm release:prepare …`                        | Verifies a downloaded assembly, publishes assets, and prepares a change set                                                                                         |
| `pnpm assets:sync`                              | Uploads approved media and generated variants to S3 `/assets/`, invalidates CloudFront                                                                              |
| `pnpm assets:prepare <in> <out>`                | Orients, caps at 2400 px and strips metadata from an image for `assets/`                                                                                            |
| `pnpm --filter @portfolio/backend invoke:local` | Invokes the built Lambda bundle with a synthetic event                                                                                                              |

Turbo caches task results in `.turbo/` (gitignored), so a repeat `pnpm check` with no changes finishes in
well under a second. Turbo runs in strict environment mode: any environment variable a task needs must be
listed in [turbo.json](turbo.json) (`env` if it affects the output, `passThroughEnv` otherwise).

### Environment variables

Copy [.env.example](.env.example) to `.env` at the repo root (gitignored) to customize development.
The frontend, CDK app, backend dev server, and media script read this file. Shell values take precedence.
AWS profiles and credentials belong in the shell or AWS configuration.

| Variable                  | What it does                                                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_SITE_URL`           | Public origin for canonical links and the sitemap, for example `https://example.com`.                                                                                      |
| `VITE_ASSETS_BASE_URL`    | Base URL for media, defaulting to `/assets`. Point it at a deployed site to use its media during development.                                                              |
| `VITE_CF_ANALYTICS_TOKEN` | Cloudflare Web Analytics site token (public). Builds with it embed the beacon tag. Leave it empty locally; the release workflow passes it to production builds only.       |
| `PREVIEW_CSP`             | Sent as `Content-Security-Policy` by `pnpm --filter @portfolio/frontend preview`, for the local enforcing preview ([Security headers and CSP](#security-headers-and-csp)). |
| `PORT`                    | Local contact service port (default `3000`). Update the Vite `/api` proxy if you change it.                                                                                |
| `SITE_NAME`               | Name used in local email subjects and bodies (default `Portfolio`). The deployed service takes `siteName` from CDK context.                                                |
| `OWNER_EMAIL`             | Local notification recipient. Required when `MESSAGES_BUCKET` is set.                                                                                                      |
| `SENDER_EMAIL`            | Local notification sender. Defaults to the owner when using AWS.                                                                                                           |
| `MESSAGES_BUCKET`         | Opts local development into real S3 and SES calls using the `MessagesBucketName` stack output.                                                                             |
| `SES_CONFIGURATION_SET`   | Optional SES configuration set for local AWS sends, for example `PortfolioStack-contact-mail`. The deployed Lambda requires it, and the stack sets it.                     |
| `PORTFOLIO_STACK`         | Stack whose outputs identify the site bucket and distribution for media publishing (default `PortfolioStack`).                                                             |

### Prerendering & SEO

`pnpm build` prerenders every content route to static HTML (`dist/about/index.html`, …) with a Vite SSR
build of [entry-server.tsx](frontend/src/entry-server.tsx) and [scripts/prerender.mjs](frontend/scripts/prerender.mjs).
The client then hydrates that HTML. In production, the CloudFront Function serves those files for their clean URLs,
redirects `/` to `/about` (301), and sends other paths to the SPA shell. Its route list comes from `frontend/dist` when CDK synthesizes.

Set `VITE_SITE_URL` (e.g. `https://example.com`) at build time to emit canonical links, absolute `og:url`,
`sitemap.xml` and a `Sitemap:` line in robots.txt. Leave it unset until there is a domain.

### Editing content

Everything shown on the site lives in typed files under [frontend/src/content/](frontend/src/content/).
Navigation entries and section anchors come from [pages.ts](frontend/src/content/pages.ts).
Media paths are relative to `/assets/`.

**Images.** List only the source image (`images/headshot.jpg`). `pnpm assets:sync` generates AVIF and
WebP variants at 480, 960, 1600 and 2400 px plus a 960 px fallback in the source's own format (for a
WebP source, the 960 px WebP variant is the fallback) (`images/headshot.w480.avif`, …)
in its staging directory at publish time, from the shared naming in
[imageVariants.ts](frontend/src/lib/imageVariants.ts). Variants are never stored in `assets/` or git.
Components render them through `<picture>` with a `sizes` value that matches the image's rendered
width. In dev, a variant URL serves the original. Only `.jpg`, `.jpeg`, `.png`, `.webp`, `.avif`,
`.gif`, `.svg` and `.pdf` files can be published; export other images (`.jfif`, `.heic`, `.tiff`, …)
as JPEG or PNG. Images must be metadata-free (no EXIF, XMP, IPTC or PNG text chunks). The sync reads
every listed file, SVGs included, and refuses any that decodes as an image and carries these,
whatever its extension; `pnpm assets:prepare` fixes them. An SVG must be readable (a `viewBox` or a
width and height). The site-wide social card is
`site.shareImage` (`images/share.jpg`, 1200×630); its tags need `VITE_SITE_URL`.

### Adding a microservice

1. Add `backend/apps/<name>/` (copy the `contact` layout). The build picks up every directory in
   `backend/apps/` and emits `backend/dist/apps/<name>/main.js`.
2. Export `handler = createLambdaHandler(<Name>Module)` from its `main.ts`.
3. In `infra/`, add a construct for it and configure its CloudFront behavior, signed origin and allowed requests.
4. Run it locally with `pnpm --filter @portfolio/backend exec node scripts/dev.mjs <name>`.

## AWS releases

Production runs as `PortfolioStack` in `us-east-1`, deployed through the custom `PortfolioToolkit`
bootstrap stack ([operator setup](infra/bootstrap/README.md)). Changes reach production through
per-component pipelines from `main` first:

- [Frontend CD](#frontend-cd) publishes the site.
- [Backend CD](#backend-cd) publishes the contact function and promotes it to `live`.
- [Infra CD](#infra-cd) releases the stack, then chains the two deploys when they're needed.
- [Cloudflare Terraform](#cloudflare-terraform) manages the Cloudflare objects.

Each pipeline job assumes its own AWS role through GitHub OIDC. A role trusts exactly one
environment and workflow on `main`, so GitHub stores no AWS credentials: each job gets a
short-lived session. Every production write waits for a reviewer in `prod` or `cloudflare`.
Infra pipeline releases keep the asset freeze: approve `execute` only after freezing, and reopen
after the job. Pull requests targeting `main` run CI, with no credentials.

The [operator release](#releasing) is the fallback, and the path for toolkit-sensitive changes:
stack parameters, SES identities, change sets the pipeline guard refuses (removals, replacements,
IAM) and the contact origin stages. Both paths build the same fingerprinted release from `main`,
with the Lambda code already zipped, so the fingerprint covers the exact archive AWS receives. In
the operator release, the **prepare** role publishes its assets and creates a CloudFormation change
set on your workstation, and a separate **execute** role reviews and applies it. The stack doesn't
upload the site; frontend CD does.

### One-time workstation setup

1. **Administrator profile.** Sign in as an IAM administrator, not the account root user, which
   can't assume IAM roles: `aws login --profile admin`. Check it with
   `aws sts get-caller-identity --profile admin`. The ARN must end in `:user/<name>` or an
   assumed role.
2. **Operator profiles.** Add these to `~/.aws/config`. They chain from `admin` through the operator
   roles that `PortfolioToolkit` trusts. Add `mfa_serial = <device ARN>` to the first two if the
   operator roles require MFA.

   ```ini
   [profile portfolio-preparer]
   role_arn = arn:aws:iam::<account-id>:role/portfolio-preparer
   source_profile = admin
   region = us-east-1

   [profile portfolio-executor]
   role_arn = arn:aws:iam::<account-id>:role/portfolio-executor
   source_profile = admin
   region = us-east-1

   [profile portfolio-prepare]
   role_arn = arn:aws:iam::<account-id>:role/portfolio-portfolio-prepare-us-east-1
   source_profile = portfolio-preparer
   region = us-east-1

   [profile portfolio-execute]
   role_arn = arn:aws:iam::<account-id>:role/portfolio-portfolio-execute-us-east-1
   source_profile = portfolio-executor
   region = us-east-1
   ```

   Check both with `aws sts get-caller-identity --profile portfolio-prepare` (and
   `portfolio-execute`).

3. **Pinned CDK CLI.** Preparation refuses any CLI other than the version pinned in
   `infra/package.json`. Fetch it outside the workspace into a new or empty directory:

   ```sh
   node scripts/fetch-cdk-cli.mjs ~/portfolio-cdk-cli   # prints the path for PORTFOLIO_CDK_CLI
   ```

   The script runs `npm pack aws-cdk@2.1149.0 --ignore-scripts`, hashes the downloaded
   `aws-cdk-2.1149.0.tgz` and accepts it only if the sha512 equals the `pnpm-lock.yaml` entry. It
   extracts the tarball only after that check and after confirming that every member is under
   `package/`. No install scripts run.

4. **Root `.env`.** `pnpm release:prepare` and `pnpm assets:sync` read it. Shell values take
   precedence. Keep AWS credentials out of it.

   | Variable                                                  | Value                                                                                                                     |
   | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
   | `PORTFOLIO_AWS_ACCOUNT`                                   | `aws sts get-caller-identity --profile admin --query Account --output text`                                               |
   | `PORTFOLIO_CDK_CLI`                                       | Absolute path to `package/bin/cdk` from step 3                                                                            |
   | `OWNER_EMAIL`, `SENDER_EMAIL`                             | Must match the toolkit's `OwnerEmail` and `SenderEmail` parameters. `SENDER_EMAIL` is an address on the custom domain     |
   | `CREATE_OWNER_SES_IDENTITY`, `CREATE_SENDER_SES_IDENTITY` | `false`: the owner email identity stays outside the stack, and the sender is verified through the stack's domain identity |
   | `PORTFOLIO_VALIDATION`                                    | `false` (`true` targets the validation stack)                                                                             |
   | `MESSAGES_BUCKET`                                         | Leave empty, or `pnpm dev` sends real email using `OWNER_EMAIL`                                                           |

Every workflow job that reads a value is tied to an environment, and every environment accepts
only `main`. No environment holds an AWS credential: jobs exchange their OIDC token for their role.
The only credential GitHub stores is the read-only Cloudflare API token, in the two Cloudflare
environments. The other secrets are the account IDs, kept secret so that logs mask them, and the
age identity that `cd-infra` decrypts its own release with. The build jobs (the release build and
the CD builds) use `prod-build`, which has no reviewer. The read-only plan jobs use `prod-plan`
(`cd-infra`) and `cloudflare-plan` (`terraform`), which have none either. Every production write
uses `prod` or `cloudflare`, which require one. The repository level holds no secrets, and callers
pass secrets by name, never with `inherit`.

- **`prod-build`:** the secret `PORTFOLIO_AWS_ACCOUNT` (GitHub masks secrets in logs, not
  variables, and the account ID is never shown publicly) and the variables `HOSTED_ZONE_ID`,
  `VITE_SITE_URL`, `VITE_CF_ANALYTICS_TOKEN`, `PORTFOLIO_RELEASE_AGE_RECIPIENT` (the owner's
  age public key, for operator releases) and `PORTFOLIO_PIPELINE_AGE_RECIPIENT` (`cd-infra`'s own
  age public key, which must differ from the owner's). Check with `gh secret list --env prod-build` and
  `gh variable list --env prod-build`. For validation releases, also set the secret
  `PORTFOLIO_VALIDATION_AWS_ACCOUNT` there. `PORTFOLIO_BOOTSTRAP_QUALIFIER` is optional and
  defaults to `portfolio`.
- **`prod-plan`:** the secrets `PORTFOLIO_AWS_ACCOUNT` and `PORTFOLIO_PIPELINE_AGE_IDENTITY`,
  for `cd-infra`'s plan.
- **`prod`:** the secret `PORTFOLIO_AWS_ACCOUNT`, for the deploy roles' ARNs, and
  `PORTFOLIO_PIPELINE_AGE_IDENTITY`, for `cd-infra`'s execute.
- **`cloudflare-plan` and `cloudflare`:** the secrets `CLOUDFLARE_API_TOKEN`,
  `CLOUDFLARE_ACCOUNT_ID` and `PORTFOLIO_AWS_ACCOUNT`, for `terraform`
  ([Cloudflare Terraform](#cloudflare-terraform)).

The pipeline key is a separate age key pair, made for `cd-infra` alone: `age-keygen` prints the
public key for `PORTFOLIO_PIPELINE_AGE_RECIPIENT`, and its `AGE-SECRET-KEY-…` line is the secret.
Keep no copy of it outside the two environments. The owner's identity never goes into GitHub: it
opens operator releases only, and a pipeline release is encrypted to the pipeline key alone.

### Releasing

A release changes the stack: the CDN, its headers and CSP, the viewer function's routes and the
contact service. It doesn't upload the site; [frontend CD](#frontend-cd) does. Which contact code
visitors reach depends on the [contact origin stage](#contact-origin). In the `function` stage,
a release changes it directly. From `alias-with-fallback` on, CloudFront invokes the `live`
alias, and a release changes only the function's unpublished `$LATEST`. Then contact code reaches
visitors only through backend CD, and step 4 shows whether `live` serves the released code.

Pages request the AVIF/WebP variants that `pnpm assets:sync` generates, so run `pnpm assets:sync`
(from a checkout that has the variant-generating script) before releasing a frontend that uses
variants. Otherwise those images return 404. A sync is idempotent: rerunning it uploads only what's
missing or changed, which also completes a sync that stopped part-way.

1. **Build.** Run the release workflow from `main`. It has read-only repository permissions and
   runs `pnpm check`, then a strict `pnpm synth`, before packaging. The assembly holds the account
   ID, so the workflow uploads it only as `release.tar.age`, encrypted to
   `PORTFOLIO_RELEASE_AGE_RECIPIENT`. Decrypt it with the matching identity, kept outside the repo
   and backed up offline. [Release workflow](.github/workflows/deploy.yml)

   ```sh
   gh workflow run deploy.yml --ref main -f target=production -f expire-messages=true
   sleep 10   # let the new run register; check `gh run list --workflow deploy.yml` if unsure
   run_id=$(gh run list --workflow deploy.yml --limit 1 --json databaseId -q '.[0].databaseId')
   gh run watch "$run_id" --exit-status
   commit=$(gh run view "$run_id" --json headSha -q .headSha)
   assembly_sha256=$(gh run view "$run_id" --log | grep -o 'Assembly SHA-256: [a-f0-9]\{64\}' | head -1 | cut -d' ' -f3)
   release_dir=~/portfolio-releases/$run_id
   gh run download "$run_id" -n "portfolio-assembly-$commit" -D "$release_dir"
   age -d -i ~/portfolio-releases/release-age-identity.txt -o "$release_dir.tar" "$release_dir/release.tar.age"
   rm "$release_dir/release.tar.age"
   tar -xf "$release_dir.tar" -C "$release_dir"
   rm "$release_dir.tar"
   ```

2. **Prepare** with the prepare role. Review the commit and dependency changes first.

   ```sh
   AWS_PROFILE=portfolio-prepare pnpm release:prepare "$release_dir" "$commit" "$run_id" "$assembly_sha256"
   ```

   `AWS_PROFILE` scopes the role to this one command (the script only checks that the caller is the
   prepare role), whereas exported credentials (`aws configure export-credentials … --format env`)
   failed with `SignatureDoesNotMatch` on Windows with AWS CLI 2.34.9, even with carriage returns
   stripped.

   The script verifies the download, runs CDK against a verified temporary copy (the download stays
   byte-identical for retries), publishes the assets, and prints `Prepared change set: <arn>`. Save
   that ARN as `change_set_arn`. Exit code 2 means the change set would remove or replace an SES
   identity: stop and review.

3. **Freeze, verify, review and execute.** The Lambda asset is referenced by key
   without a version, so without the freeze the reviewed change set doesn't fix the bytes that get
   deployed ([freeze procedure](infra/bootstrap/README.md#prepare-freeze-and-execute)). After all
   preparation, the toolkit administrator sets `FreezeAssets=true`. Then verify the frozen release.
   It must print `Verified …` and exit 0; anything else means don't execute. With the execute role,
   look for `Remove` actions and `Replacement: True`, then execute only the recorded ARN. Reopen
   publication after step 4.

   ```sh
   AWS_PROFILE=admin pnpm release:verify "$release_dir" "$commit" "$run_id" "$assembly_sha256" "$change_set_arn"
   ```

   Verify also compares the change set's parameters with the live stack's, by name only, and
   prints one `Parameter <key> <status>` line each. Every one should read `unchanged`, or
   `unchanged (hidden, shown by <resource>.<property path>)` for the two `NoEcho` emails.
   `DescribeChangeSet` returns those as `****`, so verify needs evidence instead: an existing,
   unconditional resource uses the email directly at that path (a plain `Ref`, not inside `Fn::If`
   or `Fn::Sub`) and stays in place, so a changed email would have modified it with a
   `ParameterReference` detail, and there is none. Without such a resource the email is
   `unverified`. A change, an `unverified` email, or an added or removed parameter fails
   verification. To change a parameter on purpose, review the change, then name it for this one
   command, for example `PORTFOLIO_PARAMETER_CHANGES=CreateSenderSesIdentity`. The pipeline can
   never allow one.

   ```sh
   export AWS_PROFILE=portfolio-execute AWS_REGION=us-east-1
   aws cloudformation describe-change-set --change-set-name "$change_set_arn" --output table \
     --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]'
   aws cloudformation execute-change-set --change-set-name "$change_set_arn"
   aws cloudformation wait stack-update-complete --stack-name PortfolioStack
   unset AWS_PROFILE
   ```

   If the update fails, CloudFormation rolls back to the previous release. To find the cause, list
   the failed events, skipping the knock-on cancellations:

   ```sh
   aws cloudformation describe-stack-events --stack-name PortfolioStack --profile admin --output table \
     --query "StackEvents[?contains(ResourceStatus,'FAILED') && !contains(ResourceStatusReason,'cancelled')].[LogicalResourceId,ResourceStatusReason] | [0:10]"
   ```

4. **Verify.**

   ```sh
   curl -sL -o /dev/null -w '%{http_code} %{url_effective}\n' https://iwamototech.ca/   # 200 .../about
   out() { aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --output text \
     --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"; }
   fn=$(out ContactFunctionName)
   # The Lambda URL CloudFront calls in the current stage, read from the distribution itself.
   origin=$(aws cloudfront get-distribution-config --id "$(out DistributionId)" --profile admin --output text \
     --query "DistributionConfig.Origins.Items[?contains(DomainName,'.lambda-url.')].DomainName | [0]")
   curl -s -o /dev/null -w '%{http_code}\n' -X POST "https://$origin/api/contact" -d '{}'   # 403: origin is IAM-only
   # Which URL that is: "function" before the cutover, "alias" from alias-with-fallback on.
   alias_host=$(aws lambda get-function-url-config --function-name "$fn" --qualifier live --profile admin \
     --output text --query FunctionUrl | sed -E 's#^https://([^/]+)/?$#\1#')
   [ "$origin" = "$alias_host" ] && echo "origin: alias" || echo "origin: function"
   ```

   Before the cutover to `alias-with-fallback`, and after every release from then on, check that
   `live` serves what was released, both code and configuration. Before the cutover, `live` is
   unused and must still match, since the cutover would otherwise change served code. After it, a
   release that changed either leaves them different until backend CD promotes the result. A fix, including a security fix, isn't live until they match. The comparison uses
   the fields backend CD checks before promoting. It prints field names only, never values: the
   environment holds the email addresses.

   ```sh
   cfg() { aws lambda get-function-configuration --function-name "$fn" --profile admin --output json "$@"; }
   node.exe -e '
     const [live, latest] = process.argv.slice(1).map((json) => JSON.parse(json));
     // CodeSha256 plus CONFIG_FIELDS in scripts/backend-deploy.mjs: keep the two lists in step.
     const fields = ["CodeSha256", "Environment", "MemorySize", "Timeout", "Role", "Runtime", "Handler",
       "Architectures", "Layers", "LoggingConfig", "Description", "EphemeralStorage", "KMSKeyArn",
       "VpcConfig", "TracingConfig", "DeadLetterConfig", "FileSystemConfigs", "SnapStart",
       "PackageType", "ImageConfigResponse"];
     const value = (config, f) => JSON.stringify(config[f] ?? null);
     const differ = fields.filter((f) => value(live, f) !== value(latest, f));
     console.log(differ.length ? "live (version " + live.Version + ") differs in: " + differ.join(", ")
       : "live (version " + live.Version + ") matches $LATEST");
   ' "$(cfg --qualifier live)" "$(cfg)"
   ```

   Then send one message from the live contact form, or with `curl` including the body's SHA-256 in
   `x-amz-content-sha256`. Confirm the owner receives exactly one email. If it returns 5xx, read the
   Lambda log group named in `aws lambda get-function-configuration --function-name "$fn" --query LoggingConfig.LogGroup`.

5. **Publish media** when it changes. Only files listed in `assets/publish.json` are uploaded. It's a
   local, gitignored manifest, so create it on each workstation
   (`{ "files": ["images/headshot.jpg", "resume.pdf"] }`). Everything listed becomes public.
   Preview, then publish:

   ```sh
   AWS_PROFILE=admin pnpm assets:sync --dry-run
   AWS_PROFILE=admin pnpm assets:sync
   ```

   [Media publishing](assets/README.md)

### Frontend CD

[`cd-frontend`](.github/workflows/cd-frontend.yml) publishes the site to the site bucket.

- **Triggers.** It runs on a push to `main` that touches the frontend's build inputs or its deploy
  controls (the paths in `COMPONENT_PATHS.frontend`, `scripts/cd-freshness.mjs`). It also runs on a
  manual dispatch from `main`, and when `cd-infra` calls it after an infra release.
- **Approval.** The `build` job has no AWS access. The `deploy` job waits for approval of the `prod`
  environment, which accepts only `main`, then assumes `gh-frontend` through OIDC.
- **Order of checks.** The deploy skips when a newer frontend commit on `main` supersedes it; that
  commit's own run deploys. It skips only if a `cd-frontend` run exists for that commit or a later
  one; otherwise it fails and says to dispatch one. That covers a push that changes a file and then
  restores it, which starts no run. A chained run fails instead and asks for a re-plan. Before
  assuming the
  role, it checks:
  - the artifact's checksum;
  - every archive entry;
  - that the live `/about` response is 2xx and carries an enforcing CSP covering this build.

  Then it uploads in this order:
  1. a pending release record (`{ commit, digest, pending: true }`), so a deploy that stops
     part-way never leaves the previous build's record describing a mixed site. A first
     publication skips this step, because its retry needs the record still absent;
  2. hashed bundles;
  3. pages;
  4. an invalidation;
  5. pruning of old bundles, within `static/` only;
  6. last, the complete release record `_release/frontend.json`.

  Infra CD reads that record with `scripts/deploy-state.mjs` to decide whether the frontend is
  pending. A missing, pending or malformed record always counts as pending.

  It never writes or deletes `assets/` (that belongs to `pnpm assets:sync`).

- **Known coupling.** Some changes need an infra release first, because the stack carries the route
  table and the CSP: a new prerendered route, a changed inline script, or a beacon change. For those
  the run fails before uploading, with "dispatch cd-infra (it chains cd-frontend)". Dispatch
  `gh workflow run cd-infra.yml --ref main`: it releases the stack, then chains `cd-frontend`. If
  the change set needs an [operator release](#releasing), re-run the failed `cd-frontend` run after
  it.

Two steps stay with the operator:

- **Retiring a route.** The pipeline never prunes the bucket root. After the release without the
  route is live, delete that route's `index.html` with the admin profile and invalidate both URLs.
  Then check that neither still returns the retired page:

  ```sh
  route=old-route   # no leading or trailing slash
  out() { aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --output text \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"; }
  aws s3 rm "s3://$(out SiteBucketName)/$route/index.html" --profile admin
  id=$(aws cloudfront create-invalidation --distribution-id "$(out DistributionId)" --profile admin \
    --paths "/$route" "/$route/index.html" --query Invalidation.Id --output text)
  aws cloudfront wait invalidation-completed --distribution-id "$(out DistributionId)" --id "$id" --profile admin
  curl -s "https://iwamototech.ca/$route" | grep -o '<title>[^<]*'              # not the retired page's title
  curl -s "https://iwamototech.ca/$route/index.html" | grep -o '<title>[^<]*'
  ```

- **After creating or recovering the stack.** The bucket is empty and `/about` returns 403 or 404,
  so a normal run stops at the 2xx check.

  If the recovery replaced the site bucket or the distribution, the pipeline roles still name the old
  ones. Do these three steps before dispatching.

  1. **Re-point the toolkit.** Run the [toolkit update](infra/bootstrap/README.md#update-the-toolkit)
     with the new physical names as overrides. Drop whichever of the two didn't change. Then review
     and execute the change set as that section describes.

     ```sh
     out() { aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --output text \
       --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"; }
     aws cloudformation deploy --stack-name PortfolioToolkit --template-file "$TMPDIR/toolkit.json" \
       --capabilities CAPABILITY_NAMED_IAM --no-execute-changeset --profile admin --region us-east-1 \
       --parameter-overrides SiteBucketName="$(out SiteBucketName)" DistributionId="$(out DistributionId)"
     ```

  2. **Read both role policies back.** Both must name only the new bucket, and `gh-frontend` only
     the new distribution:

     ```sh
     for role in gh-frontend gh-infra-plan; do
       name=$(aws iam list-role-policies --role-name "portfolio-portfolio-$role" --profile admin --query 'PolicyNames[0]' --output text)
       aws iam get-role-policy --role-name "portfolio-portfolio-$role" --policy-name "$name" --profile admin \
         --query PolicyDocument --output json | sed -E 's/[0-9]{12}/<account>/g'
     done
     ```

     The loop runs `aws iam get-role-policy --role-name portfolio-portfolio-gh-frontend` and
     `aws iam get-role-policy --role-name portfolio-portfolio-gh-infra-plan`.

  3. **Confirm the name reaches the new distribution.** The site's Route 53 alias record is what
     `iwamototech.ca` resolves through, so its target must equal the new distribution's domain.
     Response headers such as `via` only show that some CloudFront distribution answered, not which
     one.

     ```sh
     aws cloudfront get-distribution --id "$(out DistributionId)" --profile admin \
       --query Distribution.DomainName --output text
     aws route53 list-resource-record-sets --hosted-zone-id "$HOSTED_ZONE_ID" --profile admin --output text \
       --query "ResourceRecordSets[?Name=='iwamototech.ca.' && Type=='A'].AliasTarget.DNSName"   # same, plus a trailing dot
     ```

  Then dispatch the first publication:

  ```sh
  gh workflow run cd-frontend.yml --ref main -f first-publication=true
  ```

  It still requires the enforcing CSP on that error response. It refuses once the bucket holds
  `about/index.html` (the probed page) or `_release/frontend.json`, so it can't bypass the 2xx check
  on a live site. If a run stops part-way before uploading `about/index.html`, retry the same way.
  Once it exists, a normal run (without the flag) finishes the job, but CloudFront may keep serving
  the cached error from the earlier probe for a short while, and both modes refuse until it expires.
  Wait until `curl -sI https://iwamototech.ca/about` returns 2xx with the enforcing
  `content-security-policy` header, then dispatch the normal run.

### Backend CD

[`cd-backend`](.github/workflows/cd-backend.yml) promotes the contact function through its `live`
alias, the one CloudFront calls ([contact origin](#contact-origin)).

- **Triggers.** It runs on a push to `main` that touches the backend's build inputs or its deploy
  controls (the paths in `COMPONENT_PATHS.backend`). It also runs on a manual dispatch from `main`,
  and when `cd-infra` calls it after an infra release.
- **Approval.** The `build` job has no AWS access. It builds `backend/dist/apps/contact`, the
  directory CDK packages, and tars and checksums it. The `deploy` job waits for approval of the
  `prod` environment, which accepts only `main`. It verifies and unpacks the archive, zips it
  deterministically, then assumes `gh-backend` through OIDC. A newer backend commit on `main`
  supersedes it, as in frontend CD.
- **Deploy.** [`scripts/backend-deploy.mjs`](scripts/backend-deploy.mjs) uploads to `$LATEST`,
  publishes a version and checks that it holds this build and `$LATEST`'s configuration. It
  invokes that version with an empty contact request, which must return the validation error, and
  only then moves `live`. The alias description records the commit and the version that served
  before. Every write is conditional on what it read, and nothing it prints contains a
  configuration value.
- **Preconditions.** It writes only when all of these hold:
  - the stack is in a completed state;
  - `ContactOrigin` is an alias stage;
  - the distribution is `Deployed`, and its only Lambda origin is `live`'s function URL.

  `gh-backend` reads the last two with `lambda:GetFunctionUrlConfig` and
  `cloudfront:GetDistribution`.

- **Rollback.** The summary prints the target. Dispatch it as:

  ```sh
  gh workflow run cd-backend.yml --ref main -f rollback-to=<n>
  ```

  It accepts only the version the last deploy recorded, which must still match `$LATEST`'s
  configuration and pass the smoke test (see _Backend rollback_ under
  [Contact origin](#contact-origin)). Anything else is a forward deploy of a revert commit.

- **After an infra release** that changed the function, Releasing step 4 shows `live` differing
  from `$LATEST` until this workflow promotes the result. `cd-infra` chains it; after an operator
  release, dispatch it: `gh workflow run cd-backend.yml --ref main`.
- **Claims.** Before assuming its role, the deploy job prints its OIDC claims (never the token) and
  stops unless a chained run comes from `cd-infra.yml` on `main` and a direct one from its own
  file ([`scripts/oidc-claims.mjs`](scripts/oidc-claims.mjs)). Frontend CD does the same.

### Infra CD

[`cd-infra`](.github/workflows/cd-infra.yml) releases the stack from `main` with the same
reviewed change set an operator release uses (Releasing steps 2–3). It runs on a push to `main`
under `infra/` (not `infra/bootstrap/`) and on a manual dispatch.

1. **`build`** runs the [release build](.github/workflows/release-build.yml), the one
   `deploy.yml` runs, with a one-day artifact.
2. **`plan`** (`prod-plan`, no reviewer) reads the deployment state with `gh-infra-plan`, then
   assumes the prepare role. It fetches the [pinned CDK CLI](scripts/fetch-cdk-cli.mjs), prepares
   the change set with the previous parameter values, and runs the guard. A tripped guard
   (removals, replacements, IAM or other guarded types) fails the job. To continue after
   reviewing it, dispatch `gh workflow run cd-infra.yml --ref main -f allow-guarded-changes=true`.
   With nothing to change, `execute` is skipped and no approval is asked for.
3. **Freeze, then approve.** `execute` waits for `prod`. Before approving, set
   `FreezeAssets=true` through the toolkit review flow and wait for `UPDATE_COMPLETE`:
   `node infra/bootstrap/freeze-assets.mjs true` (admin profile) runs it for this parameter-only
   update on the previous template, and refuses any other change
   ([freeze procedure](infra/bootstrap/README.md#prepare-freeze-and-execute)). The job refuses if
   a later commit touched the infra, frontend or backend inputs ("Superseded by …: re-plan from
   main"), verifies the frozen release and its parameters, then executes exactly that change set.
   Without the freeze it executes nothing.

   Before freezing, review the change set with
   `node scripts/review-change-set.mjs <name>/<uuid>` (the end of the plan job's
   `Prepared change set: …` line; execute profile). Once the change set checks out, it saves the
   plain change set, both templates and a provenance record together in a new directory under
   `~/portfolio-releases/change-sets/` (one per review, never overwritten). It prints the template
   diff paths, every row and detail, the replayed guard and the chain flags, with no values, ARNs
   or account ID. A failure prints only the operation and a category, and the details go to a
   private log under `_diagnostics/`. Share only the printed output.

4. **Chained deploys.** `backend` and `frontend` call [backend CD](#backend-cd) and
   [frontend CD](#frontend-cd) when the change set touched the function or the site edge, or when
   the live state still lacks this commit's component. Each waits for its own `prod` approval.
5. **Reopen** with `FreezeAssets=false` through the toolkit review flow
   (`node infra/bootstrap/freeze-assets.mjs false`) once the chained deploys finish. The run
   summary says so.
6. **`complete`** decides the release. It fails if the change set had changes and wasn't
   executed, or if [`deploy-state`](scripts/deploy-state.mjs) still finds a component pending
   ("Pending: …"). Then reopen if needed and dispatch `gh workflow run cd-infra.yml --ref main`:
   it deploys pending components even with an empty change set.

`execute`, both deploys and `complete` share the `prod-write` queue, so only one production
write runs at a time.

### Cloudflare Terraform

[`terraform`](.github/workflows/terraform.yml) manages the Cloudflare objects in
[`terraform/`](terraform/). It runs on a push to `main` under `terraform/` or its controls, and on
a manual dispatch. Pull requests get only CI's credential-free `fmt`, `validate` and `tflint`.

- **Layout:** `versions.tf` pins Terraform (`.terraform-version`) and the Cloudflare provider (the
  committed `.terraform.lock.hcl`) and declares the S3 backend. `providers.tf` and `variables.tf`
  take the token and account ID from the environment. `web-analytics.tf` holds the one managed
  object: the Web Analytics site behind the beacon, with automatic injection off. It was imported
  on 2026-12-10, and Terraform ignores its `host`, which Cloudflare's read API doesn't return.
- **State:** `cloudflare/terraform.tfstate` in the toolkit's `TerraformState` bucket (versioned,
  encrypted, SSL-only, retained), locked with an S3 lock file. Only the two Terraform roles and
  account administrators can read it, and it holds no credential.
- **Next:** #22 (the Cloudflare proxy, DNS and origin lock) builds on this. It decides on a
  write-capable token and how a sensitive value is bound into the plan digest.

1. **`plan`** (`cloudflare-plan`, no reviewer) plans with the read-only `gh-tf-plan` role and no
   state lock. [`terraform-plan.mjs`](scripts/terraform-plan.mjs) writes the address and action of
   each change to the run summary, never a value. It digests each change's prior and planned
   objects, unknown markers, import ID and move source, with sensitive values left out. Its guard
   fails the job on a resource type outside the allowed list, on any move, and on a write that
   involves a sensitive value, since the digest can't bind one. It also fails on any action other
   than create, update, delete or replace, such as a `forget` that drops a resource from state.
   A delete or replacement fails too, unless the run was dispatched with
   `gh workflow run terraform.yml --ref main -f allow-destroy=true`. To adopt an existing
   object, add its `import` block and `--import-only <address>` to both summaries in one commit,
   so the plan may only import it. Remove both once the import is applied. With nothing to
   change, `apply` is skipped and no approval is asked for.
2. **Approve** `cloudflare` after reading the plan summary. `apply` refuses if a later commit
   touched `terraform/` or its controls ("Superseded by …: re-plan from main"). It re-plans with
   the lock and `gh-tf-apply`, and applies only if the re-plan's digest equals the reviewed one.
   Otherwise it applies nothing: re-run the workflow to plan again. It checks for a later commit
   again just before applying.

Both environments hold the secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and
`PORTFOLIO_AWS_ACCOUNT`. The account ID is a secret, not a variable, so logs mask it where
Terraform prints it, such as a resource ID. No plan file or plan JSON leaves
the runner, and `TF_LOG` is never set.

### Toolkit changes and troubleshooting

Changes to [infra/bootstrap/](infra/bootstrap/) take effect only after an IAM administrator
redeploys `PortfolioToolkit` ([update the toolkit](infra/bootstrap/README.md#update-the-toolkit)).
Releases don't touch it.

| Symptom                                                                 | Meaning                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current credentials could not be used to assume ... Proceeding anyway` | Expected: the prepare session already is the role CDK tries to assume.                                                                                                                                                                                                                                                                 |
| `Bootstrap stack outdated` notice                                       | Check the deployed bootstrap version against the pinned CLI's standard template. After a toolkit update, allow for the CLI's notice cache. [Toolkit setup](infra/bootstrap/README.md#update-the-toolkit).                                                                                                                              |
| `cdk-portfolio-cfn-exec-role ... is not authorized to perform ...`      | Identify the denied action and resource. For alarm provisioning, review `portfolio-alarms-policy.json`. For the site headers policy and access log delivery, review `portfolio-site-edge-policy.json`. For other application resources, review `portfolio-execution-policy.json`. Test the scoped correction, then update the toolkit. |
| CloudFront or ACM ID denied during execution                            | Check the physical ID and review the toolkit steps for a replacement. [Replacing a CloudFront or ACM resource](infra/bootstrap/README.md#replacing-a-cloudfront-or-acm-resource).                                                                                                                                                      |
| `portfolio-portfolio-prepare-... is not authorized to perform ...`      | The prepare role lacks a permission. Add it to `toolkit.mjs` with a test, then update the toolkit.                                                                                                                                                                                                                                     |
| `Release assembly digest does not match`                                | The download differs from the build. Download the artifact again; never edit it.                                                                                                                                                                                                                                                       |
| Stack in `ROLLBACK_COMPLETE` after a failed first create                | Delete it with the admin profile before preparing again.                                                                                                                                                                                                                                                                               |
| `UPDATE_ROLLBACK_FAILED`                                                | See [operator setup](infra/bootstrap/README.md#prepare-freeze-and-execute): fix the denied rollback action, then continue the rollback.                                                                                                                                                                                                |

The `validation` target builds an isolated rehearsal assembly. It uses the `portval` qualifier and
`PORTFOLIO_VALIDATION_AWS_ACCOUNT`, and has no production DNS records.

### Contact origin

CloudFront serves the contact API through an IAM-authenticated Lambda function URL. Its origin
access control signs requests, and AWS WAF rate-limits requests to the contact API.

`portfolio.contactOrigin` in [infra/cdk.json](infra/cdk.json) sets which URL CloudFront calls.
Each stage is a one-line PR and a release. No stage moves the origin in the same update that
creates the URL or grants the origin needs, because CloudFormation would grant the new URL only
after the distribution had switched to it.

| Stage                 | CloudFront calls             | What exists                                                |
| --------------------- | ---------------------------- | ---------------------------------------------------------- |
| `function`            | the unqualified function URL | both URLs and their grants; the `live` alias URL is unused |
| `alias-with-fallback` | the `live` alias URL         | both URLs and their grants; `function` is the rollback     |
| `alias`               | the `live` alias URL         | only the alias URL and its grants                          |

**Before moving to `alias-with-fallback`:**

1. **`live` serves the released code and configuration.** The cutover comes before backend CD,
   which refuses to write while CloudFront calls `$LATEST`. Releasing step 4's comparison must
   print `live (version 1) matches $LATEST`: the H1 release published version 1 from the same
   asset, and nothing has written `$LATEST` since. Anything else means stop.
2. **The alias holds both CloudFront grants for this distribution.** Check:

   ```sh
   aws lambda get-policy --function-name "$fn" --qualifier live --profile admin --output text --query Policy |
     node.exe -e 'for (const s of JSON.parse(require("fs").readFileSync(0, "utf8")).Statement)
       console.log(s.Action, s.Principal.Service, s.Condition.ArnLike["AWS:SourceArn"].split("/").pop())'
   ```

   Expect two lines, `lambda:InvokeFunctionUrl` and `lambda:InvokeFunction`. Both should name
   `cloudfront.amazonaws.com` and end in the stack's `DistributionId`.

**Probe during the release and for 20 minutes after it.** Send an empty body to the contact API
through CloudFront. It reaches the handler, which rejects it with 400 and sends no email. A 403
means the origin refused CloudFront. The probe makes 6 requests a minute. That keeps it under
the WAF limit of 10 per IP, whose block would also return 403.

```sh
sha=$(printf '{}' | sha256sum | cut -d' ' -f1)
for i in $(seq 1 150); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST https://iwamototech.ca/api/contact \
    -H 'content-type: application/json' -H "x-amz-content-sha256: $sha" -d '{}')
  echo "$(date +%T) $code"
  sleep 10
done
```

Every line should be 400. On any 403, set `contactOrigin` back to `function` and release. That
rollback moves only the origin, because the function URL and its grants still exist.

**Origin changes and backend writes don't overlap.** An origin change is a release; a backend
write is `scripts/backend-deploy.mjs` (backend CD, or the operator with admin credentials). From
executing an origin-change change set until its probe ends, and through any rollback of it, run no
backend deploy or rollback. Before resuming, Releasing step 4 must print `origin: alias`, and
`aws cloudfront get-distribution --id "$(out DistributionId)" --profile admin --query Distribution.Status`
must print `Deployed`. The script also refuses on its own unless the stack is in a completed state
(`CREATE_COMPLETE`, `UPDATE_COMPLETE` or `UPDATE_ROLLBACK_COMPLETE`), its `ContactOrigin` output
is an alias stage, the distribution's status is `Deployed`, and its only Lambda origin is
`live`'s function URL. If
backend CD is unavailable, a backend fix is the same script run by the operator, from a clean
checkout of the commit to deploy:

```sh
pnpm turbo run build --filter=@portfolio/backend...
node -e "import('./scripts/release-assembly.mjs').then((m) =>
  require('fs').writeFileSync('contact.zip', m.zipDirectory('backend/dist/apps/contact')))"
AWS_PROFILE=admin GITHUB_SHA=$(git rev-parse HEAD) node scripts/backend-deploy.mjs deploy contact.zip
```

**Backend rollback.** `rollback <n>` moves `live` only to the version the last forward deploy
recorded as its predecessor (the alias description ends `previous <n>`), the version that served
before it. The deploy summary prints that command, or says none is recorded. A retry that finds
its version already on `live` keeps the existing record, and rolling back to the version `live` is
on refuses. The target must still share `$LATEST`'s
configuration and pass the smoke test again. Everything else is a forward deploy of a revert
commit: a second rollback, an older or never-promoted version, or a target from before a
configuration change. A release that changes the function's configuration (environment, role,
memory, timeout and the rest of `CONFIG_FIELDS`) changes what a rollback would have to revert,
so it is refused until a forward deploy promotes the new configuration.

**Moving to `alias`:** do it only after a stable period. Its change set must remove only the
function URL and its two grants.

### Security headers and CSP

The `<stack>-site-headers` response headers policy is attached to all four behaviors. It keeps the
managed security headers (`Referrer-Policy: strict-origin-when-cross-origin`, HSTS
`max-age=31536000`, `X-Content-Type-Options: nosniff`), sets `X-Frame-Options: DENY` and
`X-XSS-Protection: 0`, and adds the Content-Security-Policy:

```
default-src 'none'; script-src 'self' <hashes> [scriptOrigins]; style-src 'self'; img-src 'self';
font-src 'self'; connect-src 'self' [connectOrigins]; base-uri 'none'; form-action 'self';
frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests
```

- **Mode:** `infra/cdk.json` › `portfolio.csp.mode`, `report-only` (header
  `Content-Security-Policy-Report-Only`, without `upgrade-insecure-requests`) or `enforce`. There's
  no environment override: enforcing is a reviewed one-line PR and a release.
- **Hashes:** at synth, [infra/lib/csp.ts](infra/lib/csp.ts) hashes every inline executable
  `<script>` in `frontend/dist/**/*.html` (today only the theme bootstrap), with newlines normalized
  as browsers do. JSON-LD data blocks aren't hashed. There's no `'unsafe-inline'` anywhere, and no
  inline `style=` attribute in the prerendered pages.
- **Analytics allowlists:** `portfolio.csp.scriptOrigins` (`https://static.cloudflareinsights.com`)
  and `connectOrigins` (`https://cloudflareinsights.com`, where the beacon posts) appear in the CSP
  only when the build contains an external script, so CI and validation builds get `'self'` and
  hashes only. Synth fails if the build loads a script from an origin that isn't in `scriptOrigins`,
  or if the CSP exceeds CloudFront's 1,783 characters.
- **Coverage check:** `pnpm test:csp` (the last step of `pnpm check`) re-hashes the built pages with
  an independent implementation ([scripts/csp-coverage.mjs](scripts/csp-coverage.mjs)) and fails if
  the synthesized header misses an inline script hash or a script origin, if the allowlists appear
  without the beacon, or if a page has an inline style. The release workflow runs it again on the
  strict synth. Against the live site: `curl -sI https://iwamototech.ca/about | node scripts/csp-coverage.mjs frontend/dist -`.
- **Known coupling:** changing the inline theme script in `frontend/index.html`, adding an inline
  script, or adding or removing the beacon tag changes the CSP, so it needs an infra release first.
  [Frontend CD](#frontend-cd) refuses to upload while the live CSP doesn't cover the build.
  `cd-infra` chains `cd-frontend` after an execute that changed the headers policy or the SPA
  rewrite function. Under `enforce`, the pages still live between the two can fail the new policy
  for those minutes. At most the theme bootstrap or the beacon is refused: the page still renders,
  and hydration restores the theme.
- **Local enforcing preview:** build as production and print the policy, then serve the build with it
  as an enforcing header and check every page's console for `Refused …` lines:

  ```sh
  VITE_SITE_URL=https://iwamototech.ca VITE_CF_ANALYTICS_TOKEN='<token>' \
    env -u HOSTED_ZONE_ID -u CDK_DEFAULT_ACCOUNT pnpm check
  PREVIEW_CSP="$(node scripts/csp-coverage.mjs frontend/dist infra/cdk.check.out --print)" \
    pnpm --filter @portfolio/frontend preview
  ```

  The preview routes prerendered pages like CloudFront does (`/contact` serves
  `dist/contact/index.html`, without the beacon; other extension-less paths get the shell). If a
  server ever answers `/contact` with the shell, the contact route reloads once as
  `/contact?isolated=1` and then shows a link instead of the form, with one console warning.

- **Enforce and roll back:** set `portfolio.csp.mode` to `enforce` in a PR (after the Report-Only
  soak in the [CSP plan](docs/superpowers/plans/2026-12-02-csp-and-access-logs.md), Part C) and
  release. To roll back, revert that PR and release. CSP problems degrade the page rather than take
  it down: prerendered HTML still renders and the theme fixes itself after hydration.

### Contact retention

Under `messages/`, lifecycle rules expire current objects after 180 days (about six months) and
noncurrent versions after 7 days, and remove expired delete markers. The `expire-messages` release
input keeps them on by default, and `cd-infra` always builds with them on. Any change to a bucket's
lifecycle trips `cd-infra`'s guard, so turning expiration on or off, or shortening it, needs an
explicit `allow-guarded-changes` dispatch after review. S3 expires objects asynchronously, and deleting older versions is
irreversible. Notification copies in the owner's mailbox, archive, trash and any exports have their
own retention controls, so apply the same period there.
[S3 lifecycle expiration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html)

### Access logs and analytics

CloudFront standard logging v2 delivers access logs as JSON to the `SiteLogsBucket…` bucket (output
`AccessLogBucketName`): private, SSE-S3, SSL-only, bucket-owner-enforced and unversioned, so the
30-day expiry (`portfolio.accessLogs.retentionDays`) is final. Keys are expected under
`AWSLogs/<account>/CloudFront/<distribution>/<yyyy>/<MM>/<dd>/<HH>/` (CloudFront's documented
default without a destination prefix; the first release confirms it, plan step B8).

- **Kept:** date and time, edge location and request ID, host header, method, path, status, bytes
  sent and received, timings, cache result types, protocol and TLS version, content type, cache
  behavior and `c-country` ([infra/lib/constructs/access-logs.ts](infra/lib/constructs/access-logs.ts)).
- **Left out** (as L-01 removed IP and user agent from contact messages): `c-ip`,
  `x-forwarded-for`, `c-port`, `asn`, `cs(Cookie)`, `cs(User-Agent)`, `cs(Referer)`,
  `cs-uri-query`, `cs(Host)` and function log data. No field holds a request or response body.
- **Bucket policy:** only `delivery.logs.amazonaws.com`, for this stack's delivery source, may write
  under `AWSLogs/<account>/`. The stack owns that statement, so the log service shouldn't need to
  append its own (it can, since the execution role may put this bucket's policy). A live policy
  with an extra statement is drift that the next release removes: copy its shape into
  `access-logs.ts` instead. Plan step B8 compares the live policy with the template.
- **Read them** (admin profile):

  ```sh
  log_bucket=$(aws cloudformation describe-stacks --stack-name PortfolioStack --profile admin --region us-east-1 \
    --query "Stacks[0].Outputs[?OutputKey=='AccessLogBucketName'].OutputValue" --output text)
  aws logs describe-deliveries --region us-east-1 --profile admin \
    --query "deliveries[?deliverySourceName=='PortfolioStack-site-access']"
  aws s3 ls "s3://$log_bucket/" --recursive --profile admin | tail -n 3
  aws s3 cp "s3://$log_bucket/<key>" - --profile admin | head -n 40   # gunzip first for .gz keys
  ```

- **Analytics:** Cloudflare Web Analytics, set up for `iwamototech.ca` without the Cloudflare proxy
  (the dashboard's Web Analytics page). Production builds embed the beacon tag from the
  `VITE_CF_ANALYTICS_TOKEN` variable in `prod-build`; the token is public. It counts the apex and `www`,
  not `*.cloudfront.net` or local previews. There's no `integrity` attribute because Cloudflare
  doesn't version-pin the beacon script: the CSP pins its origin instead. Cloudflare's docs say it
  "does not collect or use your visitors' personal data" and are silent on cookies, storage and IP
  handling, so any privacy notice says no more than that.
- **The contact page isn't tracked.** The beacon is third-party script with no version pin, so it
  is kept out of every document that hosts the contact form and what visitors type there:
  `/contact/index.html` is prerendered without the tag (the build fails if anything from
  `cloudflareinsights` is left on it), in-app links to Contact are full page loads
  (`reloadDocument`) rather than client-side navigation, and the contact route reloads itself as
  its own document if it ever renders in one that loaded the beacon (`src/lib/analyticsIsolation.ts`).
  The cost: Contact visits, and pages visited after it in the same tab without a reload, aren't
  counted, and opening Contact is a full page load.

### Alarms

The toolkit's alarm policy must be attached before the application release. If rolling back this
feature, keep the policy attached until CloudFormation has finished removing the application alarm
resources.

After the application release, use the owner inbox to find the SNS confirmation email. Copy
the link address locally without opening it. Check that its `TopicArn` matches the stack's
`AlarmTopicArn` output in the approved account. Copy only the value of `Token` from that link, the
part after `Token=` up to the next `&`. If it contains URL escapes, decode them locally before
pasting. Keep the token and full link private.

Run this in Git Bash with the `admin` profile for the approved account. The prompt hides the
token and the CLI reads it from a temporary file removed when the command block exits.

```sh
(
  set +x
  set -e
  account=$(aws sts get-caller-identity --profile admin --region us-east-1 \
    --query Account --output text --no-cli-pager)
  topic_arn=$(aws cloudformation describe-stacks --stack-name PortfolioStack \
    --profile admin --region us-east-1 --no-cli-pager --output text \
    --query "Stacks[0].Outputs[?OutputKey=='AlarmTopicArn'].OutputValue | [0]")
  if [[ ! "$account" =~ ^[0-9]{12}$ || "$topic_arn" != "arn:aws:sns:us-east-1:$account:PortfolioStack-alarms" ]]; then
    printf '%s\n' 'Check the admin account and the PortfolioStack AlarmTopicArn output.' >&2
    exit 1
  fi

  umask 077
  token_file=$(mktemp)
  trap 'rm -f -- "$token_file"' EXIT
  token_path=$(cygpath -m "$token_file")
  IFS= read -r -s -p 'Paste the SNS confirmation token: ' token
  printf '\n'
  if [[ -z "$token" ]]; then exit 1; fi
  printf '%s' "$token" > "$token_file"
  unset token

  subscription_arn=$(MSYS2_ARG_CONV_EXCL='file://' aws sns confirm-subscription --topic-arn "$topic_arn" \
    --token "file://$token_path" --authenticate-on-unsubscribe true \
    --profile admin --region us-east-1 --query SubscriptionArn --output text --no-cli-pager)
  if [[ "$subscription_arn" != "$topic_arn":* ]]; then
    printf '%s\n' 'SNS did not return a subscription ARN for the expected topic.' >&2
    exit 1
  fi
  aws sns get-subscription-attributes --subscription-arn "$subscription_arn" \
    --profile admin --region us-east-1 --output json --no-cli-pager \
    --query 'Attributes.{PendingConfirmation:PendingConfirmation,ConfirmationWasAuthenticated:ConfirmationWasAuthenticated}'
)
```

Expect `ConfirmationWasAuthenticated` to be `"true"` and `PendingConfirmation` to be `"false"`
or absent (`null` in this output). The first attribute verifies that SNS authenticated the
request. The signed command's `--authenticate-on-unsubscribe true` requires authentication for
future unsubscribes. Resolve any pending or unauthenticated result through the stack-managed
subscription before testing delivery. [SNS confirmation security](https://docs.aws.amazon.com/sns/latest/dg/sns-security-best-practices.html#enforce-authentication-on-unsubscribe) · [Subscription attributes](https://docs.aws.amazon.com/cli/latest/reference/sns/get-subscription-attributes.html)

A transition to ALARM sends an email, and a transition to OK sends a recovery email. If email is
missing, check the subscription status and review the alarm's action history in CloudWatch.

| Alarm suffix                   | What triggers it                                           | What to check first                                      |
| ------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------- |
| `-contact-errors`              | At least one contact Lambda error in five minutes          | Contact Lambda logs and the latest release               |
| `-contact-throttles`           | At least one contact Lambda throttle in five minutes       | Lambda concurrency and contact traffic                   |
| `-owner-notification-failures` | The contact handler logged an SES send failure             | The contact log and the owner/sender SES configuration   |
| `-site-5xx-rate`               | CloudFront 5xx rate at least 5% in two five-minute periods | CloudFront errors and the health of its origins          |
| `-waf-blocks`                  | At least 100 web ACL blocks in five minutes                | WAF rate-rule metrics and recent API traffic             |
| `-ses-bounces`                 | At least one bounce from the contact configuration set     | The owner address and SES suppression or delivery status |
| `-ses-complaints`              | At least one complaint from the contact configuration set  | The owner's inbox spam rules and SES sending reputation  |

To test delivery after confirmation, check that `PortfolioStack-contact-errors` is OK in
CloudWatch, then run the following with the admin profile. Check the inbox for the ALARM email
and the recovery email when CloudWatch reevaluates the actual metric. Wait for an active alarm
to recover before performing this test. [CloudWatch alarm state testing](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_SetAlarmState.html)

```sh
aws cloudwatch set-alarm-state --alarm-name PortfolioStack-contact-errors \
  --state-value ALARM --state-reason 'Test alarm email delivery' --profile admin --region us-east-1
```

To intentionally stop delivery, an authorized principal in the topic or subscription owner's AWS
account can run `aws sns unsubscribe --subscription-arn <subscription-arn> --profile admin --region us-east-1`.
Direct unsubscribe changes the stack-managed subscription outside CloudFormation. To change the
recipient, update the private `OwnerEmail` value in the toolkit and application release together,
then confirm the replacement subscription using the signed procedure above. This also changes
where the contact handler sends notifications. SES has production access (2026-12-11), so the
replacement needn't be a verified SES recipient. What keeps notifications owner-only is the
`ses:Recipients` condition on the sending role and its permissions boundary, which follows
`OwnerEmail`. [SNS unsubscribe](https://docs.aws.amazon.com/cli/latest/reference/sns/unsubscribe.html)
[SES production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)

### Security reviews

Audit reports live in [docs/security-audits/](docs/security-audits/). The remediation plan for the
2026-11-30 review is in [docs/superpowers/plans/](docs/superpowers/plans/2026-12-01-security-audit-remediation.md).
Commit IDs in the reports were updated after the 2026-12 history purge; the findings are unchanged.

H-01 removed GitHub federation while the repository was private and had no environment protection. Since publication (2026-12-08), the toolkit can federate again, through one role per pipeline (`gh-frontend`, `gh-backend`, `gh-infra-plan`, `gh-infra-execute`, `gh-tf-plan` and `gh-tf-apply`). Each role trusts one exact environment-and-workflow subject on `main`, and the `prod` and `cloudflare` environments require a reviewer. Each pipeline also has its own compensating controls:

- the build in a separate job without OIDC;
- the change-set guard, and the parameter check and asset freeze for pipeline infra releases;
- the Terraform plan digest.

F4 proved the trust boundary. Frontend CD (G3), backend CD (H3) and Terraform (K6, the import)
have each deployed to production. Infra CD (I4) has run its no-op path, and its first stack change
is still to come.

The roles are described in the [operator setup](infra/bootstrap/README.md#github-deployment-roles).

### Custom domain

Set `context.portfolio.domain` to the following, with a Route 53 hosted zone already in place:

```json
{
  "domainName": "example.com",
  "hostedZoneName": "example.com",
  "hostedZoneId": "Z0123456789ABCDEFGHIJ",
  "includeWww": true
}
```

Find the zone ID in the Route 53 console or with `aws route53 list-hosted-zones`. Giving it here (rather than
having CDK look it up) keeps synth credential-free, so CI can run it, and keeps your account ID out of git.

CDK then creates the DNS-validated ACM certificate, attaches it to CloudFront, and adds the A/AAAA alias records.
The stack must be in `us-east-1`, which is the default here.

The stack also owns the SES domain identity for the zone (`infra/lib/constructs/mail-domain.ts`): Easy DKIM
with its three CNAMEs, the custom MAIL FROM domain `mail.<domain>` with its MX and SPF records, and a DMARC
record (`p=none`, no reporting), all with TTL 300. The production identity and its six records were
created in the SES console and imported into the stack
([plan](docs/superpowers/plans/2026-12-02-ses-domain-identity.md)), so their values mirror the live ones and
they keep `DeletionPolicy: Retain`. The stack also creates a seventh record, the apex no-sender SPF
record `v=spf1 -all`, which uses `DeletionPolicy: RetainExceptOnCreate` (with
`UpdateReplacePolicy: Retain`) so a rolled-back release removes the record it just created instead of
orphaning it. Importing the DKIM CNAMEs needs their names as literals, so
`domain.dkimTokens` in `cdk.json` lists the identity's three Easy DKIM tokens (public DNS data); leave it
out for a new identity, and the CNAMEs follow the identity's attributes. The toolkit's
`DkimToken1`–`DkimToken3` parameters hold the same tokens and are the only DKIM names the stack may
change ([toolkit parameters](infra/bootstrap/README.md#create-the-toolkit)). The notification sender
(`SENDER_EMAIL`) is an address on the domain.

### Reading messages

```sh
aws s3 ls s3://<MessagesBucketName>/messages/ --recursive
aws s3 cp s3://<MessagesBucketName>/messages/ ./messages --recursive
```

## Notes & decisions

- **React Router 8:** the package formerly called `react-router-dom` is now just `react-router`;
  the DOM-specific `RouterProvider` comes from `react-router/dom`.
- **TypeScript 7 + 6 side by side:** `@typescript/native` (an alias for `typescript@7`) provides the `tsc`
  binary used by every `typecheck`/`build` script. The `typescript` name is aliased to
  `@typescript/typescript6`, so tools that load the TypeScript JS API via `require("typescript")`
  keep working. TS 7 ships no JS API yet. Drop the alias once nothing needs it.
- **NestJS 12** packages are ESM-only. The backend stays CommonJS: [SWC](https://swc.rs) compiles the
  TypeScript and [rolldown](https://rolldown.rs) bundles each app with all its dependencies into one
  CommonJS file per Lambda ([rolldown.config.mjs](backend/rolldown.config.mjs)). Nest DI needs decorator
  metadata, which esbuild/oxc don't emit, so SWC does every transform. That's also why CDK's
  `NodejsFunction` isn't used. Tests use Vitest with the same SWC options
  ([swc.config.mjs](backend/swc.config.mjs)). The Nest CLI isn't installed, so use
  `pnpm dlx @nestjs/cli generate …` for schematics.
- **Linting:** [oxlint](https://oxc.rs) (`.oxlintrc.json`), with React hooks, jsx-a11y, Vitest and
  TypeScript rules. `consistent-type-imports` is off in `backend/` because Nest DI needs value imports
  of injected classes (decorator metadata); `no-new` is off in `infra/` (CDK idiom).
- **pnpm 11** enforces a minimum release age for dependencies and blocks install scripts.
  `allowBuilds` in `pnpm-workspace.yaml` lists the packages that safely ship prebuilt binaries.
- **CDK feature flags:** every flag `aws-cdk-lib` recommends has a recorded decision in
  [infra/test/flag-decisions.ts](infra/test/flag-decisions.ts): adopted in a batch, rejected with a
  reason (`useCdkManagedLogGroup`, `enableAdditionalMetadataCollection`), or set in `cdk.json` before
  the record existed. Tests pin each batch's exact template change, and a newly recommended flag (for
  example after an `aws-cdk-lib` upgrade) fails `pnpm check` until it's decided. The batch procedure
  is in the [flag plan](docs/superpowers/plans/2026-12-02-synth-fixture-and-feature-flags.md).
