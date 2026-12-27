# Deploy Mailroom

This guide covers deployment from your computer. For a new installation on `workers.dev` through Workers Builds, follow [Deploy to Cloudflare](deploy-button.md). For an existing installation managed from the command line, see [Upgrades](#upgrades).

For a new installation from the command line, [clone Mailroom](../README.md#run-locally) and run `npm ci` with Node.js 24 in the repository root. You can skip the local database and demo steps.

Have a Cloudflare account with Workers, D1 and R2, an AWS account with SES and SNS in the same region, and access to DNS for your sending domain. Decide where you'll host the dashboard and which administrator email address will receive the first sign-in link.

## 1. Create storage

Authenticate Wrangler, confirm the account, then create a D1 database and two private buckets. Use distinct names for each installation.

```sh
npx wrangler login
npx wrangler whoami
npx wrangler d1 create mailroom
npx wrangler r2 bucket create mailroom-assets
npx wrangler r2 bucket create mailroom-inbox
```

Record the account ID and D1 database ID. If Wrangler offers to edit `wrangler.jsonc`, decline the edit. The repository config is for local development. Keep the inbox bucket private because it holds raw messages and attachments.

## 2. Configure this installation

Run the wizard from the repository root.

```sh
npm run setup:deploy
```

The wizard writes a Git-ignored `.env.deploy` on your machine. It makes no cloud changes. Keep credentials for [step 4](#4-set-worker-secrets-and-deploy). To configure manually, copy [`.env.deploy.example`](../.env.deploy.example) to `.env.deploy` and replace the example values. Environment variables take precedence over the file.

| Setting | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Account that owns the Worker, D1 and R2. Also used for `INBOX_ACCOUNT_ID`. |
| `WORKER_NAME` | Name of the Worker that serves the dashboard and receives mail. Also used for `INBOX_WORKER`. |
| `D1_DATABASE_NAME`, `D1_DATABASE_ID` | Database name and UUID from the creation step. |
| `BRAND_ASSETS_BUCKET`, `INBOX_BUCKET` | Separate private R2 buckets for logos and incoming mail. |
| `APP_URL` | HTTPS origin with no path. Use a custom domain on your Cloudflare zone or `https://<worker>.<subdomain>.workers.dev`. |
| `ALLOWED_EMAILS` | Comma-separated addresses of trusted dashboard administrators. |
| `LOGIN_FROM` | A sender verified in the target SES region, optionally with a display name. |
| `AWS_REGION`, `SES_CONFIGURATION_SET` | SES region and a dedicated configuration set for Mailroom. |
| `ENABLE_WORKERS_AI` | Optional. Add `ENABLE_WORKERS_AI=1` after running the wizard to enable [AI reply suggestions](inbox-tools.md#optional-ai-suggestions). Omit it to keep suggestions disabled. |

On your computer, `npm run deploy`, `npm run db:migrate:remote` and `npm run cf -- …` generate an ignored `wrangler.deploy.json` before invoking Wrangler. Apply remote migrations separately before publishing. The [Workers Builds deployment command](deploy-button.md#opt-in-to-production-deployment) uses the provisioned resources and applies pending migrations automatically. The optional AI switch above applies to the command-line configuration.

A custom domain enables a route and disables workers.dev. The one-minute schedule handles sequences, campaigns, webhook delivery, domain verification and cleanup. Wrangler may print non-secret settings, including administrator addresses. Keep deployment logs private.

## 3. Prepare the email provider

Before requesting a sign-in link, select the region from `AWS_REGION` in the Amazon SES console.

1. [Verify the sender](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html) in `LOGIN_FROM` or its domain. This address sends dashboard sign-in links. You'll configure each project's sending domains later.
2. Create an empty configuration set with the exact name in `SES_CONFIGURATION_SET`. The first login email already uses this set. The wizard also prints an AWS CLI command for this step.
3. If the region is in the [SES sandbox](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html), verify the recipient address you'll use from `ALLOWED_EMAILS` too. [Google sign-in](#google-sign-in) is also available.

Use dedicated AWS credentials. Mailroom calls the following [SES v2 actions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sesv2.html) and [SNS actions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sns.html). Restrict them to the intended region, identities, configuration set and topic where supported.

- Account and sending use `ses:GetAccount` and `ses:SendEmail`.
- Domain management uses `ses:GetEmailIdentity`, `ses:CreateEmailIdentity`, `ses:PutEmailIdentityMailFromAttributes` and `ses:PutEmailIdentityConfigurationSetAttributes`.
- Configuration sets use `ses:GetConfigurationSet`, `ses:CreateConfigurationSet`, `ses:PutConfigurationSetSuppressionOptions`, `ses:GetConfigurationSetEventDestinations`, `ses:CreateConfigurationSetEventDestination` and `ses:UpdateConfigurationSetEventDestination`.
- Feedback setup uses `sns:CreateTopic`, `sns:SetTopicAttributes` and `sns:Subscribe` for `mailroom-ses-events`. Setup writes the topic policy, so reserve that topic for this installation.

## 4. Set Worker secrets and deploy

For a first deployment, create a private `secrets.json` in the repository root using the following structure. Replace every empty value. Use a password manager or a cryptographically secure generator to create two independent random values of at least 32 bytes each. Keep protected backups.

```json
{
  "APP_SECRET": "",
  "BETTER_AUTH_SECRET": "",
  "AWS_ACCESS_KEY_ID": "",
  "AWS_SECRET_ACCESS_KEY": ""
}
```

`APP_SECRET` protects product login secrets, unsubscribe links, engagement links and webhook URLs. `BETTER_AUTH_SECRET` protects dashboard sessions. Optional secrets include Google and Cloudflare credentials described below. An optional `ADMIN_API_KEY` grants unrestricted API access. Leave it unset unless you need a bootstrap key.

If you enable project integrations, store `RESEND_API_KEY` for Resend delivery and `MAILROOM_INTEGRATIONS` for Stripe and outbound webhook settings as Worker secrets. Configure only the integrations you use. Switching a project's delivery provider leaves dashboard sign-in, inbox messages, replies and manual forwards on SES. Workers AI uses a binding and needs no API key.

First, check the project and preview the deployment locally.

```sh
npm run check
npm run deploy -- --dry-run
```

Confirm the Cloudflare account, Worker, database and buckets match the settings from steps 1 and 2. The next commands update the remote database, publish the Worker with its secrets and list the configured secret names.

```sh
npm run db:migrate:remote
npm run deploy -- --secrets-file secrets.json
npm run cf -- secret list
```

The [Wrangler secrets file](https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code) supplies encrypted Worker secrets with the deployment. Remove the local file after saving a protected backup. For a single later change, use an interactive command such as `npm run cf -- secret put GOOGLE_CLIENT_ID`. Do not upload `.dev.vars`, put credentials in `.env.deploy`, or reuse a deployment API token as a runtime credential.

## 5. Create your first project

1. Open `/health` on your `APP_URL` and check for `{"ok":true}`. Open the dashboard and sign in with an address from `ALLOWED_EMAILS`. On a hosted instance, check that address's inbox for the link.
2. Go to **Platform settings → Run one-time setup**. This configures bounce suppression and the SNS feedback feed. Check the **Bounce/complaint feed** status after SNS confirms the subscription.
3. Choose **New project**. Enter a name, slug, root domain such as `example.com` and default language. Check the domain before selecting **Create project**. Mailroom starts SES setup immediately and can publish DNS records automatically if it has [Cloudflare access](#project-cloudflare-connections) to the zone.
4. Review **Sending domains**. For `example.com`, the two identities are `auth.example.com` and `updates.example.com`. If setup was interrupted, choose **Set up sending domains**. Add any missing DNS records at your provider, then choose **Check status** to verify both identities.
5. In **Project settings → API keys**, name a key, choose its permissions and select **Create key**. The default **Test · no delivery** simulates sends. Use **Read only** for the project checklist, **Send only** for live delivery or **Full project** for project management. Copy the key now. Check its identity with `GET /v1/whoami`. See the [REST guide](api.md) or [MCP guide](mcp.md).
6. To give a teammate inbox access, open **Team**, enter their email address, select **Support** and choose **Save access**. Share the dashboard login URL with them. Mailroom sends no automatic invitation. Reserve `ALLOWED_EMAILS` for administrators who manage every project.

You can send email while keeping your current incoming mail provider. Only [enable an inbox](#inboxes-receiving-mail) if you want Mailroom to receive mail. Review existing MX records before switching providers.

## Upgrades

Keep the existing account, Worker name, D1 and R2 bindings, origin, sender, allowlist and SES settings in `.env.deploy`. Keep using the deployed secrets. If an old installation has only `APP_SECRET`, add an independent `BETTER_AUTH_SECRET` before upgrading. Existing dashboard sessions will need to sign in again.

```sh
npm run cf -- d1 migrations list DB --remote
npm run deploy -- --dry-run
npm run db:migrate:remote
npm run deploy
```

Review the target and pending migrations before applying them. Back up D1, both private R2 buckets and the original secret values before schema changes. The deployment keeps existing Worker secrets. Migration 0016 adds inbox tools and searchable text. To include older messages in body search, use **Inbox settings → Search older messages → Index next batch** after deployment. [Search and indexing details](inbox-tools.md#find-a-message)

## Sender logos

In **Project settings → Sender logo**, upload a static BIMI SVG Tiny P/S logo or provide its public HTTPS URL. Mailroom stores uploads in the private R2 bucket configured as the `BRAND_ASSETS` binding, under `projects/<slug>/sender-logos/`. The dashboard shows the saved logo in the project switcher. Mailroom serves each uploaded version at a public HTTPS URL without an expiry, so replacing a logo leaves older URLs usable for existing BIMI records. Certificate URLs remain separate.

## Changing a domain or deleting a project

These controls require a platform administrator. Project members and setup links cannot use them.

- **Project settings → Project domain** changes the root domain. The admin API also accepts `PATCH /v1/products/:slug` with `{"domain":"example.com"}`. Mailroom keeps project data and keys, clears the previous Cloudflare connection and replaces both sending identities. Check the reply-to address and app URLs, verify the new domain under **Sending domains**, and turn on **Inbox** again if needed. Mailbox names and old messages are preserved.
- **Project settings → Delete project** requires the project slug and permanently removes the project, its keys, contacts, messages and other project data. File cleanup covers raw inbox mail and all uploaded sender logos. The scheduled Worker retries interrupted cleanup before the slug can be reused.

Neither action removes external SES identities, DNS records, Cloudflare routing rules or relay Workers. Review those separately at the provider.

Run `node scripts/test-project-settings.mjs` to exercise these actions with temporary local D1 and R2 storage.

## Google sign-in

Configure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in your local `.dev.vars`, or as Worker secrets for a deployed environment. Add `http://localhost:8787/api/auth/callback/google` and `https://mailroom.example.com/api/auth/callback/google` to the Google web client's authorized redirect URIs, replacing the example hostname with your own. The Google provider uses OpenID, email, and basic profile. Google must verify the signed-in email. Mailroom accepts administrators in `ALLOWED_EMAILS` and users granted a project role under **Team**.

Set `BETTER_AUTH_SECRET` to an independent random value of at least 32 characters. Existing installations with only `APP_SECRET` use a derived dashboard secret until an independent value is set. Changing that value invalidates Better Auth sessions.

## Project Cloudflare connections

Register a Cloudflare OAuth client with the redirect URI `https://mailroom.example.com/cloudflare/callback` and grant types `authorization_code` and `refresh_token`. Register the client with PKCE and token endpoint authentication `none`, or with `client_secret_basic`. Set `CLOUDFLARE_CLIENT_ID` as a Worker secret and set `CLOUDFLARE_CLIENT_SECRET` if using client secret authentication. Set `CLOUDFLARE_CONNECTION_KEY` to an independent, stable base64-encoded random 32-byte value. Keep this key in the deployment's secret store and back it up with the other deployment secrets.

The Cloudflare client needs `zone.read`, `dns.write`, `zone-settings.write` and `email-routing-rule.write`. Refresh tokens use `offline_access`. A private client serves members of the Cloudflare account that registered it. For users outside that account, [verify the client domain and make the client public](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/#private-and-public-clients).

In **Project settings → Cloudflare**, connect the account that owns the project's domain, choose the exact zone and save it. Reconnect to grant access again or to select the zone in a different account. Disconnect clears Mailroom's stored credentials. Existing DNS and Email Routing continue working. Cloudflare users can manage application grants in **Connected Applications**.

For zones in the deployment account you can instead set a scoped `CLOUDFLARE_API_TOKEN` Worker secret with Zone Read and DNS Edit permissions. Inboxes also need Email Routing Rules Edit and Zone Settings Edit. Automatic connection requires an exact match in `INBOX_ACCOUNT_ID`. Other accounts use OAuth. New databases start with no linked zones. Enabling the inbox is optional.

## Inboxes (receiving mail)

To compose or reply, verify the mailbox or its root domain in the same SES region as the Worker. A sending identity for `auth.example.com` or `updates.example.com` alone does not cover `support@example.com`. Compose and Reply support one recipient, rich text and up to three attachments totaling 5 MB. Replies use the original message's single Reply-To address or sender. Review the recipient before sending. If SES does not confirm acceptance, check delivery before sending another copy.

See [Working in the inbox](inbox-tools.md) for private drafts, saved replies, signatures, team assignments and internal notes. With [optional AI suggestions](inbox-tools.md#optional-ai-suggestions) enabled, choosing **Suggest a reply** shares up to 6,000 characters of the selected email with Cloudflare Workers AI. Review the suggestion before inserting it. Sending requires a separate action.

Open **Inbox → Inbox settings**, enter the first address and turn on the inbox. Mailroom verifies the saved account and exact zone before any DNS writes. When another provider's MX records exist, review the records and confirm the switch. When the first address already has a Cloudflare rule, review and confirm the routing change for that address.

Mailroom's primary Worker handles mail from zones in its own Cloudflare account (`INBOX_ACCOUNT_ID`). For another account, deploy a relay after saving the project's zone. Replace `example-app` with the project slug. The following command uses the current Wrangler authentication for Mailroom's D1 database. If that authentication cannot deploy to the zone's account, set `MAILROOM_RELAY_DEPLOY_TOKEN` to a separate Workers Scripts Write credential scoped to the destination account for this command.

```bash
node scripts/deploy-inbox-relay.mjs example-app
```

The relay streams the original mail into Mailroom over HTTPS with a project-specific secret. Mailroom accepts created addresses, including their plus tags. The relay deployment itself makes no routing or DNS changes. Open **Inbox → Inbox settings** after deployment to activate and verify the rules.

- Raw messages go to the private R2 bucket configured as `INBOX_BUCKET`. Never attach a public domain to it. D1 stores searchable text, private drafts, team notes and sent copies. Protect database exports accordingly.
- Locally, deliver a test message with `curl -X POST 'http://localhost:8787/cdn-cgi/local/email?from=a@example.com&to=hello%40yourdomain' --data-binary @message.eml`.
- Run `node scripts/test-project-cloudflare.mjs` to exercise project authorization, zone access, Inbox cutover, and relay delivery with a local database and simulated Cloudflare API.

## Inbox notifications and forwarding

Apply all pending migrations before deploying. Browser notifications and automatic forwarding start disabled. Once receiving is configured, sign in as an administrator and open **Inbox → Notifications & forwarding**.

### Browser notifications

For local development, `npm run setup:local` generates a Web Push key pair in `.dev.vars` if the setting is absent. For a hosted installation, generate a separate, stable VAPID pair once with `npm run push:prepare`. The command creates an ignored `secrets.push.json` containing only `INBOX_PUSH_KEYS`. Keep a private backup. For a first installation include that field in the secrets file from step 4. For an existing Worker that has no push keys yet, deploy the new code and secret together.

```bash
npm run deploy -- --secrets-file secrets.push.json
```

Keep the same keys on subsequent deployments. Rotating them requires each browser to reset the site's notification permission and subscribe again. Never put this value in Worker plaintext variables or a client bundle.

Choose **Turn on** in each browser and project. The [browser subscription](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe) needs HTTPS or localhost and explicit permission. On an iPhone or iPad, first add Mailroom to your Home Screen and launch it there. Alerts show a generic message. Opening one takes you to the protected message page. Each inbox supports up to 25 active browser subscriptions. Turning off one project's alerts leaves the others alone. Signing out or letting the session expire stops future deliveries for that session.

### Automatic forwarding

1. Verify each destination in [Cloudflare Email Routing](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/) in the account that receives the mail. Cloudflare enforces verification when a copy is forwarded.
2. If a separate relay Worker already receives this project's mail, deploy the primary Worker first, then run `node scripts/deploy-inbox-relay.mjs example-app --upgrade` with the correct project slug and the credentials described above. This keeps the existing relay name and secret. An older relay can still store messages and trigger push notifications.
3. Sign in as an administrator, choose a mailbox and add up to five external destinations, one at a time. Project setup links cannot change automatic forwarding. Each rule shows the most recent attempt. Remove a rule to stop sending future copies.

Mailroom stores the original before forwarding, including its attachments. Failed copies do not cause another attempt. Spam and messages with the Mailroom forwarding marker are excluded. Mailroom skips copies back to the sender and blocks destinations on domains managed by this installation. Removing a mailbox clears its rules. Changing the project domain clears both rules and subscriptions.

### Forward one message

Open a message and choose **Forward**. Review the recipient, optional note and plain-text preview, then confirm. Amazon SES sends one copy from the receiving mailbox using the same identity requirements as replies. Attachments, inline images and remote content are omitted. Use `npm run test:inbox` to exercise both forwarding modes and Web Push locally with simulated delivery.
