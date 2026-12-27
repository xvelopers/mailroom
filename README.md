# Mailroom

Mailroom is a self-hosted email dashboard and API for teams running multiple apps. It runs on Cloudflare Workers with D1 and R2, sends through Amazon SES, and receives replies through Cloudflare Email Routing.

Each project has its own API keys, contacts, templates, domains and inbox. Authentication emails use `auth.<domain>`. Updates use `updates.<domain>` and include unsubscribe controls.

- Send sign-in codes and password resets immediately. Trigger onboarding or follow-up emails from events.
- Edit localized templates, preview variants and reorder a sequence while contacts are enrolled.
- Manage topic preferences and handle delivery reports, bounces and complaints from SES through SNS.
- Verify sending domains, connect Cloudflare zones and reply to incoming messages in their original threads.
- [Forward messages and receive browser notifications](docs/deployment.md#inbox-notifications-and-forwarding). Choose recipients for each mailbox or forward a single message after previewing it.
- Follow a contact's delivery history, events, sequences, inbox activity and topic preferences in one place.
- Connect an app through the [REST API](docs/api.md) or [MCP server](docs/mcp.md). Use idempotency keys to guard against duplicate sends and events.

## Run locally

Use Node.js 24 and npm. Local development works without AWS credentials or a Cloudflare account.

```sh
npm ci
npm run setup:local
npm run db:migrate:local
npm run db:seed:local
npm run dev
```

Open [localhost:8787](http://localhost:8787), enter `admin@example.test` and follow the sign-in link printed in the terminal. The optional seed command creates sample projects and message history. It sends no email.

`setup:local` creates an ignored `.dev.vars` with fresh secrets and keeps any existing file intact. To use a different local address, set `ALLOWED_EMAILS` in that file. If you already have a local installation, check [.dev.vars.example](.dev.vars.example) for required settings. A missing or example `APP_SECRET` returns HTTP 503. Local D1 and R2 data live under `.wrangler/`.

## Deploy your own instance

Follow the [Cloudflare and AWS setup guide](docs/deployment.md) to create storage, configure a sender and deploy the Worker. Keep the tracked `wrangler.jsonc` for local development. Deployment commands read private settings from `.env.deploy` or the environment and use Cloudflare Worker secrets for credentials.

The same Worker serves MCP at `/mcp`. Create a project key in **Project settings**, then open **Connect a coding agent**. Every installation can publish its own [MCP Registry listing](docs/mcp.md#publish-a-self-hosted-server).

| Task | Command |
| --- | --- |
| Run type checks, build and tests | `npm run check` |
| Build the dashboard | `npm run build` |
| Check a configured deployment without uploading | `npm run deploy -- --dry-run` |
| Apply production migrations | `npm run db:migrate:remote` |
| Deploy the configured Worker | `npm run deploy` |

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
