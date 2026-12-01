What you need to do

Follow the [AWS release checklist](README.md#aws-releases) to rehearse the rollout and apply the
reviewed change sets. Configure the owner and sender addresses in the AWS prepare session and
verify any new SES identities before testing delivery.

Put approved public media in `assets/`, list it in `assets/publish.json`, then preview the update
with `pnpm assets:sync --dry-run`.
