What you need to do

In infra/cdk.json, set ownerEmail and githubRepo. Synth currently warns that the email is a placeholder.
Run pnpm --filter @portfolio/infra cdk bootstrap, then pnpm run deploy. It has to be pnpm run deploy, because plain pnpm deploy is a built-in pnpm command.
Click the verification link AWS emails to ownerEmail.
Leave auto-reply off for now. Until AWS grants SES production access, it can only email verified addresses. Mail sent from a Gmail address through SES will also likely land in spam; a custom domain fixes that, and it's on the roadmap.
Put your media in assets/, then run pnpm assets:sync.
