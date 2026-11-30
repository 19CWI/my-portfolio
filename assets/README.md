# Local media (not committed)

Put images, PDFs and other media here. Everything in this folder **except this README** is gitignored.

`pnpm assets:sync` uploads this folder to `s3://<site-bucket>/assets/` and invalidates `/assets/*` in CloudFront.
The frontend refers to these files as `/assets/<path>` (see `frontend/src/lib/assetUrl.ts`).

Expected files for the skeleton:

```
assets/
  resume.pdf
  images/
    headshot.jpg
    experience/<company>/<n>.jpg
    projects/<project>/<n>.jpg
```
