# Portfolio

A professional portfolio SPA and its serverless backend and infrastructure, all in one pnpm + [Turborepo](https://turborepo.dev) monorepo.

```
frontend/         React 19 + Vite + Tailwind v4 + React Router — static SPA on S3 + CloudFront
backend/          NestJS 12 microservices — each app is compiled by SWC and bundled into its own Lambda
infra/            AWS CDK — private S3 + CloudFront + WAF + Lambda + SES
packages/shared/  Schemas/types shared by frontend and backend (contact form)
assets/           Local media (gitignored) synced to s3://<site-bucket>/assets/
scripts/          Repo scripts (assets sync)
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
                                         POST /api/contact ──▶ Lambda (NestJS, Node 24, arm64)
                                                                ├─▶ S3 messages bucket (private, versioned)
                                                                └─▶ SES → email to owner
```

- The site bucket is **never public**: Block Public Access is on, and only the CloudFront
  distribution can read it, via Origin Access Control. It's SSL-only, encrypted and versioned.
- Each contact message is stored as its own JSON object, `messages/YYYY/MM/<timestamp>-<id>.json`.
  Concurrent writes can't conflict, and no database is needed.
- The browser sends a same-origin `POST /api/contact` with a SHA-256 digest of the exact JSON body.
  CloudFront signs the origin request to the IAM-authenticated Lambda function URL. AWS WAF applies
  a per-IP limit before the aggregate API limit.
- Successful submissions show an on-page confirmation. The notification goes to the owner and uses
  the visitor's address as Reply-To.

## Prerequisites

- Node 24 (`nvm use`), pnpm 11 (`corepack enable`)
- AWS CLI v2 with the appropriate operator credentials for AWS releases and `assets:sync`

## Development

```sh
pnpm install
pnpm dev          # Vite on :5173, contact service on 127.0.0.1:3000 (Vite proxies /api)
```

When run locally, the contact service **logs** emails and messages instead of calling AWS.
Set `MESSAGES_BUCKET` and `OWNER_EMAIL` to opt in to real AWS calls. The contact service listens
on `127.0.0.1` in both modes.
Put media in `assets/` (for example `assets/resume.pdf` or `assets/images/headshot.jpg`); in dev they're served at `/assets/...`.

| Command                                         | What it does                                                                |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| `pnpm build`                                    | Builds `frontend/dist` and `backend/dist/apps/*/main.js` (Turbo, cached)    |
| `pnpm test` / `pnpm typecheck`                  | All tests (Vitest everywhere) / type checks with TS 7 (Turbo, cached)       |
| `pnpm synth`                                    | Builds what's needed, then `cdk synth` (Turbo, cached)                      |
| `pnpm check`                                    | Everything CI runs: lint, format check, typecheck, test, build, synth       |
| `pnpm lint` / `pnpm format`                     | oxlint / Prettier across the repo                                           |
| `pnpm release:prepare …`                        | Verifies a downloaded assembly, publishes assets, and prepares a change set |
| `pnpm assets:sync`                              | Uploads approved media to S3 `/assets/` and invalidates CloudFront          |
| `pnpm --filter @portfolio/backend invoke:local` | Invokes the built Lambda bundle with a synthetic event                      |

Turbo caches task results in `.turbo/` (gitignored), so a repeat `pnpm check` with no changes finishes in
well under a second. Turbo runs in strict environment mode: any environment variable a task needs must be
listed in [turbo.json](turbo.json) (`env` if it affects the output, `passThroughEnv` otherwise).

### Environment variables

Copy [.env.example](.env.example) to `.env` at the repo root (gitignored) to customize development.
The frontend, CDK app, backend dev server, and media script read this file. Shell values take precedence.
AWS profiles and credentials belong in the shell or AWS configuration.

| Variable               | What it does                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `VITE_SITE_URL`        | Public origin for canonical links and the sitemap, for example `https://example.com`.                                       |
| `VITE_ASSETS_BASE_URL` | Base URL for media, defaulting to `/assets`. Point it at a deployed site to use its media during development.               |
| `PORT`                 | Local contact service port (default `3000`). Update the Vite `/api` proxy if you change it.                                 |
| `SITE_NAME`            | Name used in local email subjects and bodies (default `Portfolio`). The deployed service takes `siteName` from CDK context. |
| `OWNER_EMAIL`          | Local notification recipient. Required when `MESSAGES_BUCKET` is set.                                                       |
| `SENDER_EMAIL`         | Local notification sender. Defaults to the owner when using AWS.                                                            |
| `MESSAGES_BUCKET`      | Opts local development into real S3 and SES calls using the `MessagesBucketName` stack output.                              |
| `PORTFOLIO_STACK`      | Stack whose outputs identify the site bucket and distribution for media publishing (default `PortfolioStack`).              |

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

### Adding a microservice

1. Add `backend/apps/<name>/` (copy the `contact` layout). The build picks up every directory in
   `backend/apps/` and emits `backend/dist/apps/<name>/main.js`.
2. Export `handler = createLambdaHandler(<Name>Module)` from its `main.ts`.
3. In `infra/`, add a construct for it and configure its CloudFront behavior, signed origin and allowed requests.
4. Run it locally with `pnpm --filter @portfolio/backend exec node scripts/dev.mjs <name>`.

## AWS releases

Pull requests targeting `main` run CI. To build a release, dispatch **Build release artifact** from `main`.
The workflow uses the `PORTFOLIO_AWS_ACCOUNT`, `HOSTED_ZONE_ID`, `PORTFOLIO_BOOTSTRAP_QUALIFIER`
(optional, defaults to `portfolio`), and `VITE_SITE_URL` repository variables. It has read-only repository
permissions and requires no AWS credentials. The artifact is named `portfolio-assembly-<commit SHA>`.
Record the repository, run ID, commit, artifact ID and assembly SHA-256 from the run. Download that
specific artifact for the AWS operator. [Release workflow](.github/workflows/deploy.yml)

For an isolated rehearsal, select the `validation` target and set
`PORTFOLIO_VALIDATION_AWS_ACCOUNT` explicitly. The resulting assembly uses the `portval` qualifier
and has no production DNS records.

1. Bootstrap the account and configure separate AWS prepare and execute roles. Use the same qualifier
   in the bootstrap and release assembly. Use `PortfolioSecurityValidationToolkit` and a separate
   qualifier (default `portval`) and roles for isolated validation, with `PORTFOLIO_VALIDATION=true`.
   [AWS operator setup](infra/bootstrap/README.md)
2. In the prepare session, set `CDK_DEFAULT_ACCOUNT` or `PORTFOLIO_AWS_ACCOUNT`, and
   `PORTFOLIO_REPOSITORY` if it differs from `19CWI/my-portfolio`. Set `PORTFOLIO_CDK_CLI` to the `bin/cdk`
   entry point of the separately installed, pinned CDK CLI specified by the operator setup.
3. Set both `OWNER_EMAIL` and `SENDER_EMAIL` in the operator session. Set
   `CREATE_OWNER_SES_IDENTITY` and `CREATE_SENDER_SES_IDENTITY` explicitly to `true` or `false`.
   Check for an existing SES identity covering each address, including a verified domain. Use `false`
   for identities managed outside the stack. Preserve the flags for identities already owned by the
   stack and review any change to those resources. Keep these address values in operator-controlled
   settings and verify any new SES identities before testing contact delivery.
4. Review the commit and dependency changes before preparing the downloaded release. From the repo root,
   use the prepare role and provide the expected values recorded from the workflow.

   ```sh
   pnpm release:prepare "$release_dir" "$expected_commit" "$expected_run_id" "$expected_assembly_sha256"
   ```

5. Have the toolkit administrator freeze the asset bucket, then switch to the execute role and
   inspect the change set by its full ARN. Verify the referenced asset bytes after freezing.
   Approve any SES identity removal or replacement separately and verify the working identities.
   If assets or parameters change, prepare and review a fresh change set. Execute the reviewed ARN
   and record the resulting stack status and rollback point. [Freeze procedure](infra/bootstrap/README.md#prepare-freeze-and-execute)

   ```sh
   aws cloudformation describe-change-set --change-set-name "$reviewed_arn" --region us-east-1
   aws cloudformation execute-change-set --change-set-name "$reviewed_arn" --region us-east-1
   ```

6. Verify a synthetic contact submission produces one owner notification. Publish media using the
   approved-file manifest. [Media publishing](assets/README.md)

### Contact origin migration

Use the `origin-stage` input in sequence for the existing live deployment. Review and execute a
separate change set for each stage, and rehearse the cutover and rollback in validation.

1. **`legacy`** keeps the HTTP API and ships the hash-aware client. Verify the existing API accepts
   the JSON POST with the new header. Allow cached HTML to refresh and account for older open tabs.
2. **`cutover`** moves CloudFront to the IAM-authenticated Lambda function URL and enables WAF rate
   limits. Verify real client delivery, unsigned origin rejection, and the per-IP and aggregate limits
   in validation. Monitor submissions, error rates and Lambda invocations during cutover.
3. **`signed`** removes the legacy API after the signed origin is healthy. Review the removal in
   validation first. Verify the old endpoint can no longer reach the function. Keep reviewed release
   artifacts and an effective rollback point for each stage.

An initial deployment can use `signed` after isolated or restricted prelaunch verification.

### Contact retention

The release input `expire-messages` is on by default. Under `messages/`, the rules expire current
objects after 180 days (about six months) and noncurrent versions after 7 days, and remove expired
delete markers. Before the first release with these rules, review a metadata-only inventory and the
change set.
Older data can become eligible immediately. S3 processes expiration asynchronously, and deletion of
older versions is irreversible. Record the owner's retention settings and cleanup procedure for
notification copies in the mailbox, archive, trash, and any exports. Those copies have their own
retention controls. [S3 lifecycle expiration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html)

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
