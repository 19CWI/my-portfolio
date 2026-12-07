# Launch Media and Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish the launch media (headshot, resume PDF, screenshots, share image) once, together
with responsive AVIF/WebP variants and a large social card, then verify the result with a manual
screen-reader pass and in-browser contrast measurement (roadmap #4, #5, #19, #20).

**Architecture:** One pure naming module, `frontend/src/lib/imageVariants.ts`, decides which
variants exist and what they're called. `scripts/assets-sync.mjs` imports it (Node 24 strips the
types) and generates the variants with `sharp` into its existing staging directory, so variants are
never stored locally or in git. The frontend imports the same module to render `<picture>` with
AVIF/WebP `srcset`s, and the dev media server falls back to the original for a variant URL. A
site-wide share image adds `og:image` and `summary_large_image`. The first public sync runs only
after this code is on `main`, and the frontend release follows the sync.

**Tech Stack:** Node 24 scripts + `node:test`, `sharp` ^0.35.6 (root dev dependency), React 19
(`react-dom` `preload`), Vite 8, Vitest 5 + Testing Library + axe-core, AWS CLI v2 (operator only).

**Spec:** [ROADMAP.md › P1 #4, #5 and P3 #19, #20](../../../ROADMAP.md). The design decisions and
open questions below complete it.

## Open questions (operator answers in Task 0, before any code)

| #   | Question                                                                                                                       | Recommendation                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Q1  | Should the public resume PDF include your email address and phone number?                                                      | No phone. Use the contact form (or a role alias) instead of a personal email. The site keeps contact details out of meta tags and JSON-LD on purpose (`content/seo.ts`), and `.gitignore` already treats the private resume copy as sensitive. Check PDF properties too. |
| Q2  | Which screenshots go public, for which experience/project ids, with what alt text and captions?                                | Only screenshots you own or may show publicly (no client data, internal URLs, names or emails). Ids: `artidal`, `slip-technologies`, `upbeing`, `engage-people`, `odys`, `portfolio`, `poker-hand-classifier`, `trading-algorithm`. Zero screenshots is fine.            |
| Q3  | Headshot alt text. Today it's `Headshot of Christopher Iwamoto`.                                                               | Keep the name, drop the word "headshot" if you prefer describing the photo, e.g. `Christopher Iwamoto smiling, outdoors`. Screen readers already say "graphic".                                                                                                          |
| Q4  | Share image: a designed 1200×630 card (name, headline, photo) at `assets/images/share.jpg`, and its alt text.                  | Yes, designed card, JPEG ≤ 300 KB. Alt: `Christopher Iwamoto, Full-Stack Developer`. Cropping the 2:3 headshot to 1.91:1 looks poor.                                                                                                                                     |
| Q5  | Re-export the existing `assets/images/headshot.jpg` (4000×6000, 903 KB, EXIF from Picasa) with `pnpm assets:prepare` (Task 3)? | Yes. The pipeline refuses images that carry EXIF/XMP/IPTC, and the prepared original is capped at 2400 px, which bounds what the old frontend loads between the sync and the release.                                                                                    |
| Q6  | Screen reader for #5: NVDA (free) with Firefox or Chrome, Narrator with Edge, or both?                                         | Both, NVDA first. Narrator is a quick second pass on the same checklist.                                                                                                                                                                                                 |

## Order of work and why

1. **Code first (Tasks 1–8), one PR, merged by the owner.** The pipeline (#20) and the share-image
   tags (#19) ship before any media goes public.
2. **One public sync (Part B) from up-to-date `main`.** `assets:sync` runs from the operator's
   checkout, so it must be the merged code: the variant names it publishes are the names the
   released frontend requests. A single publication puts originals, variants and the share image
   live together. Syncing first and adding variants later would mean two public publications and
   an interval where the **current** frontend (which already references `images/headshot.jpg` and
   `resume.pdf`) serves whatever original was uploaded.
3. **Release the frontend after the sync.** The new pages reference variants and
   `og:image`. A crawler that fetches a card before the image exists caches a broken preview, and
   `<picture>` would fall back to alt text.
4. **#5 last, on the live site**, because the About page, carousels and alt text only exist with real
   media, and image-dependent contrast (controls over screenshots) can only be measured then.

## Design decisions

| Decision                 | Choice                                                                                                                                                      | Why                                                                                                                                                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where variants are made  | In `assets:sync`'s temp staging directory                                                                                                                   | ROADMAP #20 says so. Nothing derived lands in `assets/`, and the manifest stays the list of approved **sources**.                                                                                                                   |
| Shared naming            | `frontend/src/lib/imageVariants.ts`, pure, no imports, erasable TypeScript only                                                                             | One source of truth. Node 24.18 imports it from `.mjs` (checked: `import … from './m.ts'` runs without a warning).                                                                                                                  |
| Which files get variants | Lower-case `.jpg`, `.jpeg`, `.png`, `.webp` sources                                                                                                         | Rasters `sharp` resizes well. SVG/GIF/PDF publish as-is.                                                                                                                                                                            |
| Variant set              | widths 480, 960, 1600, 2400 × AVIF and WebP, plus one fallback at 960 in the source family (`jpg` for jpg/jpeg, `png`, `webp`)                              | 480 covers the 220 px headshot at 2×, 1600 the ~36rem carousel at 2×, 2400 the lightbox. `withoutEnlargement` keeps small sources small. The `w` descriptor may then overstate width, which only costs resolution, not layout.      |
| Metadata                 | Variants are stripped by `sharp`'s default output. Sources carrying EXIF, XMP or IPTC are **rejected** before any AWS call                                  | Originals are published byte-for-byte. Rejecting (not silently re-encoding) keeps the manifest honest and blocks GPS/camera data leaks. `pnpm assets:prepare` fixes a rejected file.                                                |
| Content types            | Three `s3 sync` passes: everything except `*.avif`/`*.webp`; then `*.avif` with `--content-type image/avif`; then `*.webp` with `--content-type image/webp` | The AWS CLI guesses types from its bundled Python `mimetypes` (and the Windows registry), so AVIF/WebP aren't reliable. With `--delete`, each pass only deletes within its own filter, so pruning still covers every file.          |
| Unchanged files          | Each staged variant gets its source's mtime                                                                                                                 | `s3 sync` skips files whose size matches and whose local mtime isn't newer, so a re-sync of unchanged media uploads nothing.                                                                                                        |
| Dev server               | A missing `*.w<N>.<ext>` URL serves the original (same containment checks)                                                                                  | Dev markup equals production markup without `sharp` in the frontend.                                                                                                                                                                |
| Priority image preload   | `preload()` from `react-dom` with `imageSrcSet`/`imageSizes`/`type: 'image/avif'`                                                                           | React already emits `<link rel="preload" as="image" href="/assets/images/headshot.jpg">` for the eager `<img>` today (checked in a build). Inside `<picture>` it can't pick a format, so the plan preloads the AVIF set explicitly. |
| Share image              | Site-wide `site.shareImage`, absolute URL from `VITE_SITE_URL`; no URL → no image tags and `twitter:card` stays `summary`                                   | `og:image` must be absolute. The release workflow sets `VITE_SITE_URL` only for `production` (`.github/workflows/deploy.yml:47`).                                                                                                   |
| Caching                  | Unchanged: `public,max-age=86400`, `CACHING_OPTIMIZED`, `/assets/*` invalidation                                                                            | `<picture>` requests explicit URLs per format, so no `Accept`-based cache key is needed (`infra/lib/constructs/static-site.ts:185-194`). No infra change in this plan.                                                              |

## Global Constraints

- Variant name: `<dir>/<stem>.w<width>.<format>`, e.g. `images/headshot.jpg` → `images/headshot.w480.avif`. Reserved pattern: `/\.w\d+\.(?:avif|webp|jpg|png)$/`.
- `IMAGE_WIDTHS = [480, 960, 1600, 2400]`, `FALLBACK_WIDTH = 960`, modern formats `['avif', 'webp']`.
- Encoders: AVIF `{ quality: 55 }`, WebP `{ quality: 80 }`, JPEG `{ quality: 82, mozjpeg: true }`, PNG `{ compressionLevel: 9 }`. Every variant: `autoOrient()` then `resize({ width, withoutEnlargement: true })`.
- `assets:prepare`: `autoOrient()`, `resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })`, format from the output extension (JPEG `{ quality: 90, mozjpeg: true }`, PNG `{ compressionLevel: 9 }`, WebP `{ quality: 90 }`), never overwrites.
- `sizes` strings: headshot `(min-width: 768px) 220px, 12rem`; carousel slide `(min-width: 1024px) 36rem, 100vw`; thumbnail `4rem`; lightbox `100vw`.
- Share image: `images/share.jpg`, 1200×630, JPEG, ≤ 300 KB, tags `og:image`, `og:image:width`, `og:image:height`, `og:image:alt`, `twitter:card=summary_large_image`, `twitter:image`, `twitter:image:alt`.
- Cache-Control for media stays `public,max-age=86400`. `--prune` is never used in this plan's first sync.
- Never put email or phone numbers in tags or alt text (the existing `PageMeta.test.tsx` regexes apply).
- User-visible copy (text, alt, aria-labels, meta tags, JSON-LD) is ASCII-only: "resume", never "résumé" (Task 7).
- Baselines on this branch: `pnpm test:tools` 35 tests; frontend 64 tests in 10 files.

## Sibling plans (unmerged on 2026-12-02)

- **#14 CSP and access logs** (`csp-logging`): its Task 1 replaces `ImageContainer`'s
  `aspectRatio?: string` with `aspect?: 'square' | 'video'`, adds `aspect` to `Carousel`, and adds a
  "no inline `style` attributes" test to `prerender.test.tsx`. This plan edits the same three files.
  Whichever merges second rebases and keeps both: `Picture` must not add `style=`, and the `sizes`
  prop sits beside `aspect`. No CSP change is needed: variants are same-origin `/assets/` images
  (`img-src 'self'`), `og:image` is a `<meta>`, and `preload()` emits a `<link>`, not an inline script.
- **#21 Lighthouse budget** (`publication-cicd`, Part D): measure its baselines (D1 Step 1) after this
  plan merges, because `<picture>`, `sizes` and the AVIF preload change the markup it measures. Its
  frontend CD excludes `assets/*` and denies the frontend role on it, which matches `assets:sync`.
- **#16 Local synth** (`synth-feature-flags`): once merged, Task 8 Step 2's `HOSTED_ZONE_ID=` prefix
  is unnecessary but harmless.
- **#10 Alarms** (`operational-alarms`): no dependency. This plan changes nothing under `infra/`;
  B4 only checks whether alarms are merged and unreleased when the release is prepared.

## Review Focus

1. **Naming drift between sync and frontend.** If the two sides disagree, every `srcset` 404s and only alt text shows. Both import `imageVariants.ts`; Task 2's test asserts the staged names equal `imageVariants()` output.
2. **Metadata leaking through originals.** A phone screenshot or photo with GPS EXIF would be published byte-for-byte. Task 2 tests the rejection before any AWS call.
3. **Wrong `Content-Type` on AVIF/WebP.** Task 2 pins the three sync passes; B3 checks live headers. A wrong type isn't fixed by re-syncing unchanged files (see B-errors).
4. **Pruning deletes variants.** A future `--prune` must keep variants of listed images and delete variants of removed ones. Task 2 asserts every pass carries `--delete` only with `prune`, and variants are staged before any pass.
5. **`og:image` that isn't absolute or doesn't exist.** Task 5 tests the absolute URL and omission without a site URL; Part B orders sync before release and B5 fetches the live image.

## Error-resolution protocol (all operator steps)

1. **Stop** at the first non-zero exit, unexpected line or surprising output. Don't retry, and never
   re-run a live `assets:sync` or anything with `--prune` "to see if it works again".
2. **Paste** the full command and complete output (stdout and stderr), plus `git rev-parse HEAD`
   and, for AWS steps, `aws --version` and `aws sts get-caller-identity --profile admin`
   (redact the account ID if you like).
3. The agent **classifies** it: local input (manifest, file, metadata), tooling (`sharp`, Node,
   pnpm), credentials/permissions (AWS), propagation (CloudFront/browser cache), or a code bug.
4. The agent **diagnoses with superpowers:systematic-debugging** (read the error, reproduce with a
   dry run or a local test, one hypothesis at a time) and proposes one fix with its evidence.
5. Code bugs get a failing test first, then the fix, on a branch, through a PR. The operator
   doesn't edit `scripts/` by hand.
6. After a fix, rerun the **dry run** before any live step.

Known failure modes per step are listed in the step.

---

## Task 0 (operator, YOU run, read-only): decisions and inventory

- [x] **Step 1:** Answer Q1–Q6 above in the chat.
- [x] **Step 2:** From the main checkout (`C:/Users/iwamo/Development/personal/portfolio`), in Git Bash:

```sh
cat assets/publish.json
find assets -type f -not -name README.md -exec ls -l {} \;
aws --version
curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://iwamototech.ca/assets/resume.pdf
curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://iwamototech.ca/assets/images/headshot.jpg
gh variable list
```

Paste everything back. Expected: the manifest lists `images/headshot.jpg` and `resume.pdf`; both
curls return `403` or `404` (nothing published yet, since OAC can't list the bucket); `gh variable list`
shows `VITE_SITE_URL` = `https://iwamototech.ca`. A `200` means media was synced before: tell the
agent, because B1's expected upload list then changes and the old objects stay live until replaced.

**Agent:** record the answers and inventory in this plan under "Task 0 results" (append), and adjust
Task 6's values. No AWS credentials needed for anything in Part A.

### Task 0 results (2026-12-02)

Decisions: the owner approved the recommended default for every question (relayed by the
orchestrator).

| #   | Decision                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Public resume PDF: no phone number and no personal email. Point to the contact form (or a role alias). Document properties contain nothing personal beyond the name. The owner supplies the redacted PDF in B0.                     |
| Q2  | Only screenshots the owner owns or may show publicly (no client data, internal URLs, names or emails). None have been supplied yet, so Task 6 adds no experience/project entries and keeps only the guard test. Zero is acceptable. |
| Q3  | Keep the name, describe the photo: `Christopher Iwamoto in a navy suit and striped tie, outdoors in front of a brick building` (written from the current `assets/images/headshot.jpg`; orchestrator checked it against the photo).  |
| Q4  | A designed 1200×630 JPEG card, ≤ 300 KB, at `assets/images/share.jpg`. Alt: `Christopher Iwamoto, Full-Stack Developer`. The owner supplies the card in B0.                                                                         |
| Q5  | Yes, re-export the 4000×6000 headshot with `pnpm assets:prepare` in B0.                                                                                                                                                             |
| Q6  | NVDA first, then Narrator with Edge.                                                                                                                                                                                                |

Inventory (agent, read-only, from the main checkout): `assets/publish.json` lists
`images/headshot.jpg` and `resume.pdf`; `assets/resume.pdf` is 74,232 bytes;
`assets/images/headshot.jpg` is 4000×6000, 903,034 bytes, with an APP1 EXIF segment. The live
`curl` checks, `aws --version` and `gh variable list` still need the operator (B0).

Added scope (owner request): ASCII-only page copy, Task 7.

### Implementation notes (Part A, 2026-12-02, recorded by the orchestrator)

Tasks 1–8 Step 5 done (<pre-purge commit> … <pre-purge commit>); full gate passes. Deviations from the steps below:

- Task 4: the preload `href` is the 960 px AVIF (matches `type="image/avif"`), not the JPEG fallback; React drops `href` when `imageSrcSet` is set anyway.
- Task 4: `vite.config.ts` imports `./src/lib/imageVariants.ts` with its extension (Vite's native config loader warns without it).
- Tasks 2–3: both scripts call `sharp.cache(false)`; otherwise sharp holds input files open and Windows temp-dir cleanup fails with EPERM. Tests read sharp output from buffers.
- Task 2: the lockfile also records sharp as the optional peer of the backend's webpack minimizer.
- Task 8 Step 5: the separate review was a self-review by the implementer (fixes in <pre-purge commit>), not a subagent review. Run `/code-review` before merging if a separate pass is wanted.
- Measured on a scratchpad copy of the headshot: prepared original 1600×2400, 270.6 KiB, no metadata; largest variant 85.9 KiB (WebP 1600/2400); `headshot.w960.jpg` 81.0 KiB.

### Security review resolutions (differential review of <pre-purge commit>..<pre-purge commit>, 2026-12-02)

| Finding                                                      | Outcome                                                             | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 metadata check skipped AVIF/GIF/HEIC/TIFF                 | Fixed (<pre-purge commit>, then <pre-purge commit> after re-review) | Re-review found the extension lists bypassable (EXIF JPEG named `.jfif`, `.jpe`, `.avifs`, `.apng` was published). Now two layers: (1) allowlist: only `jpg, jpeg, png, webp, avif, gif, svg, pdf` are publishable; other image extensions get "export as JPEG or PNG, then `pnpm assets:prepare`", anything else "not a publishable type"; (2) content check: every listed file except `.svg` goes through `sharp().metadata()`, and anything sharp decodes is refused for EXIF/XMP/IPTC/comments whatever its name (an EXIF JPEG saved as `fake.pdf` is refused). Prebuilt sharp 0.35.6 has no PDF decoder (probe: `format.pdf.input` all false), so real PDFs pass and their properties are checked by hand (B0). TIFF stays refused: its EXIF reports `exif:false`. Defended: a metadata-free image named `.pdf` is still published; it leaks nothing and only breaks its own display. |
| F2 PNG text chunks, JPEG `COM`, GIF comments                 | Fixed in part (<pre-purge commit>); rest defended                   | PNG tEXt/iTXt/zTXt show up in sharp's `metadata().comments` and are now refused. sharp does not expose JPEG `COM` or GIF comment blocks; no custom parser was added. Defended: inputs are the owner's own files, `assets:prepare` strips both (tested), and `assets/README.md` says to prepare photos and screenshots before listing them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| F3 frontend needs variants before release; passes not atomic | Defended, documented (<pre-purge commit>)                           | Part B already orders B2 sync → B3 verify → G2 → B4 release. Re-running `assets:sync` is idempotent (variants take their source's mtime; `s3 sync` uploads only missing or changed files), so a partial sync is completed by re-running. README › Releasing and `assets/README.md` now say to sync before releasing a frontend that uses variants. No `release:verify` network check was added.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| F4 `sharp` missing from `allowBuilds`                        | Fixed (<pre-purge commit>)                                          | `sharp: false` added; `pnpm install --frozen-lockfile` stays clean.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| F5 WebP `w960` variant encoded twice                         | Fixed (<pre-purge commit>)                                          | `imageVariants()` skips the fallback when its format is already a modern format; B1's expected count is updated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| (follow-up) SVG originals are published unchecked            | Defended; content bypass fixed after 2nd re-review                  | No content entry or `publish.json` line references an SVG, and the manifest is owner-written and explicit, so an SVG is published only if the owner lists one. If one is ever added, strip `<metadata>`/editor attributes first; the csp-logging plan's CSP limits script in it. The 2nd re-review found the `.svg` skip let an EXIF JPEG renamed `fake.svg` through; the skip is removed, so `.svg` files go through the same content check (real SVGs decode as `format: 'svg'` with no EXIF and pass; <pre-purge commit>). Side effect: sharp can't read an SVG with neither a `viewBox` nor a width and height, so such an SVG is now refused; both READMEs say so, and the favicon passes. A metadata-free image named `.pdf` remains accepted (reviewer agreed).                                                                                                                     |

---

## Task 1: Shared variant naming

**Files:**

- Create: `frontend/src/lib/imageVariants.ts`
- Test: `frontend/src/lib/imageVariants.test.ts`

**Interfaces:**

- Produces (no imports in this file; erasable TypeScript only, so Node can strip it):

```ts
export const IMAGE_WIDTHS: readonly [480, 960, 1600, 2400];
export const FALLBACK_WIDTH: 960;
export type VariantFormat = 'avif' | 'webp' | 'jpg' | 'png';
export const MODERN_FORMATS: readonly ['avif', 'webp'];
export const VARIANT_NAME: RegExp; // /\.w\d+\.(?:avif|webp|jpg|png)$/
export interface ImageVariant {
  path: string;
  width: number;
  format: VariantFormat;
}
/** jpg|jpeg → 'jpg', png → 'png', webp → 'webp'; anything else (incl. upper case, URLs) → undefined */
export function fallbackFormat(path: string): VariantFormat | undefined;
export function variantPath(path: string, width: number, format: VariantFormat): string;
/** 4 widths × MODERN_FORMATS, then the fallback at FALLBACK_WIDTH; [] when fallbackFormat is undefined */
export function imageVariants(path: string): ImageVariant[];
/** For a variant path, the sources it may come from, in order .jpg, .jpeg, .png, .webp; [] otherwise */
export function variantSources(path: string): string[];
```

- [x] **Step 1: Write the failing tests**

- `it('names variants next to their source')`: `variantPath('images/headshot.jpg', 480, 'avif')` → `'images/headshot.w480.avif'`; `variantPath('a.b.png', 960, 'png')` → `'a.b.w960.png'`.
- `it('lists AVIF and WebP at every width plus one fallback')`: `imageVariants('images/x.jpeg')` has 9 entries; the first is `{ path: 'images/x.w480.avif', width: 480, format: 'avif' }`; the last is `{ path: 'images/x.w960.jpg', width: 960, format: 'jpg' }`. `imageVariants('y.png').at(-1)?.format` is `'png'`.
- `it('publishes other media without variants')`: `imageVariants(p)` is `[]` for `'resume.pdf'`, `'logo.svg'`, `'anim.gif'`, `'photo.JPG'`, `'https://cdn.example.com/a.jpg'`.
- `it('recognises reserved variant names')`: `VARIANT_NAME` matches `'a.w480.avif'`, `'dir/a.w2400.jpg'`; not `'a.avif'`, `'w480.jpg'`, `'a.w480.gif'`.
- `it('maps a variant back to its possible sources')`: `variantSources('images/a.w960.avif')` → `['images/a.jpg', 'images/a.jpeg', 'images/a.png', 'images/a.webp']`; `variantSources('images/a.jpg')` → `[]`.

- [x] **Step 2: Run and see them fail**

Run: `pnpm --filter @portfolio/frontend exec vitest run src/lib/imageVariants.test.ts`
Expected: FAIL, cannot resolve `./imageVariants`.

- [x] **Step 3: Implement** `imageVariants.ts` to the interface above (string slicing on the last `.`; no `path` module, it must run in the browser too).

- [x] **Step 4: Run and see them pass**, then check Node can import it:

Run: `pnpm --filter @portfolio/frontend exec vitest run src/lib/imageVariants.test.ts` → 5 passed.
Run: `node -e "import('./frontend/src/lib/imageVariants.ts').then(m => console.log(m.imageVariants('a.jpg').length))"` → prints `9`, no warning.

- [x] **Step 5: Commit**

```bash
git add frontend/src/lib/imageVariants.ts frontend/src/lib/imageVariants.test.ts
git commit -m "feat(media): define responsive image variant names"
```

---

## Task 2: `assets:sync` generates variants, rejects metadata and sets content types

**Files:**

- Modify: `package.json` (root `devDependencies`: `pnpm add -D -w sharp@^0.35.6`), `pnpm-lock.yaml`
- Modify: `scripts/assets-sync.mjs`
- Test: `scripts/assets-sync.test.mjs`

**Interfaces:**

- Consumes (Task 1): `imageVariants`, `VARIANT_NAME` via `import … from '../frontend/src/lib/imageVariants.ts'`.
- Produces:

```js
/** Now async. Same options as before. */
export async function publishAssets({ assetsDir, aws, stack, prune, dryRun, log }): Promise<void>;
/** Writes every variant of one source into stagingDir; each file gets mtime = source mtime. */
export async function generateVariants({ source, name, stagingDir, mtime }):
  Promise<Array<{ name: string, width: number, bytes: number }>>;
```

- [x] **Step 1: Add the dependency**

Run: `pnpm add -D -w sharp@^0.35.6`
Expected: installs `sharp` and one `@img/sharp-*` platform package without a build-script prompt
(sharp 0.35 ships no `install` script, so `allowBuilds` needs no entry). If pnpm refuses the
version because of its minimum release age, use `^0.35.5` and note it in the commit message.

- [x] **Step 2: Write the failing tests** (update the fixture first)

Fixture changes: `fixture(t)` becomes `async`. `images/photo.png` is a real 3000×2000 PNG from
`sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#0f766e' } }).png().toFile(…)`
(this takes a moment; 3000 px exercises every width). Its mtime stays `1_700_000_000`. The aws
mock's staged-file assertion compares bytes with `readFileSync(file)` instead of the string
`'approved'`. Every existing test `await`s `publishAssets` and uses `await assert.rejects(…)` in
place of `assert.throws`.

Existing tests to update:

- `publishes only approved files and skips deletion by default`: now 5 calls (`describe-stacks`, three `s3 sync`, `create-invalidation`). Every `s3` call has `--no-follow-symlinks` and no `--delete`; the last call is `create-invalidation`.
- `requires explicit pruning and skips invalidation during a dry run`: 4 calls; every `s3` call has `--delete` and `--dryrun`.

New tests (the file uses top-level `test(…)`, not `it(…)`; follow the file):

- `it('stages every variant of an approved image next to the original')`: in the mock, the staged `images/` listing (sorted) equals `['photo.png', ...imageVariants('images/photo.png').map(v => basename(v.path))]` sorted; `images/photo.w2400.avif` is 2400 px wide (`sharp(…).metadata()`), `images/photo.w960.png` is a PNG, and every variant's `mtimeMs` equals the source's.
- `it('uploads AVIF and WebP with explicit content types')`: the three `s3` calls are exactly, in order, `[…base, '--exclude', '*.avif', '--exclude', '*.webp']`, `[…base, '--exclude', '*', '--include', '*.avif', '--content-type', 'image/avif']` and `[…base, '--exclude', '*', '--include', '*.webp', '--content-type', 'image/webp']`, where `base` is `['s3', 'sync', <staging>, 's3://fixture-bucket/assets/', '--no-follow-symlinks', '--cache-control', 'public,max-age=86400']`.
- `it('logs each generated variant with its size')`: `log` received a line matching `/^Generated images\/photo\.w480\.avif \(\d+(\.\d)? KiB\)$/` for every variant.
- `it('refuses images that carry EXIF, XMP or IPTC before AWS')`: replace `photo.png` with a JPEG written via `.withExif({ IFD0: { Copyright: 'test' } })` and list it; `publishAssets` rejects with `/metadata.*images\/photo\.jpg.*assets:prepare/i`; `calls.length === 0`.
- `it('rejects reserved variant names, colliding stems and upper-case image extensions')`: each of `['images/photo.w480.avif']`, `['images/photo.png', 'images/photo.jpg']` (both files exist), `['images/PHOTO.JPG']` rejects with `/invalid media path|collides/i` and `calls.length === 0`.
- `it('reports an unreadable image before AWS')`: `images/photo.png` containing the text `not an image` rejects (sharp's error message is passed through, prefixed with the file name), `calls.length === 0`.

- [x] **Step 3: Run and see them fail**

Run: `node --test scripts/assets-sync.test.mjs`
Expected: the new and updated tests fail; `rejects absolute paths…`, `does not follow directory links…` and the empty-manifest test still pass once awaited.

- [x] **Step 4: Implement**

In `listMedia`, after the existing checks: reject names matching `VARIANT_NAME`, names whose
extension is an upper/mixed-case image extension (`/\.(jpe?g|png|webp|avif|gif)$/i` matches but
the lower-case form differs), and collisions where two sources map to the same lower-cased variant
path ("Image variant collides: …"). Then, still before `describe-stacks`, for each source with
variants read `sharp(source).metadata()` and throw
`Remove metadata (exif, xmp) from images/photo.jpg before publishing: pnpm assets:prepare <input> <output>`
listing whichever of `exif`/`xmp`/`iptc` are present. Errors from `sharp` are rethrown as
`<name>: <message>`. In `publishAssets`, after copying each source, call `generateVariants` and log
`Generated <name> (<KiB, one decimal> KiB)` per variant. Replace the single `s3 sync` with the three
passes from the test, each with `--delete`/`--dryrun` as before. `generateVariants` uses the
encoder settings in Global Constraints and `utimesSync(target, mtime, mtime)` (seconds). The CLI
block wraps `await publishAssets(…)` in the existing `try`.

- [x] **Step 5: Run and see them pass**

Run: `pnpm test:tools`
Expected: 41 tests pass (35 + 6 new; the two updated tests keep their names), 0 failures.

- [x] **Step 6: Commit**

```bash
git add package.json pnpm-lock.yaml scripts/assets-sync.mjs scripts/assets-sync.test.mjs
git commit -m "feat(media): generate AVIF/WebP variants and refuse image metadata in assets:sync"
```

---

## Task 3: `pnpm assets:prepare`

**Files:**

- Create: `scripts/assets-prepare.mjs`
- Test: `scripts/assets-prepare.test.mjs` (picked up by `test:tools`' `scripts/*.test.mjs`)
- Modify: `package.json` (`"assets:prepare": "node scripts/assets-prepare.mjs"`)

**Interfaces:**

```js
/** Auto-orients, caps at 2400 px, strips metadata, encodes by output extension. Never overwrites. */
export async function prepareImage(input: string, output: string): Promise<{ width: number, height: number, bytes: number }>;
```

CLI: `pnpm assets:prepare <input> <output>`; any other arity prints
`Usage: pnpm assets:prepare <input> <output>` and exits 1. On success it prints
`Prepared <output> (<width>×<height>, <KiB> KiB)`.

- [x] **Step 1: Write the failing tests**

- `it('strips metadata and applies the EXIF orientation')`: input is a 300×200 JPEG with `.withExif({ IFD0: { Copyright: 'test' } }).withMetadata({ orientation: 6 })`. The output's `metadata()` has no `exif`, `xmp` or `iptc`, and its width/height are 200/300.
- `it('caps the long edge at 2400 pixels without enlarging')`: 4000×6000 → 1600×2400; 800×600 → 800×600.
- `it('encodes by the output extension')`: `.png` output has `format: 'png'`, `.webp` → `'webp'`, `.jpg` → `'jpeg'`; `.gif` rejects with `/jpg, jpeg, png or webp/`.
- `it('never overwrites an existing file')`: rejects with `/exists/`, the existing file's bytes unchanged.

- [x] **Step 2: Run and see them fail:** `node --test scripts/assets-prepare.test.mjs` → FAIL (module not found).
- [x] **Step 3: Implement** with the settings in Global Constraints; refuse when `existsSync(output)`, then write with `sharp(…).toFile(output)`.
- [x] **Step 4: Run and see them pass:** `pnpm test:tools` → 45 pass, 0 failures.
- [x] **Step 5: Commit**

```bash
git add package.json scripts/assets-prepare.mjs scripts/assets-prepare.test.mjs
git commit -m "feat(media): add assets:prepare to orient, cap and strip images before publishing"
```

---

## Task 4: Responsive `<picture>` in the frontend, dev fallback

**Files:**

- Create: `frontend/src/lib/responsiveImage.ts`, `frontend/src/lib/responsiveImage.test.ts`
- Create: `frontend/src/components/ui/Picture.tsx`, `frontend/src/components/ui/Picture.test.tsx`
- Modify: `frontend/src/components/ui/ImageContainer.tsx` (new `sizes?: string` prop, default `'100vw'`; renders `Picture`)
- Modify: `frontend/src/components/ui/Carousel.tsx` (slide `sizes`, thumbnails and lightbox use `Picture`, preload via `react-dom` `preload`)
- Modify: `frontend/src/pages/AboutPage.tsx` (headshot `sizes`)
- Modify: `frontend/vite.config.ts` (`localMedia` variant fallback)
- Test: `frontend/src/components/ui/Carousel.test.tsx`, `frontend/src/test/localMedia.test.ts`, `frontend/src/prerender.test.tsx`

**Interfaces:**

- Consumes (Task 1): `fallbackFormat`, `imageVariants`, `IMAGE_WIDTHS`, `FALLBACK_WIDTH`, `VARIANT_NAME`, `variantSources`.
- Produces:

```ts
// lib/responsiveImage.ts (uses assetUrl)
export interface ResponsiveImage {
  /** fallback URL, e.g. /assets/images/a.w960.jpg */
  src: string;
  sources: Array<{ type: 'image/avif' | 'image/webp'; srcSet: string }>;
}
export function responsiveImage(path: string): ResponsiveImage | undefined;

// components/ui/Picture.tsx
export interface PictureProps {
  src: string; // relative to /assets/ or absolute
  alt: string;
  sizes: string;
  className?: string;
  /** eager + fetchPriority high + AVIF preload during render (SSR too) */
  priority?: boolean;
  onError?: () => void;
}
export function Picture(props: PictureProps): JSX.Element;
```

- [x] **Step 1: Write the failing tests**

- `responsiveImage.test.ts › it('builds AVIF and WebP srcsets with a fallback')`: for `'images/a.jpg'`, `src` is `'/assets/images/a.w960.jpg'`; `sources[0]` is `{ type: 'image/avif', srcSet: '/assets/images/a.w480.avif 480w, /assets/images/a.w960.avif 960w, /assets/images/a.w1600.avif 1600w, /assets/images/a.w2400.avif 2400w' }`; `sources[1].type` is `'image/webp'`. `responsiveImage('resume.pdf')` and `responsiveImage('logo.svg')` are `undefined`.
- `Picture.test.tsx › it('renders AVIF and WebP sources before the fallback img')`: `<picture>` children in order `source[type="image/avif"]`, `source[type="image/webp"]`, `img`; both sources carry `sizes="4rem"`; the img has `src="/assets/a.w960.jpg"`, `loading="lazy"`, `decoding="async"`, the alt and the className.
- `Picture.test.tsx › it('renders a plain img for media without variants')`: `src="logo.svg"` → no `picture`, `img[src="/assets/logo.svg"]`.
- `Picture.test.tsx › it('preloads a priority image as responsive AVIF')`: `renderToString(<Picture priority src="images/h.jpg" alt="x" sizes="12rem" />)` matches `/<link rel="preload" as="image"[^>]*imagesrcset="[^"]*\/assets\/images\/h\.w480\.avif 480w/i`, includes `type="image/avif"`, and the img has `loading="eager"` and `fetchpriority="high"` (case-insensitive).
- `Carousel.test.tsx` update: `'hides controls for a single image'` expects `src` `'/assets/a.w960.jpg'`.
- `Carousel.test.tsx › it('preloads the neighbouring slides as responsive AVIF')`: after rendering three images, `document.head` contains `link[rel="preload"][as="image"]` whose `imagesrcset` contains `/assets/b.w480.avif 480w` and one containing `/assets/c.w480.avif 480w`. Clear `document.head` in this test's cleanup.
- `localMedia.test.ts`: add `photo.jpg` (any bytes) to the fixture. `it('serves the original for a variant that only exists in production')`: `/assets/photo.w960.avif` → 200, `content-type` `image/jpeg`, body = the jpg bytes. Add `'photo.w960.gif'`, `'missing.w960.avif'` and `'linked/outside.w960.jpg'` (with `outside.jpg` added to the sibling dir) to the 404 cases.
- `prerender.test.tsx › it('preloads the headshot as AVIF, not the original')`: `/about` head contains a `link[rel="preload"][as="image"]` whose `imagesrcset` includes `.w480.avif 480w`, and no `link[href="/assets/images/headshot.jpg"]`.

- [x] **Step 2: Run and see them fail**

Run: `pnpm --filter @portfolio/frontend test`
Expected: the new/updated tests fail; the rest of the 64 pass.

- [x] **Step 3: Implement**

`Picture` renders `<picture className="contents">` so existing absolute/`size-full` img classes keep
their containing block. For priority images call `preload(avif fallback-width URL, { as: 'image',
imageSrcSet, imageSizes: sizes, type: 'image/avif', fetchPriority: 'high' })` during render.
`ImageContainer` passes `onError={() => setFailed(true)}` as today. In `Carousel`, replace the
`new Image()` effect with `preload(…)` for the two neighbours (same options without
`fetchPriority`; non-responsive media: `preload(assetUrl(src), { as: 'image' })`), use
`CAROUSEL_SIZES = '(min-width: 1024px) 36rem, 100vw'` for the slide, `'4rem'` for thumbnails (alt
stays `''`) and `'100vw'` in the lightbox. In `localMedia`, when the requested path fails the
existing lookup and matches `VARIANT_NAME`, try `variantSources(urlPath)` in order through the
**same** `realpath` + containment + `isFile` checks, and use the original's extension for the
`Content-Type`. Import from `./src/lib/imageVariants` (no extension; Vite bundles the config).

- [x] **Step 4: Run and see them pass**

Run: `pnpm --filter @portfolio/frontend test && pnpm --filter @portfolio/frontend typecheck`
Expected: all pass (64 + the new ones; report the count), including every `hydrates without errors
or warnings` case (proves `<picture>` hydrates cleanly) and all axe tests.

- [x] **Step 5: Commit**

```bash
git add frontend/src frontend/vite.config.ts
git commit -m "feat(frontend): serve AVIF/WebP srcsets through <picture> and preload them"
```

---

## Task 5: Social share image (#19)

**Files:**

- Modify: `frontend/src/content/types.ts` (`ShareImage`, `SiteConfig.shareImage?`)
- Modify: `frontend/src/content/site.ts` (value from Task 0 Q4)
- Modify: `frontend/src/lib/assetUrl.ts` (`absoluteAssetUrl`)
- Modify: `frontend/src/components/seo/PageMeta.tsx` (image tags; remove the `TODO(seo)`)
- Test: `frontend/src/components/seo/PageMeta.test.tsx`

**Interfaces:**

```ts
export interface ShareImage extends ImageAsset {
  width: number;
  height: number;
}
// SiteConfig gains: shareImage?: ShareImage;
// site.ts: shareImage: { src: 'images/share.jpg', alt: '<Q4 answer>', width: 1200, height: 630 }

/** Absolute media URL: absolute assetUrl() results pass through; otherwise joined to siteUrl; undefined without one. */
export function absoluteAssetUrl(path: string, siteUrl?: string): string | undefined;
// default for siteUrl: SITE_URL (import from ./siteUrl)
```

`PageMeta` gains an optional `image?: ShareImage | null` prop (default `site.shareImage`; `null`
disables, for tests).

- [x] **Step 1: Write the failing tests** in `PageMeta.test.tsx`

- Update `renders title, description, Open Graph and Twitter tags`: `twitter:card` is now `'summary_large_image'`, and add `og:image` = `'https://example.com/assets/images/share.jpg'`, `og:image:width` `'1200'`, `og:image:height` `'630'`, `og:image:alt` = `site.shareImage!.alt`, `twitter:image` = the same URL, `twitter:image:alt` = the alt.
- `it('falls back to a summary card without an absolute image URL')`: `siteUrl=""` → no `og:image`, no `twitter:image`, `twitter:card` `'summary'`.
- `it('omits image tags when the page has no share image')`: `image={null}` with a site URL → `twitter:card` `'summary'`, no `og:image`.
- `describe('helpers') › it('resolves media URLs for social cards')`: `absoluteAssetUrl('images/share.jpg', 'https://example.com')` → `'https://example.com/assets/images/share.jpg'`; `absoluteAssetUrl('https://cdn.example.com/x.jpg', 'https://example.com')` → unchanged; `absoluteAssetUrl('x.jpg', undefined)` → `undefined`.
- Extend `keeps every page description short and free of contact details` (or add a sibling test): `site.shareImage?.alt` has no email or phone match.

- [x] **Step 2: Run and see them fail:** `pnpm --filter @portfolio/frontend exec vitest run src/components/seo` → the new assertions fail.
- [x] **Step 3: Implement.** Image tags render only when `absoluteAssetUrl` returns a URL. Keep tag order: existing OG tags, then `og:image*`, then Twitter tags. `absoluteAssetUrl` reuses `assetUrl` and `absoluteUrl` (`'/assets/x'` joined as `https://example.com/assets/x`, no double slash).
- [x] **Step 4: Run** `pnpm --filter @portfolio/frontend test` → all pass, including `prerender.test.tsx` (it runs without `VITE_SITE_URL`, so no image tags there).
- [x] **Step 5: Agent validation (no AWS):** build with a site URL and inspect the HTML:

```sh
VITE_SITE_URL=https://iwamototech.ca pnpm --filter @portfolio/frontend build
for r in about experience projects contact; do
  echo "== $r"; grep -oE '<meta (property|name)="(og:image[^"]*|twitter:(card|image[^"]*))"[^>]*>' frontend/dist/$r/index.html
done
grep -c 'og:image' frontend/dist/index.html
```

Expected: each route has exactly one `og:image` = `https://iwamototech.ca/assets/images/share.jpg`,
width `1200`, height `630`, the alt, `twitter:card` `summary_large_image` and `twitter:image`. The
SPA shell `dist/index.html` count is `0` (unknown routes stay generic, which is fine).

- [x] **Step 6: Commit**

```bash
git add frontend/src
git commit -m "feat(seo): add og:image and a large Twitter card from the site share image"
```

---

## Task 6: Content media entries and alt-text guard

Values come from Task 0 (Q2–Q4). If Q2 has no screenshots, skip the experience/projects edits but
keep the guard test.

**Files:**

- Modify: `frontend/src/content/profile.ts` (headshot alt), `frontend/src/content/experience.ts`, `frontend/src/content/projects.ts` (`images: [...]`, paths `images/experience/<id>/<n>.<ext>` and `images/projects/<id>/<n>.<ext>`, matching `assets/README.md`)
- Create: `frontend/src/content/media.test.ts`

- [x] **Step 1: Write the failing test** `media.test.ts`, over every `ImageAsset` in `profile`, `experience`, `projects` and `site.shareImage`:

- `it('gives every image meaningful alt text')`: `alt.trim().length >= 5`; not matching `/^(image|picture|photo|screenshot|graphic) of\b/i`; not matching `/\.(jpe?g|png|webp|avif|gif)$/i`; no email/phone (reuse the regexes from `PageMeta.test.tsx`).
- `it('points at publishable media paths')`: `src` has no leading `/`, no `\`, isn't matched by `VARIANT_NAME`, and either `imageVariants(src).length > 0` or ends in `.svg`/`.gif`. `site.resumePath` ends in `.pdf`.
- `it('uses unique image paths per carousel')`: no duplicate `src` within one `images` array (React keys).

- [x] **Step 2: Run** `pnpm --filter @portfolio/frontend exec vitest run src/content/media.test.ts` → it fails on the current headshot alt only if Q3 changes it; otherwise add the Q2 entries first and watch the guard catch a deliberately bad alt (`'screenshot of app'`), then fix it.
- [x] **Step 3: Edit the content files** with the Task 0 values.
- [x] **Step 4: Run** `pnpm --filter @portfolio/frontend test` → all pass, including the axe suite (carousels now render on `/experience`/`/projects`).
- [x] **Step 5: Agent validation (no AWS):** list every media path the content references and compare it with the operator's manifest from Task 0:

```sh
grep -rhoE "(src|resumePath): '[^']+'" frontend/src/content | sort -u
```

Expected: every path is in the planned `assets/publish.json` (B0). Report any path missing from it.

- [x] **Step 6: Commit**

```bash
git add frontend/src/content
git commit -m "feat(content): add launch media entries with alt text and a content guard"
```

---

## Task 7: ASCII-only page copy (owner request)

User-visible copy uses no accented letters: "resume", not "résumé". This covers page text,
headings, alt text, aria-labels, meta/OG/Twitter titles and descriptions, JSON-LD, link text and
the prerendered output. Code identifiers, test fixtures that deliberately exercise Unicode input,
docs and third-party files are out of scope.

Inventory (2026-12-02, `[À-ɏ]` and combining marks over the repo, excluding
`node_modules`/build output):

| Hit                                                              | Action                                                       |
| ---------------------------------------------------------------- | ------------------------------------------------------------ |
| `frontend/src/components/layout/Header.tsx:36` "Download résumé" | Change to "Download resume" (the only copy hit)              |
| `frontend/src/components/contact/ContactForm.test.tsx:73,81`     | Keep: deliberately tests Unicode message input               |
| `frontend/src/test/localMedia.test.ts:22,57` "sample résumé"     | Keep: fixture bytes for the dev media server, never rendered |
| `backend/apps/contact/src/contact.lambda.spec.ts:11,14`          | Keep: deliberately tests Unicode contact input               |
| `README.md`, `ROADMAP.md`, `.gitignore`, older plans             | Keep: repository docs, not page copy                         |

No tracked file name or route contains a non-ASCII character; `resume.pdf` is already ASCII.

**Files:**

- Modify: `frontend/src/components/layout/Header.tsx`
- Create: `frontend/src/content/copy.test.ts`
- Test: `frontend/src/prerender.test.tsx`

- [x] **Step 1: Write the failing tests**

- `prerender.test.tsx › it.each([...prerenderPaths, '/does-not-exist'])('%s has no accented letters in its rendered copy')`: `(await render(path)).html.normalize('NFD')` does not match `/[̀-ͯ]/` (every accented Latin letter decomposes into a base letter plus a combining mark). This covers head tags, JSON-LD, attributes and text.
- `copy.test.ts › it('keeps accented letters out of content data')`: walk every string exported from `content/*.ts` (`site`, `profile`, `experience`, `projects`, `pages`, `pageSeo`), including alt text of images no route renders yet; each string's NFD form has no combining mark. The failure message names the offending path and string.

- [x] **Step 2: Run and see them fail:** `pnpm --filter @portfolio/frontend exec vitest run src/prerender.test.tsx src/content/copy.test.ts` → the rendered-copy test fails on every route (the header is shared); the data test passes (no hits in content data today).
- [x] **Step 3: Implement:** "Download résumé" → "Download resume".
- [x] **Step 4: Run** `pnpm --filter @portfolio/frontend test` → all pass.
- [x] **Step 5: Commit** `fix(content): use ASCII "resume" in page copy and guard rendered copy against accents`.

---

## Task 8: Docs, full gate, review, PR

**Files:**

- Modify: `README.md` (Development: one line on `pnpm assets:prepare`; command table rows for `assets:prepare`; a short "Images" paragraph under Editing content: variants are generated at publish time, `sizes`, the dev fallback, and that sources must be metadata-free)
- Modify: `assets/README.md` (variants are generated, never listed; `*.w<N>.<ext>` names are reserved; `pnpm assets:prepare` before listing a photo; `share.jpg` 1200×630)
- Modify: `ROADMAP.md` (#19 and #20 → 🔜 "code merged, publishes with #4"; Phase 2 lines likewise)

- [x] **Step 1:** Write the docs. `pnpm format`.
- [x] **Step 2: Full gate (no AWS):**

Run: `HOSTED_ZONE_ID=Z0123456789ABCDEFGHIJ pnpm check`
Expected: lint, format check, tool tests, typecheck, test, build and synth all pass.

- [x] **Step 3: Size and timing sanity (no AWS):** generate the real headshot's variants into the scratchpad and report sizes and elapsed time:

```sh
node -e "
import('./scripts/assets-sync.mjs').then(async ({ generateVariants }) => {
  const t = Date.now();
  const out = await generateVariants({ source: process.argv[1], name: 'images/headshot.jpg', stagingDir: process.argv[2], mtime: Date.now() / 1000 });
  for (const v of out) console.log(v.name, (v.bytes / 1024).toFixed(1) + ' KiB');
  console.log('ms', Date.now() - t);
})" "<prepared headshot path>" "<scratchpad>/variants"
```

Expected (budgets, per variant): w480 ≤ 60 KiB, w960 ≤ 150 KiB, w1600 ≤ 350 KiB, w2400 ≤ 700 KiB
for AVIF/WebP; the w960 JPEG fallback ≤ 250 KiB; under 30 s total. Over budget: report it; lowering
quality is an operator decision, not a silent change. (Needs the prepared file from B0 Step 2; if
it doesn't exist yet, run this step during B0.)

- [x] **Step 4:** `git commit -m "docs: describe the image pipeline and media preparation"`.
- [x] **Step 5:** Whole-branch review (superpowers:requesting-code-review); fix findings with tests.
- [x] **Step 6:** Push, open a PR to `main`, wait for CI. The owner reviews and merges; the agent never merges.

---

## Part B — First public sync and release (operator runs, results pasted back)

Run everything from the **main checkout** after the PR is merged: `git switch main && git pull --ff-only && pnpm install --frozen-lockfile`.
Git Bash forms are shown. In PowerShell, set the profile with `$env:AWS_PROFILE = 'admin'` and drop
the `AWS_PROFILE=admin` prefix. `aws login --profile admin` first if the session expired.

### B0: Prepare media locally (no AWS)

- [x] **Step 1:** Put the files in place: `assets/resume.pdf` (the Q1 version), the screenshots from
      Q2 under `assets/images/experience/<id>/` and `assets/images/projects/<id>/`, the share card from
      Q4. Export HEIC photos as JPEG first (sharp's prebuilt binaries can't decode HEIC).
- [x] **Step 2:** Prepare every photo/screenshot into its final path (sources outside `assets/` or
      renamed, since the tool never overwrites), for example:

```sh
pnpm assets:prepare ~/Pictures/headshot-original.jpg assets/images/headshot.jpg
pnpm assets:prepare ~/Pictures/share-card.jpg assets/images/share.jpg
```

Expected: `Prepared assets/images/headshot.jpg (1600×2400, … KiB)` per file. Errors:
`exists` → move the old file aside first; `Input file contains unsupported image format` → export
as JPEG/PNG; `Usage: …` → two arguments exactly.

- [x] **Step 3:** Write `assets/publish.json` listing exactly the sources (no variants), e.g.
      `{ "files": ["resume.pdf", "images/headshot.jpg", "images/share.jpg", "images/experience/odys/1.png"] }`.
- [x] **Step 4: Resume check.** Open `assets/resume.pdf` in the browser and check the text against
      Q1, then its document properties (title, author, subject, keywords). Paste the result of:

```sh
node -e "const s=require('fs').readFileSync('assets/resume.pdf','latin1');for(const m of s.matchAll(/\/(Author|Creator|Producer|Title|Subject|Keywords)\s*\(([^)]*)\)/g))console.log(m[1],'=',m[2]);console.log('bytes',s.length)"
```

**Agent:** flag anything personal beyond the name in the properties, and a size over 1 MB.

- [x] **Step 5: Local preview.** `pnpm dev`, open `http://localhost:5173/about`, `/experience`,
      `/projects`. Every image shows (the dev server serves originals for variant URLs), the resume
      button downloads the right file. Report anything missing.

### B1: Dry run and gate G1 (admin profile; changes nothing)

- [x] **Step 1:**

```sh
AWS_PROFILE=admin pnpm assets:sync --dry-run
```

Paste the complete output.

**Agent validates:**

- `Publishing approved media to s3://<bucket>/assets/` appears once.
- `Generated …` lines: 9 per JPEG/PNG source, 8 per WebP source (its fallback is already a modern format), none for AVIF/GIF, sizes within the Task 8 Step 3 budgets (share card's
  own file ≤ 300 KiB on disk).
- `(dryrun) upload:` lines: exactly the manifest files in the first pass, every `.avif` in the
  second, every `.webp` in the third. No `(dryrun) delete:` lines anywhere.
- No invalidation is attempted (dry run).

Known failures, before AWS: `Create assets/publish.json…` (missing manifest);
`must contain a files array` / `SyntaxError` (JSON shape, trailing comma);
`Invalid media path in assets/publish.json: "…"` (backslash, leading dot, README/publish.json, a
variant name, upper-case extension, duplicate); `Image variant collides` (`a.jpg` and `a.png`);
`ENOENT: no such file or directory, lstat …` (listed file missing or misspelled; names are
case-sensitive in S3); `Symbolic links are forbidden…` (a junction/OneDrive link: copy the real file
in); `Only regular files may be published`; `Remove metadata (…) from …` (run `assets:prepare`).
With AWS: `Unable to locate credentials` / `ExpiredToken` (run `aws login --profile admin`);
`Stack output SiteBucketName not found on PortfolioStack` (wrong `PORTFOLIO_STACK` in `.env`, or the
region in `infra/cdk.json`); `AccessDenied` on `DescribeStacks` or `ListObjectsV2` (wrong profile;
`aws sts get-caller-identity --profile admin` should show the administrator, not a prepare/execute
role session).

- [x] **Gate G1 (operator says "GO G1"):** the resume and every image are approved for public
      view, alt text is final, and the upload list matches. Everything after this step is public.

### B2: Publish (admin profile)

- [x] **Step 1:**

```sh
AWS_PROFILE=admin pnpm assets:sync
```

Paste the complete output. Expected: the same lines as B1 with `upload:` instead of
`(dryrun) upload:`, then exit 0 (the invalidation runs silently).

Known failures: `AccessDenied` on `PutObject` or `CreateInvalidation` → stop; the agent compares
the caller identity with README › Prerequisites (an IAM administrator). A failure part-way through
→ **don't rerun**; run the dry run (B1) and paste it: `s3 sync` only lists what's still missing,
and the agent decides whether a plain re-sync is safe (it is idempotent, but a changed manifest
or source would also publish those changes). Never add `--prune` to recover.

### B3: Verify the published media (agent, no AWS credentials)

```sh
SITE=https://iwamototech.ca
for p in resume.pdf images/headshot.jpg images/headshot.w480.avif images/headshot.w960.webp \
         images/headshot.w960.jpg images/share.jpg; do
  echo "== $p"; curl -sSI "$SITE/assets/$p" | grep -iE '^(HTTP|content-type|content-length|cache-control|x-cache|x-content-type-options)'
done
```

Expected for each: `HTTP/2 200`; `content-type` `application/pdf`, `image/jpeg`, `image/avif`,
`image/webp`, `image/jpeg`, `image/jpeg` respectively; `cache-control: public,max-age=86400`;
`x-content-type-options: nosniff`. Repeat for one variant per screenshot.

Known failures:

- **403/404 right after the sync:** CloudFront may have cached the earlier 403 for the missing
  object. Check `x-cache`; wait for the invalidation (`aws cloudfront list-invalidations
--distribution-id <DistributionId> --profile admin`, operator) to show `Completed`, then retry.
  `?v=` query strings don't bypass CloudFront here (`CACHING_OPTIMIZED` ignores the query string).
- **Wrong `content-type` (e.g. `binary/octet-stream`):** a re-sync won't fix it, because unchanged
  files aren't re-uploaded. The agent proposes a code fix with a test if the cause is in the
  script; for the existing objects, it proposes one `aws s3 cp s3://<bucket>/assets/<p>
s3://<bucket>/assets/<p> --metadata-directive REPLACE --content-type <type> --cache-control
public,max-age=86400` per object for the operator to review and run, followed by an invalidation.
- **Browsers still show the old file:** `max-age=86400` means up to a day in a browser that loaded it
  before; check in a private window.

- [x] **Gate G2 (agent reports all green, operator says "GO G2"):** media is live and correct.

### B4: Release the frontend

- [x] Follow [README › Releasing](../../../README.md#releasing) for the merged commit. The release
      deploys all of `main`, so check with the agent what else is merged and unreleased (for example
      the SES plan) before preparing the change set. This plan adds no infra changes: the change set
      should only update the site `BucketDeployment` custom resources. Anything else unexpected → stop
      and paste it. The alarms (#10) were released and verified on 2026-12-03 from `<pre-purge commit>` (see the
      alarms plan's rollout evidence), so they are not part of this change set.
- [x] Releasing before B2 won't page anyone: missing variants return 4xx, and the `-site-5xx-rate` alarm
      watches only 5xx. B2 still has to come first, because the page images would be broken.

### B5: Verify the live pages (agent, no AWS credentials; operator for debuggers)

```sh
SITE=https://iwamototech.ca
curl -sS "$SITE/about" | grep -oE '<link rel="preload" as="image"[^>]*>|<meta (property|name)="(og:image[^"]*|twitter:card)"[^>]*>|<source[^>]*>'
curl -sS -o /dev/null -w '%{http_code} %{content_type} %{size_download}\n' "$SITE/assets/images/share.jpg"
```

Expected: an AVIF `preload` with `imagesrcset`, two `<source>` tags (AVIF, WebP) for the headshot,
`og:image` = `$SITE/assets/images/share.jpg`, `twitter:card` `summary_large_image`, and the share
image `200 image/jpeg` ≤ 300 KiB. A stale page means the release's `/*` invalidation hasn't finished.

Operator: paste the result of [LinkedIn Post Inspector](https://www.linkedin.com/post-inspector/)
and the [Facebook Sharing Debugger](https://developers.facebook.com/tools/debug/) for
`https://iwamototech.ca/about` (title, description, image). They cache previews; use their
"re-scrape" after any fix.

- [x] Mark ROADMAP #4, #19 and #20 ✅ with the release commit, plus the Phase 1 media line and
      header ("awaiting media") and the Phase 2 lines. Remove the media item from `TODO.md`
      (agent, small docs PR or the #5 PR).

### Part B evidence (2026-12-03, recorded by the orchestrator)

**Task 0 Step 2 inventory.** `aws-cli/2.34.9`. Repository variables: `VITE_SITE_URL=https://iwamototech.ca`,
`HOSTED_ZONE_ID` and `PORTFOLIO_AWS_ACCOUNT` set. Both live media curls returned **200**, not the
expected 403/404: `resume.pdf` (74,232 B) and `images/headshot.jpg` (903,034 B) had been published on
2026-12-01 23:06 UTC from the local `assets/` copies (sizes matched byte for byte).

**Exposure found and closed.** The live resume carried a `mailto:` link to the owner's personal email
(contrary to Q1); its document properties were clean. The live headshot was the 4000×6000 original
with a 378-byte EXIF block (software Picasa, date 2020-11-14, no GPS). The owner replaced
`assets/resume.pdf` with a redacted export (72,681 B; no email, `mailto:` or `tel:`; only the LinkedIn
link remains) and prepared the headshot (1600×2400, 277,110 B, no EXIF/XMP/IPTC/ICC). B2 overwrote
both live objects in place on 2026-12-03. Copies downloaded or browser-cached before then can't be
recalled.

**B0–B3.** Manifest `["images/headshot.jpg", "resume.pdf"]`. B1 dry run: 9 generated variants, 11
uploads (3 / 4 AVIF / 4 WebP), no deletes; G1 given. B2 uploaded the same 11 files. B3: every object
`200`, correct `content-type`, `public,max-age=86400`, `nosniff`; resume without email/`mailto:`;
headshot without EXIF; G2 given. The share card (1200×630, 42,964 B, no metadata) was added to the
manifest afterwards; its dry run and sync uploaded only the 10 `share.*` files, and an unchanged
re-sync skipped every other object (idempotency confirmed live). The card's sync ran after B4, so
`share.jpg` returned 403 for the minutes between release and sync.

**B4.** The first production build (run `47178334617`, commit `<pre-purge commit>`) failed `pnpm check`:
`PageMeta.test.tsx` passed an explicit `undefined` to `absoluteAssetUrl`, whose default picked up the
release's `VITE_SITE_URL`. Nothing was packaged. PR #7 (`<pre-purge commit>`) made `siteUrl` required and added a
CI step running the frontend tests with `VITE_SITE_URL` set. Second build: run `47180320352`, commit
`<pre-purge commit>`, assembly SHA-256
`55bff94321e545e735ea6d284cf2cf064c65705829006894b091dde7a1ec2955`. Change set
`arn:aws:cloudformation:us-east-1:<account>:changeSet/portfolio-<pre-purge commit>-47180320352-44dcc28c/ad26a1fc-8a2f-44ea-a0b1-1352f291a42b`:
`Modify` on `SiteDeployShellCustomResource35592FBE` and `SiteDeployStaticCustomResource6BD5764C`
(`Custom::CDKBucketDeployment`, Replacement `Conditional`), nothing else. The first `release:verify`
ran before the freeze and correctly refused ("asset freeze is not in effect"); after
`FreezeAssets=true` it printed "Verified 6 frozen objects … and 6 change-set asset references". The
reviewed ARN was executed; `stack-update-complete`. Smoke: `/` → `200 https://iwamototech.ca/about`,
direct Lambda URL POST → `403`, one live contact message → one owner email. `FreezeAssets=false`
afterwards.

**B5.** `/about` serves one AVIF `preload` (`imageSrcSet` 480–2400, `fetchPriority="high"`), AVIF and
WebP `<source>` tags, `<img src="/assets/images/headshot.w960.jpg">` with the Q3 alt, `og:image`
(+ width 1200, height 630, alt), `twitter:card=summary_large_image`, `twitter:image` (+ alt); no
full-size headshot preload; 0 accented letters. `share.jpg` → `200 image/jpeg 42964 B`. Facebook
Sharing Debugger and LinkedIn Post Inspector both showed the card, title and description. Their
warnings: Facebook `fb:app_id` (only links a Meta app for analytics; not adopted) and LinkedIn
author/publish date (article properties; the pages are `og:type=website`). A
`<meta name="author">` tag was added in the docs PR for LinkedIn's author field; it ships with the next
release.

---

## Part C — Manual accessibility pass (#5), on the live site after B5

The agent can't run a screen reader. The operator runs each checklist and pastes results as
`route | step | heard | pass/fail`. Wording differs between screen readers; judge the **content**
(name, role, state), not the exact phrasing.

### C1: NVDA (Firefox or Chrome), then Narrator (Edge)

Setup: NVDA browse mode (NVDA+Space toggles focus mode). Keys: `H` headings, `D` landmarks,
`K` links, `B` buttons, `F` form fields, `G` graphics, `Tab`, NVDA+F7 elements list. Narrator:
Caps Lock+Space for scan mode, then `H`, `D`, `K`, `B`, `F`. Use the light theme first, then dark
(the toggle shouldn't change any announcement except the pressed button).

**Every route (start at `/about`, reload, then `Tab`):**

1. First `Tab`: "Skip to content, link". `Enter` moves to the main content.
2. Header: "Christopher Iwamoto, link"; "Full-Stack Developer, Hamilton, ON" (a pause, not
   "dot" or "middle dot"); "Color theme, grouping" with "Light theme / Dark theme / System theme,
   toggle button, pressed/not pressed"; "Download resume, link".
3. `D`: "Primary, navigation landmark", "main landmark", "content info landmark" (footer).
4. In the navigation: the current page link says "current page"; the section list is
   "<Page> sections, list"; the active section link says "current location".
5. Follow a navigation link: focus lands on the new page's heading and NVDA reads it
   ("Work Experience, heading level 1").

**/about:** `H` gives "About Christopher Iwamoto, heading level 1", then level-2 "Summary",
"Skills", "Education", "Interests", with level-3 skill/education card titles. `G` gives "graphic,
<Q3 alt>", once. Skill lists announce "<category>, list, N items".

**/experience and /projects (with screenshots):** per entry, a level-2 company/project heading and
a level-3 role. Each carousel: "<Company> images, carousel" (region), slide "1 of N, slide",
"graphic, <alt>", "View fullscreen, button", "Previous image, button", "Show image 1, button,
current", "Next image, button". Activate "Next image": NVDA announces the new slide ("2 of N"
and/or the new alt) without moving focus. Arrow keys on a control change the slide. "View
fullscreen" opens "dialog, <Company> images (fullscreen)"; `Escape` closes it and focus returns to
"View fullscreen". Thumbnails (if enabled) aren't announced as separate graphics.
Projects: external links say "link" with their label.

**/contact:** "Contact, heading level 1"; fields "Name, edit", "Email, edit", "Subject (optional),
edit", "Message, edit, multi line". The hidden "Website" field is never reached. Submit the empty
form with `Enter` on "Send message": **expected** — the first error is announced or focus moves to
the first invalid field. Known candidate finding: errors are linked by `aria-describedby` but
nothing announces them on submit (`ContactForm.tsx` sets state only). Don't send a real message
for this pass (it emails the owner and counts against WAF limits); the success path is covered by
`prerender.test.tsx`.

**/does-not-exist:** "Page not found, heading level 1", "Go home, link".

### C2: Contrast measurement (Chrome or Edge DevTools)

For each pair, inspect the element, click the color swatch in **Styles** and read the contrast
ratio, in light **and** dark themes. Paste `element | theme | ratio`.

| Element (where)                                                               | Requirement |
| ----------------------------------------------------------------------------- | ----------- |
| Body text `text-fg-soft` (About summary)                                      | ≥ 4.5:1     |
| `text-fg-muted` on page background (Card meta, footer)                        | ≥ 4.5:1     |
| `text-fg-muted` on `bg-surface-muted` (image captions)                        | ≥ 4.5:1     |
| Tag chips `text-fg-soft` on `bg-surface-muted`                                | ≥ 4.5:1     |
| Accent links/active section (`text-accent`)                                   | ≥ 4.5:1     |
| "Send message" (`text-on-accent` on `bg-accent`)                              | ≥ 4.5:1     |
| Error text (`text-red-700` / `dark:text-red-400`)                             | ≥ 4.5:1     |
| Focus outline (`--ring`) against the page background                          | ≥ 3:1       |
| Input borders (`border-line-strong`) against the surface                      | ≥ 3:1       |
| "View fullscreen" icon (white on `slate-950/60` over the **real screenshot**) | ≥ 3:1       |
| Lightbox caption `text-slate-300` on `slate-950/95`                           | ≥ 4.5:1     |

The over-image button sits on a semi-transparent background, so DevTools can't compute it. Use
the DevTools eyedropper (or the free Colour Contrast Analyser) on the lightest pixels behind the
icon in each screenshot. Also run **Lighthouse › Accessibility** once per route and paste any
failed audit.

### C3: Findings

- [ ] The agent turns each failure into a TDD task appended to this plan (failing test where jsdom
      can express it, e.g. focus moves to the first invalid field; a token change where it can't),
      fixes it on a branch, and it ships through the normal PR and release. Contrast token changes
      must keep the `index.css` claim "all text pairs ≥ 4.5:1" true.
- [ ] When every row passes, mark ROADMAP #5 ✅ (and the Phase 1 line), recording the date, screen
      readers/browsers and versions used.
