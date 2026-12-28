# Integrating an app

Open **Project settings → API keys** in the Mailroom dashboard. Name the key and select **Create key**. Copy it now, as Mailroom only shows it once. In your app's server environment, set `MAILROOM_API_KEY` to the key and `MAILROOM_URL` to your installation's origin without a trailing slash. Keep the key out of client code.

Check the connection without sending mail. In a shell with those variables set, run the command for your platform.

```bash
curl -fsS "$MAILROOM_URL/v1/whoami" -H "Authorization: Bearer $MAILROOM_API_KEY"
```

```powershell
Invoke-RestMethod -Uri "$env:MAILROOM_URL/v1/whoami" -Headers @{ Authorization = "Bearer $env:MAILROOM_API_KEY" }
```

Check the returned project and scope. With read or full access, `GET /v1/checklist` summarizes missing domains, templates, events and sequences. Request `GET /v1/guide` for the integration guide. Each installation serves a public introduction at `/llms.txt` and an authenticated MCP server at `/mcp`. The MCP tool `get_instructions` returns the guide.

For Codex, set the server URL to your installation in `~/.codex/config.toml` and make the product key available in the Codex environment.

```toml
[mcp_servers.mailroom]
url = "https://mailroom.example.com/mcp"
bearer_token_env_var = "MAILROOM_API_KEY"
```

## Authentication

Use the `/v1` path on your deployment. Send `Authorization: Bearer <key>` and `Content-Type: application/json` with JSON requests.

- A **product key** (`mr_test_…` or `mr_live_…`) acts on one project. Set `X-Mailroom-Product` to the expected slug so the server rejects an accidental mismatch. The [TypeScript SDK](sdk.md) does this automatically.
- An **admin key** (`mr_admin_…`) can manage every project. Create it in **Platform settings → Admin API keys**. For product endpoints, add `X-Mailroom-Product: <slug>`.

All scopes support `GET /v1/whoami`. New project keys default to `test`. Existing keys retain full project access. Administrators can use `POST /v1/products/:slug/keys` with `{"name":"backend","scope":"send"}` to choose a scope.

| Scope | Access |
| --- | --- |
| `test` | Simulate `/send`, `/emails` and declared `/events`. Simulated email appears in delivery logs. Events do not enroll contacts. Use synthetic data. |
| `read` | Read project data, including contact details and logs, and preview templates. |
| `send` | Send auth and direct email and submit real events. Events can update contacts and trigger sequences. |
| `full` | Read, modify and send within the project. |

API errors include an `error` object with a `code` and a `message`.

## Retry a send or event

For `POST /v1/send`, `POST /v1/emails` and `POST /v1/events`, pass a unique `Idempotency-Key` per logical operation (1–255 visible ASCII characters, excluding commas and whitespace). MCP accepts the same value as `idempotency_key`. Never use personal data, an OTP or the API key as the identifier. Test and live requests use separate receipts.

The same project, endpoint, key and JSON payload replay the recorded response for 24 hours with `Idempotency-Replayed: true`. Object key order can change. A different payload returns HTTP 409. An in-progress request returns 409 and `Retry-After`. An interrupted request with an unknown outcome requires checking delivery before attempting a new send. Sending without a key retains the original behavior.

## Send a direct transactional email

`POST /v1/emails` accepts a single-recipient subset of the [Resend email request](https://resend.com/docs/api-reference/emails/send-email). Set the API base URL to your Worker origin plus `/v1` and use a Mailroom key. Use a verified `auth.<project-domain>` sender. The delivery provider is configured separately under [Integrations](platform.md).

```json
{
  "from": "Example <login@auth.example.test>",
  "to": ["recipient@example.test"],
  "subject": "Access requested",
  "text": "Open the app to review this request."
}
```

Provide `text`, `html` or both. Optional `reply_to` takes one address. The response includes `id` and, for simulation, `test: true`. The request limit is 1 MiB. Batch requests, attachments, CC, BCC and scheduling are unsupported on this endpoint. For marketing updates use [campaigns](campaigns.md) or [sequences](automation.md).

## Campaigns and segments

Use [the campaign API](campaign-api.md) for one-time updates. Send `POST /v1/campaigns` with an optional `Idempotency-Key` to create a draft. Review recipients and exclusions before confirming a separate scheduling request. Read and full project keys can inspect campaigns. Only full keys can create, schedule or cancel them.

Your installation serves the interactive campaign reference at `/api-docs` and its OpenAPI document at `/openapi.json`. See [framework examples](campaign-examples.md) for server-side code.

## Send an authentication email

Use a template in the `auth` stream. For updates, declare an event and attach a sequence.

```http
POST /v1/send
{ "template": "login-code", "to": "ana@example.com", "locale": "es", "data": { "code": "482913" } }
```

Pass a `user` object in place of `to` to also create or update the contact. The event example below shows its fields. You can optionally select a named `variant`. The response includes the message ID, status (`sent`, `suppressed` or `failed`), locale, variant and, when available, a reason.

Language fallback: `pt-BR` → `pt` → any `pt-*` → product default language → anything.

## Track an event

Declare each event before sending it. For example, use `PUT /v1/event-types/user.signed_up` with `{"description":"A new user completes signup"}`. Use `GET /v1/event-types` to see the events available to this product.

```http
POST /v1/events
{ "event": "user.signed_up", "user": { "id": "u_123", "email": "ana@example.com", "locale": "en", "attributes": { "first_name": "Ana" } }, "properties": { "plan": "free" } }
```

The event starts active sequences whose `trigger_event` matches and stops active ones listing it in `exit_events`.
Templates can use event properties such as `{{ plan }}`. Mailroom stores these properties in the event history even after a sequence ends. Keep passwords, sign-in links and other secrets out of event payloads.

## Templates

Choose the `auth` or `updates` stream. An updates template can create a missing topic. The dashboard uses `sample_data` for previews. By default, saving variants removes omitted variants. Set `replace_variants` to `false` to merge changes instead.

```http
PUT /v1/templates/welcome
{
  "name": "Welcome",
  "stream": "updates",
  "topic": "onboarding",
  "sample_data": { "user": { "first_name": "Ana" } },
  "variants": [
    { "locale": "en", "subject": "Welcome, {{ user.first_name | \"friend\" }}", "html": "<p>…</p>", "text": "…" },
    { "locale": "es", "subject": "Bienvenida, {{ user.first_name }}", "html": "<p>…</p>" },
    { "locale": "en", "variant": "b", "subject": "You're in!", "html": "<p>…</p>" }
  ],
  "replace_variants": true
}
```

Sign-in links: `{{ login_url "/path" }}` (7 days) or `{{ login_url "/path" days=3 }}` renders `<login_base_url>?u=<user id>&to=<path>&e=<unix expiry>&s=<base64url HMAC-SHA256(secret, "u|to|e")>`. Set `login_base_url` with `PATCH /v1/product` and create the secret with `POST /v1/product/login-secret` (shown once; rotating invalidates links already sent). Previews and dashboard test sends use a fake signature.

Also: `GET /v1/templates`, `GET|DELETE /v1/templates/:key`, `PUT|DELETE /v1/templates/:key/variants/:locale/:variant?`, `POST /v1/templates/:key/preview { locale?, variant?, data? }`.

**Template syntax**

| Expression | Result |
|---|---|
| `{{ name }}` | escaped value, dotted paths ok (`{{ user.first_name }}`) |
| `{{{ html }}}` | raw, unescaped |
| `{{ name \| "fallback" }}` | fallback when missing/empty |
| `{{#if x}}…{{else}}…{{/if}}`, `{{#unless x}}…{{/unless}}` | conditionals |
| `{{#each items}}{{ this.title }}{{/each}}` | loops |

Always available: `user.*` (contact id, email, attributes), `product.name`, `product.domain`, `email`, `unsubscribe_url` (updates only; also sent as `List-Unsubscribe`). If `text` is empty, it's generated from the HTML.

## Sequences

The dashboard calls sequences **Flows**. Use a declared event name or a [built-in trigger](automation.md#upgrading-and-api-compatibility) such as `@created` in `trigger_event`. Declare any exit, wait and goal events and create all referenced updates templates first. Use `paused` to save a sequence without starting delivery. Each delay runs from the preceding step, or from enrollment for the first step.

```http
PUT /v1/sequences/onboarding
{
  "name": "Onboarding",
  "trigger_event": "user.signed_up",
  "exit_events": ["user.upgraded"],
  "status": "active",
  "allow_reenroll": false,
  "steps": [
    { "delay": 0,    "template": "welcome" },
    { "delay": "1d", "template": "tips-1" },
    { "delay": "3d", "template": "tips-2" }
  ]
}
```

Delays: minutes, or `30m`, `2h`, `1d`, `1w`. `GET` returns each step's `id`. Send ids back when editing so people keep their progress: an inserted step is picked up by people who haven't reached it yet; their next send time is recomputed from their last email.

Also: `GET /v1/sequences`, `GET|DELETE /v1/sequences/:key`.

The [automation guide](automation.md) covers conditional steps, event waits, timeouts, conversion windows and `goal_event`.

To email someone at a milestone, use a one-step sequence with a zero delay and an event such as `form.first_submission`.

## Contacts & preferences

Use `GET /v1/contacts/:id/timeline` with an external user ID or email to fetch the latest 25 entries per category for messages, inbound mail, events and sequences, together with preferences and suppressions. The response omits subjects, message bodies and event payloads. The [MCP server](mcp.md) exposes the same view through `get_contact_timeline`.

`PUT /v1/contacts/:userId { email, locale, attributes }` · `GET|DELETE /v1/contacts/:userIdOrEmail` ·
`PATCH /v1/contacts/:id/preferences { "topics": { "product-news": false }, "unsubscribed_all": false }`

Send JSON booleans for each topic and for `unsubscribed_all`. Strings such as `"false"` and numbers such as `0` return HTTP 422 before any preference changes. Omitted preferences keep their existing values.

## Topics

`GET /v1/topics` · `PUT /v1/topics/:key { name, description, default_subscribed }`

## Logs

`GET /v1/messages?limit=50&to=ana@example.com` · `GET /v1/messages/:id`
Statuses: `sent → delivered | bounced | complained | delayed`, `failed`, `suppressed`.

## Admin

`GET|POST /v1/products` · `GET|PATCH /v1/products/:slug` ·
`POST /v1/products/:slug/domain/provision` (create SES identities) ·
`POST /v1/products/:slug/domain/push-dns` (write records to Cloudflare) ·
`POST /v1/products/:slug/domain/refresh` · `POST /v1/products/:slug/keys` ·
`POST /v1/setup` (SES configuration set + SNS feedback) · `GET /v1/status`
