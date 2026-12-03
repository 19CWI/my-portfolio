# Local media (not committed)

Put images, PDFs and other media here. Everything in this folder except this README is gitignored.
The frontend refers to these files as `/assets/<path>`.

Create `assets/publish.json` with the relative paths of the regular files approved for public use.
Use `/` between path segments. Symlinks and junctions are rejected.

```json
{
  "files": ["resume.pdf", "images/headshot.jpg"]
}
```

Preview the upload, then publish the approved files to `s3://<site-bucket>/assets/`. A successful
publish invalidates `/assets/*` in CloudFront. Existing remote files omitted from the manifest are
kept during an ordinary sync.

```sh
pnpm assets:sync --dry-run
pnpm assets:sync
```

Run `pnpm assets:sync` before releasing a frontend that uses image variants: the pages request the
variants, and they exist only after a sync with the variant-generating script. Rerunning a sync is
safe: it uploads only missing or changed files, so it also completes one that stopped part-way.

Pruning deletes remote files omitted from the manifest. Use a complete manifest for the target stack
and review the proposed deletions with `pnpm assets:sync --dry-run --prune` before running
`pnpm assets:sync --prune`. Dry runs leave S3 and CloudFront unchanged.

## Images

List only source images. `pnpm assets:sync` generates AVIF/WebP variants (`<name>.w<width>.<ext>`)
at publish time and uploads them next to the source. Those names are reserved: don't list or create
files named like `photo.w480.avif`. Use lower-case extensions, and don't give two images the same
name with different extensions (`a.jpg` and `a.png`).

Only these file types can be published: `.jpg`, `.jpeg`, `.png`, `.webp`, `.avif`, `.gif`, `.svg`
and `.pdf`. The sync refuses any other extension. For other image extensions (`.jfif`, `.jpe`,
`.heic`, `.tiff`, …) it says to export the file as JPEG or PNG.

Published originals are uploaded byte for byte, so they must carry no EXIF, XMP or IPTC metadata
and no PNG text chunks (GPS, camera, author, tool, file path). The sync reads every listed file,
SVGs included, and refuses any that decodes as an image and carries these, whatever its extension
(a photo renamed to `.pdf` or `.svg` included). An SVG must be readable: give it a `viewBox` or a
width and height. PDFs that aren't images pass; check a PDF's document
properties yourself. The sync can't see JPEG or GIF comment blocks, so prepare each photo or
screenshot first, which strips all of these; the tool never overwrites:

```sh
pnpm assets:prepare ~/Pictures/headshot-original.jpg assets/images/headshot.jpg
```

The social card is `images/share.jpg`, a 1200×630 JPEG of at most 300 KB.

Expected files for the skeleton:

```
assets/
  resume.pdf
  images/
    headshot.jpg
    share.jpg
    experience/<company>/<n>.jpg
    projects/<project>/<n>.jpg
```
