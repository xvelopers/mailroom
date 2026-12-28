# Mailroom

Mailroom is a self-hosted email dashboard and API for teams running multiple apps. It runs on Cloudflare Workers with D1 and R2, sends through Amazon SES, and receives replies through Cloudflare Email Routing.

[Run locally](#run-locally) · [Self-host on Cloudflare](#deploy-your-own-instance) · [REST API](docs/api.md) · [TypeScript SDK](docs/sdk.md) · [MCP](docs/mcp.md)

Each project has its own API keys, contacts, templates, domains and inbox. Authentication emails use `auth.<domain>`. Updates use `updates.<domain>` and include unsubscribe controls.

- Send sign-in codes and password resets immediately. Trigger onboarding or follow-up emails from events.
- Build localized templates visually or in HTML. Build [visual flows](docs/automation.md) with contact, segment, email and custom event triggers, branches, waits and conversion goals.
- [Send campaigns](docs/campaigns.md) to saved contacts and segments, CSV rows, direct recipients or [subscribers from your application](docs/campaign-audiences.md). Review recipients, compare A/B variants and measure conversions.
- [Compose and triage inbox mail](docs/inbox-tools.md) with attachments, assignments, shared notes, drafts, saved replies and optional AI assistance.
- [Manage project roles and integrations](docs/platform.md), including optional tracking, signed webhooks, Resend, Stripe events, signup forms and website chat.
- Manage topic preferences and handle delivery reports, bounces and complaints from SES through SNS.
- Verify sending domains, connect Cloudflare zones and reply to incoming messages in their original threads.
- [Forward messages and receive browser notifications](docs/deployment.md#inbox-notifications-and-forwarding). Choose recipients for each mailbox or forward a single message after previewing it.
- Follow a contact's delivery history, events, flows, inbox activity and topic preferences in one place.
- Connect an app through the [REST API](docs/api.md) or [MCP server](docs/mcp.md). Use idempotency keys to guard against duplicate sends and events.

## Run locally

You need Git, [Node.js 24](https://nodejs.org/) and npm. You can try the dashboard and preview emails without a Cloudflare or AWS account.

If you already have a checkout, start at `npm ci`. Skip `npm run db:seed:local` for an empty dashboard.

```sh
git clone https://github.com/xvelopers/mailroom.git
cd mailroom
npm ci
npm run setup:local
npm run db:migrate:local
npm run db:seed:local
npm run dev
```

### Sign in and preview your first email

1. Open [localhost:8787](http://localhost:8787), enter `admin@example.test` and select **Email me a link**.
2. Look for **Magic link for admin@example.test** in the terminal running `npm run dev`. Local sign-in prints the link there. No email is sent.
3. Open the link within 15 minutes and select **Continue to Mailroom**.
4. With the demo data, you'll see three projects. Open **Fieldwork → Templates → Welcome email**. The **Live preview** should show “Welcome to Fieldwork.”
5. In **Fieldwork → Flows → Getting started**, inspect the two paths after a one-day event wait. The example is paused. Choose **Test → Preview path** to simulate a timeout, then enter `workspace.created` under **Events received during waits** and preview again. No messages are sent. Try a segment with the attribute `plan` equal to `trial` to see two matching demo contacts.

Next time, run `npm run dev`. Wrangler keeps the local database and files under `.wrangler/`. After pulling new migrations, run `npm run db:migrate:local` before restarting.

### Local troubleshooting

`npm run setup:local` creates a private, Git-ignored `.dev.vars` with generated secrets. It preserves existing values. Check the [local settings](scripts/setup-local.mjs) when updating an older file and restart the server after editing it. Cloudflare uses `.dev.vars.example` for production secret prompts.

| Problem | What to check |
| --- | --- |
| No sign-in link in the terminal | Use an address listed in `ALLOWED_EMAILS` and check that `DEV_LOG_MAGIC_LINKS=1`. Keep sign-in links private. |
| Port 8787 is busy | Set `APP_URL=http://localhost:8791` in `.dev.vars`, run `npm run dev -- --port 8791` and open [localhost:8791](http://localhost:8791). |
| Missing database tables | Run `npm run db:migrate:local` from the repository root. |
| HTTP 503 at startup | Check that `APP_SECRET` is set to a generated secret. Example values are rejected. |
| Preview works but sending fails | Dashboard test sends use live delivery. Verify the provider and sender first. A test API key simulates delivery locally. |

## Deploy your own instance

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/xvelopers/mailroom)

For a fresh `workers.dev` installation, read the [button setup instructions](docs/deploy-button.md) first. The button requires a verified SES sender, Worker secrets, storage and an explicit production build command. The CLI steps below support custom domains and upgrades.

Follow the [deployment guide](docs/deployment.md) for the commands and required permissions. You can deploy directly from a fresh checkout after `npm ci`.

1. [Create Cloudflare storage](docs/deployment.md#1-create-storage). Record the account and D1 database IDs and the names of two private R2 buckets.
2. [Run `npm run setup:deploy`](docs/deployment.md#2-configure-this-installation) to save your installation settings in `.env.deploy`. Keep `wrangler.jsonc` unchanged.
3. [Prepare Amazon SES and SNS](docs/deployment.md#3-prepare-the-email-provider). Before email sign-in, verify the login sender and create the SES configuration set. In the SES sandbox, verify the administrator's email address too.
4. [Set Worker secrets and deploy](docs/deployment.md#4-set-worker-secrets-and-deploy). Run the checks and dry run, confirm the target account, apply remote migrations and deploy with the secrets file.
5. [Sign in and create a project](docs/deployment.md#5-create-your-first-project). Verify the sending domains before sending mail. [Receiving mail](docs/deployment.md#inboxes-receiving-mail), [forwarding and browser notifications](docs/deployment.md#inbox-notifications-and-forwarding) are optional.

Keep credentials out of `.env.deploy`. Never commit `.dev.vars`, `.env.deploy` or `secrets.json`.

## Connect your app or coding agent

Open **Project settings → API keys**. Start with **Test** and select **Create key**. Copy the key when it appears and store it privately as `MAILROOM_API_KEY`. Give each integration a separate [key with the permissions it needs](docs/api.md#authentication).

- **[REST API](docs/api.md)** — Set `MAILROOM_URL` to your installation's origin on the server. Verify the project and key permissions with `GET /v1/whoami`.
- **[Campaign API](docs/campaign-api.md)** — Open `/api-docs` on your installation, download `/openapi.json` or follow the [Next.js, Convex, Laravel, Python, Go and Rust examples](docs/campaign-examples.md).
- **[PHP campaign SDK](sdk/php/Campaigns.php)** — Use PHP 8.1+ with cURL to draft, review, schedule and cancel campaigns.
- **[TypeScript SDK](docs/sdk.md)** — Copy the [client](sdk/index.ts) into your server project and set the expected project slug.
- **[MCP](docs/mcp.md)** — Expand **Connect a coding agent (MCP)** and copy your Worker's `/mcp` URL. Call `verify_project` with the expected slug. [Registry publication](docs/mcp.md#publish-a-self-hosted-server) is optional.

The dashboard generates project slugs and template, flow, and topic keys from names. For example, two templates named “Welcome email” get `welcome-email` and `welcome-email-2`. Open **Advanced settings** during creation to choose a custom identifier. Renaming a resource keeps its identifier stable. You can copy it from the saved resource for use in integrations. These identifiers are public labels, separate from your secret API keys.

## Development and upgrades

Existing installations need migrations 0015 through 0018 before deploying this version. Existing project keys retain their permissions. Tracking, chat, signup forms, external webhooks, Stripe and AI assistance start disabled.

| Task | Command |
| --- | --- |
| Run type checks, build and tests | `npm run check` |
| Build the dashboard | `npm run build` |
| Check a configured deployment without uploading | `npm run deploy -- --dry-run` |
| Apply production migrations | `npm run db:migrate:remote` |
| [Upgrade an existing Worker](docs/deployment.md#upgrades) after migrations | `npm run deploy` |

## Project layout

| Path | Purpose |
| --- | --- |
| `src/index.ts` | HTTP, inbound email and scheduled jobs |
| `src/dashboard/` | React dashboard and authenticated routes |
| `src/routes/` | REST, MCP, authentication, webhooks and public pages |
| `src/services/` | Projects, sending, templates, contacts, sequences and inboxes |
| `src/lib/` | AWS, Cloudflare, DNS and template helpers |
| `migrations/` | D1 schema |
| `workers/inbox-relay.ts` | Optional inbound relay for other Cloudflare accounts |

See [Contributing](CONTRIBUTING.md) for development guidelines and [Security](SECURITY.md) for private reporting and deployment precautions.

## License

[MIT](LICENSE)
