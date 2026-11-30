# Portfolio

A professional portfolio SPA and its serverless backend and infrastructure, all in one pnpm + [Turborepo](https://turborepo.dev) monorepo.

```
frontend/         React 19 + Vite + Tailwind v4 + React Router — static SPA on S3 + CloudFront
backend/          NestJS 12 microservices — each app is compiled by SWC and bundled into its own Lambda
infra/            AWS CDK — S3 (private) + CloudFront (OAC, HTTPS) + HTTP API + Lambda + SES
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
                         │ /api/*     → API Gateway HTTP API (throttled, no cache)  │
                         └──────────────────────────────────────┬───────────────────┘
                                                                │
                                         POST /api/contact ──▶ Lambda (NestJS, Node 24, arm64)
                                                                ├─▶ S3 messages bucket (private, versioned)
                                                                └─▶ SES → email to owner (+ optional auto-reply)
```

- The site bucket is **never public**: Block Public Access is on, and only the CloudFront
  distribution can read it, via Origin Access Control. It's SSL-only, encrypted and versioned.
- Each contact message is stored as its own JSON object, `messages/YYYY/MM/<timestamp>-<id>.json`.
  Concurrent writes can't conflict, and no database is needed.
- The browser calls `/api/*` on the same origin, so no CORS configuration is needed.

## Prerequisites

- Node 24 (`nvm use`), pnpm 11 (`corepack enable`)
- AWS CLI v2 with credentials for deploys and `assets:sync`

## Development

```sh
pnpm install
pnpm dev          # turbo: Vite on :5173 + contact service on :3000 (Vite proxies /api)
```

When run locally, the contact service **logs** emails and messages instead of calling AWS.
Set `MESSAGES_BUCKET` and `OWNER_EMAIL` to make it use real AWS instead.
Put media in `assets/` (for example `assets/resume.pdf` or `assets/images/headshot.jpg`); in dev they're served at `/assets/...`.

| Command                                         | What it does                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm build`                                    | Builds `frontend/dist` and `backend/dist/apps/*/main.js` (Turbo, cached) |
| `pnpm test` / `pnpm typecheck`                  | All tests (Vitest everywhere) / type checks with TS 7 (Turbo, cached)    |
| `pnpm synth`                                    | Builds what's needed, then `cdk synth` (Turbo, cached)                   |
| `pnpm check`                                    | Everything CI runs: lint, format check, typecheck, test, build, synth    |
| `pnpm lint` / `pnpm format`                     | oxlint / Prettier across the repo                                        |
| `pnpm run deploy`                               | Builds, then deploys `PortfolioStack` with your local AWS credentials    |
| `pnpm deploy:oidc`                              | Builds, then deploys the GitHub OIDC deploy-role stack                   |
| `pnpm assets:sync`                              | Upload `assets/` to S3 `/assets/` and invalidate CloudFront              |
| `pnpm --filter @portfolio/backend invoke:local` | Invoke the built Lambda bundle with a fake API Gateway event             |

Turbo caches task results in `.turbo/` (gitignored), so a repeat `pnpm check` with no changes finishes in
well under a second. Turbo runs in strict environment mode: any environment variable a task needs must be
listed in [turbo.json](turbo.json) (`env` if it affects the output, `passThroughEnv` otherwise).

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
3. In `infra/`, add a construct for it and call `api.addLambdaRoute(...)` with an `/api/<name>` path.
4. Run it locally with `pnpm --filter @portfolio/backend exec node scripts/dev.mjs <name>`.

## First deploy

1. **Configure** the `context.portfolio` block in [infra/cdk.json](infra/cdk.json): set `ownerEmail`
   (where messages go) and `githubRepo` (`owner/repo`). You can also supply them as the `OWNER_EMAIL`
   and `GITHUB_REPOSITORY` environment variables.
2. **Bootstrap** CDK once per account/region: `pnpm --filter @portfolio/infra cdk bootstrap`
3. **Deploy:** `pnpm run deploy` (note: `run` — `pnpm deploy` is a built-in pnpm command). When it finishes, it prints `SiteUrl`, `SiteBucketName` and the other outputs.
4. **Verify the SES email.** AWS sends a verification link to `ownerEmail`; click it.
   While SES is in sandbox mode, mail can only reach verified addresses, so auto-reply stays off
   (`autoReplyEnabled: false`) until you request
   [SES production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html).
5. **Upload media:** `pnpm assets:sync`
6. **CI/CD (optional):**
   - Run `pnpm deploy:oidc` and copy the `DeployRoleArn` output into the
     GitHub repo secret `AWS_DEPLOY_ROLE_ARN`.
   - Set the repo variable `OWNER_EMAIL`.
   - From then on, every push to `main` deploys.
   - If the account already has a GitHub OIDC provider, set `existingGithubOidcProviderArn` first.

### Custom domain (later)

Set `context.portfolio.domain` to the following, with a Route 53 hosted zone already in place:

```json
{ "domainName": "example.com", "hostedZoneName": "example.com", "includeWww": true }
```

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
