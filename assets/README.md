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

Pruning deletes remote files omitted from the manifest. Use a complete manifest for the target stack
and review the proposed deletions with `pnpm assets:sync --dry-run --prune` before running
`pnpm assets:sync --prune`. Dry runs leave S3 and CloudFront unchanged.

Expected files for the skeleton:

```
assets/
  resume.pdf
  images/
    headshot.jpg
    experience/<company>/<n>.jpg
    projects/<project>/<n>.jpg
```
