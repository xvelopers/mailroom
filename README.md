# Mailroom

Mailroom is a self-hosted email dashboard and API for teams running multiple apps. It runs on Cloudflare Workers with D1 and R2, sends through Amazon SES, and receives replies through Cloudflare Email Routing.

[Run locally](#run-locally) · [Self-host on Cloudflare](#deploy-your-own-instance) · [REST API](docs/api.md) · [MCP](docs/mcp.md)

Each project has its own API keys, contacts, templates, domains and inbox. Authentication emails use `auth.<domain>`. Updates use `updates.<domain>` and include unsubscribe controls.

- Send sign-in codes and password resets immediately. Trigger onboarding or follow-up emails from events.
- Edit localized templates, preview variants and reorder a sequence while contacts are enrolled.
- Manage topic preferences and handle delivery reports, bounces and complaints from SES through SNS.
- Verify sending domains, connect Cloudflare zones and reply to incoming messages in their original threads.
- [Forward messages and receive browser notifications](docs/deployment.md#inbox-notifications-and-forwarding). Choose recipients for each mailbox or forward a single message after previewing it.
- Follow a contact's delivery history, events, sequences, inbox activity and topic preferences in one place.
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

Next time, run `npm run dev`. Wrangler keeps the local database and files under `.wrangler/`. After pulling new migrations, run `npm run db:migrate:local` before restarting.

### Local troubleshooting

`npm run setup:local` creates a private, Git-ignored `.dev.vars` with generated secrets. It preserves existing values. Compare an older file with [`.dev.vars.example`](.dev.vars.example) and restart the server after editing it.

| Problem | What to check |
| --- | --- |
| No sign-in link in the terminal | Use an address listed in `ALLOWED_EMAILS` and check that `DEV_LOG_MAGIC_LINKS=1`. Keep sign-in links private. |
| Port 8787 is busy | Set `APP_URL=http://localhost:8791` in `.dev.vars`, run `npm run dev -- --port 8791` and open [localhost:8791](http://localhost:8791). |
| Missing database tables | Run `npm run db:migrate:local` from the repository root. |
| HTTP 503 at startup | Check that `APP_SECRET` is set to a generated secret. Example values are rejected. |
| Preview works but sending fails | Sending real email, including test messages, requires Amazon SES and a verified sender. |

## Deploy your own instance

Follow the [deployment guide](docs/deployment.md) for the commands and required permissions. You can deploy directly from a fresh checkout after `npm ci`.

1. [Create Cloudflare storage](docs/deployment.md#1-create-storage). Record the account and D1 database IDs and the names of two private R2 buckets.
2. [Run `npm run setup:deploy`](docs/deployment.md#2-configure-this-installation) to save your installation settings in `.env.deploy`. Keep `wrangler.jsonc` unchanged.
3. [Prepare Amazon SES and SNS](docs/deployment.md#3-prepare-the-email-provider). Before email sign-in, verify the login sender and create the SES configuration set. In the SES sandbox, verify the administrator's email address too.
4. [Set Worker secrets and deploy](docs/deployment.md#4-set-worker-secrets-and-deploy). Run the checks and dry run, confirm the target account, apply remote migrations and deploy with the secrets file.
5. [Sign in and create a project](docs/deployment.md#5-create-your-first-project). Verify the sending domains before sending mail. [Receiving mail](docs/deployment.md#inboxes-receiving-mail), [forwarding and browser notifications](docs/deployment.md#inbox-notifications-and-forwarding) are optional.

Keep credentials out of `.env.deploy`. Never commit `.dev.vars`, `.env.deploy` or `secrets.json`.

## Connect your app or coding agent

Open **Project settings → API keys → Create key**. Copy the key when it appears and store it privately as `MAILROOM_API_KEY`. Use a separate key for each integration.

- **[REST API](docs/api.md)** — Set `MAILROOM_URL` to your installation's origin on the server. Call `GET /v1/checklist` to see what the project still needs.
- **[MCP](docs/mcp.md)** — Expand **Connect a coding agent (MCP)** and copy your Worker's `/mcp` URL. Call `get_status` to verify the project. [Registry publication](docs/mcp.md#publish-a-self-hosted-server) is optional.

## Development and upgrades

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
