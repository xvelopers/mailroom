# Deploy a new Mailroom installation

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/xvelopers/mailroom)

Use this path for a **new installation** on `workers.dev`, with a production branch named `main`. For an existing installation, custom domain, separate staging environment or manual migrations, follow the [CLI deployment guide](deployment.md).

## Before you start

You need a Cloudflare account with Workers, D1 and R2 enabled, a GitHub account, and a verified AWS SES sender in the selected region. Check the [AWS and Cloudflare prerequisites](deployment.md) before provisioning. Cloudflare creates a repository in your account through [Deploy to Cloudflare](https://developers.cloudflare.com/workers/platform/deploy-buttons/). Keep that copy private if it contains administrator addresses.

## Configure the setup page

1. Choose a production Worker name, D1 database and two **separate private R2 buckets**. Replace all resource names ending in `-local`. Use new resources for this installation. Keep the bindings `DB`, `BRAND_ASSETS` and `INBOX`. Cloudflare fills in the database ID.
2. Enter the following public Worker settings. These can appear in the generated repository and deployment logs.
3. Enter the four secrets in the Worker secret fields. Generate `APP_SECRET` and `BETTER_AUTH_SECRET` independently, for example by running `openssl rand -hex 32` twice. Back them up privately. Supply `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` for the SES sender. Never paste secrets into the public settings, deploy command or build logs.

| Public setting | Value |
| --- | --- |
| `APP_URL` | Exact HTTPS origin `https://<worker>.<account-subdomain>.workers.dev` without a path. Find your account subdomain in Workers & Pages. |
| `ALLOWED_EMAILS` | Comma-separated dashboard administrator addresses. |
| `LOGIN_FROM` | A verified SES sender address, optionally including a display name. |
| `AWS_REGION` | The region containing that sender. |
| `SES_CONFIGURATION_SET` | The SES configuration set for delivery feedback. |
| `INBOX_WORKER` | Your selected Worker name. The deploy script sets the binding from the actual Worker name. |

## Opt in to production deployment

Keep the build command as `npm run build`. Set the **production deploy command** to the following, including both pairs of dashes.

```sh
npm run deploy -- --cloudflare-button
```

Use Node.js 24 or later. Disable preview builds for this installation. The deployment checks the [Workers Builds variables](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#default-variables) and requires `main`. If the build does not provide `CLOUDFLARE_ACCOUNT_ID`, set it in **Settings → Build → Build variables and secrets**. Ensure the build token can list Worker secret names, deploy the Worker and apply D1 migrations. Keep the deployment token separate from runtime secrets.

The script checks provisioned resources and the four secret names, builds a production-only Wrangler configuration, validates the bundle, applies pending migrations through the `DB` binding and deploys. Every subsequent production build repeats these steps. Review changes to `main` before merging. Migration changes can persist if deployment fails later.

If a check fails, correct the settings in your generated repository or Worker and retry the build. Missing secrets belong in **Settings → Variables and Secrets** on the Worker. Cloudflare only exposes their names to the check. It cannot verify that an SES key works or a secret is sufficiently random.

## Finish setup

Visit `/health` on the configured origin. Sign in with an allowed address and configure SES feedback, sending domains and any optional [inbox or Web Push settings](deployment.md). The button does not create AWS identities or change DNS records. Keep inbox storage private.

The ordinary `npm run deploy` command on your computer continues to use the [CLI workflow](deployment.md). It reads your own deployment settings and leaves remote migrations as a separate step.
