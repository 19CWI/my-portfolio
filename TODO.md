What you need to do

1. Finish the contact Lambda fix release: prepare and execute the update, then confirm one test
   submission produces one owner email. See the [AWS release checklist](README.md#aws-releases).
2. Delete the leftover site bucket from the old stack,
   `portfoliostack-sitesitebucket7ca177d5-hlj08wnax3vj`.
3. Put approved public media in `assets/`, list it in `assets/publish.json`, then preview the update
   with `pnpm assets:sync --dry-run`.

See [ROADMAP.md](ROADMAP.md) for everything after that.
