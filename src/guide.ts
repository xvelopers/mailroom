/**
 * The full integration guide for app developers and coding agents. Only with an API key:
 * the MCP server's instructions, the get_instructions tool, and GET /v1/guide.
 */
export const guide = (baseUrl: string) => `# Mailroom: integration guide

Mailroom sends an app's email. The app reports **what happened** and **who the user is**; Mailroom decides what to send, when, and in which language, and handles unsubscribes, bounces and complaints.

Base URL: ${baseUrl}/v1 · Header: \`Authorization: Bearer <MAILROOM_API_KEY>\` · JSON in and out · Errors: \`{ "error": { "code", "message" } }\`

## Start here
1. Call \`verify_project\` with the expected product slug or \`GET /v1/whoami\` with the X-Mailroom-Product header. Stop on a mismatch.
2. Check the returned scope. Test keys simulate sends and events. Send keys can trigger real email. Read keys can inspect data and preview templates. Full keys can configure the project and send.
3. With read or full access, call \`get_status\` or \`GET /v1/checklist\` for sending domains, templates and outstanding setup. Domain verification requires the dashboard or an administrator.

## How to integrate an app, step by step
1. **Find every email the app sends today** (search the code for the mail provider, "send", "email", templates/copy files, cron jobs) or plans to send. For each: who gets it, when, which languages, which versions, where its copy lives, sender and reply-to, any unsubscribe handling.
2. **Sort them into the two doors** (below): auth → \`/v1/send\`; automations → events and sequences, one-time announcements → campaigns.
3. **Design the events**: the moments that start or stop emails, and the user attributes the emails need (name, plan, state…). Declare them (\`declare_event\`). Prefer few, meaningful events.
4. **Create topics and templates** in Mailroom from the app's existing copy, every language it supports, same look as today. Choose conditions or separate variants for different versions (below). Check each with \`preview_template\`.
5. **Create the sequences** (timing, entry, exit events, \`resume_completed\` if new emails should reach people who finished).
6. **Change the app**: auth sends call \`/v1/send\`; events and contact updates go to Mailroom in the background; the preferences page reads/writes Mailroom; set \`preferences_url\` (\`update_product_settings\`). Read the key from \`MAILROOM_API_KEY\` and the URL from \`MAILROOM_URL\` in the app's environment (backend only, never in browser code); add them wherever the app keeps its secrets.
7. **Test** (see "Done when"), then **go live** (see "Switching from an existing email setup").

## The two doors

For both sends and events, provide an \`Idempotency-Key\` header (MCP argument \`idempotency_key\`) unique to that operation. Retry with the identical payload and key within 24 hours. If a request is still in progress, wait before retrying. An unknown outcome needs an operator to check delivery before sending again.

| Kind | What | How the app sends |
|---|---|---|
| **auth** | Sign-in links, codes, password resets, email verification and security alerts. These skip unsubscribe preferences. Hard bounces still block delivery. | \`POST /v1/send\` |
| **updates** | Onboarding, tips and announcements. Recipients can opt out. | \`POST /v1/events\` for flows or \`POST /v1/campaigns\` for drafts |

### 1. Auth emails: \`POST /v1/send\`
\`\`\`json
{ "template": "sign-in-link", "to": "ana@example.com", "locale": "es", "data": { "url": "https://…", "minutes": 15 } }
\`\`\`
Await it. Response \`{ id, status: "sent" | "suppressed" | "failed", reason? }\`; on "failed", tell the user and let them retry. Only auth templates are accepted. \`data\` is used for this email and not stored.

### 2. Automated updates from events
\`\`\`json
POST /v1/events
{ "event": "user.signed_up",
  "user": { "id": "u_123", "email": "ana@example.com", "locale": "es", "attributes": { "first_name": "Ana", "plan": "free" } },
  "properties": { "source": "google" } }
\`\`\`
- **Every event sends \`user.id\`, \`user.email\` and \`user.locale\`**, plus any attributes that changed (attributes are merged, flat, snake_case). \`id\` is required; the first event for a user also needs \`email\`.
- Events must be **declared** first: \`PUT /v1/event-types/:name { "description": "When the app sends it" }\`. Unknown events are rejected (\`unknown_event\`). Name them \`thing.past_tense\`: \`user.signed_up\`, \`account.connected\`, \`post.scheduled\`.
- Send \`user.signed_up\` **only after the email is confirmed**.
- Which events exist is the app's choice: declare the moments that matter for its emails. Put the user's **current state** in attributes (e.g. \`onboarding_state\`) so emails read it when they go out; check active contact and segment flows before importing or updating contacts, since these changes can start runs.
- \`properties\` describe this event. Templates can use them as \`{{ name }}\`. They remain in the event history after the sequence ends, so keep secrets out of them.
- Send events **in the background** (e.g. \`ctx.waitUntil\`). A slow or down Mailroom must never fail sign-up or any user action.
- The app never names sequences. Sequences listen for events, so new emails need no app deploy.

### 3. Keep users current
- Email or language changed: \`PUT /v1/contacts/:userId { "email", "locale", "attributes" }\` (or it updates with the next event).
- Account deleted: \`DELETE /v1/contacts/:userId\`.

### 4. Preferences page (the app's own page)
A signed-in page in the app's design and languages. \`GET /v1/contacts/:userId\` returns \`preferences: { unsubscribed_all, topics: [{ key, name, subscribed }] }\`; save with \`PATCH /v1/contacts/:userId/preferences { "topics": { "tips": false }, "unsubscribed_all": false }\`. If Mailroom doesn't know the user yet, GET returns 404 (show topics as on) and PATCH creates them when you include \`email\` and \`locale\` in the body. Updates emails link to it via \`{{ preferences_url }}\`. One-click unsubscribe headers (what Gmail shows) are handled by Mailroom; don't build them.

### 5. Sign-in links in emails (optional)
Any template can carry a link that signs the user in and lands them on a page: \`{{ login_url "/posts/new" }}\` (valid 7 days) or \`{{ login_url "/billing" days=1 }}\` (up to 90; decimals ok, 0.5 = 12 hours). The path is a literal starting with \`/\`.
- **Setup, once per product:** build the endpoint in the app, set it with \`update_product_settings { login_base_url }\` (\`PATCH /v1/product\`; https, no query string), then \`rotate_login_secret\` (\`POST /v1/product/login-secret\`). The secret is returned **once**: write it straight into the app's server env (e.g. \`MAILROOM_LOGIN_SECRET\`) without printing it. Templates using \`login_url\` can't be saved until both exist.
- **What Mailroom renders:** \`<login_base_url>?u=<user id>&to=<path>&e=<unix expiry seconds>&s=<signature>\`, where \`u\` is the app's own user id (\`user.id\`) and \`s = base64url(HMAC-SHA256(secret, "u|to|e"))\` (no padding; the key is the secret string as UTF-8).
- **The recipient must have a user id:** events always do; \`/v1/send\` needs \`user: { id, email }\` (not just \`to\`) when the template uses \`login_url\`.
- **Previews and dashboard test sends** use a fake signature (\`s=preview-not-a-real-signature\`), so they never sign anyone in.
- **The app's endpoint** checks the signature and expiry, signs in user \`u\` (if the account still exists and is active), and redirects to \`to\`:
\`\`\`ts
// The app's login_base_url handler: GET ?u=&to=&e=&s=  (Workers / Node 18+ / Deno / Bun)
async function verifyLoginLink(url: URL, secret: string) {
  const [u, to, e, s] = ['u', 'to', 'e', 's'].map((k) => url.searchParams.get(k));
  if (!u || !to || !e || !s) return null;
  if (!(Number(e) > Date.now() / 1000)) return null;                                  // expired
  if (!to.startsWith('/') || to.startsWith('//') || to.startsWith('/\\\\')) return null;  // own paths only
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const sig = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const ok = await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(\`\${u}|\${to}|\${e}\`)); // constant-time
  return ok ? { userId: u, redirectTo: to } : null;
}
\`\`\`
- Links work until they expire and anyone holding the email can use them, so keep \`days\` short for sensitive pages, or make them single-use by storing used signatures until \`e\`. Rotating the secret invalidates every link already sent.
- Mail scanners open links before people do. If signing in has side effects beyond a session, show a "Continue" button that POSTs instead of acting on the GET.

### 3. One-time campaigns

Use a full project key to create a draft via \`POST /v1/campaigns\` or \`create_campaign\`. Set name, template (updates key) and audience. Choose contacts, connected_app, direct or csv. Direct and CSV lists require permission and \`consent: true\`. Add an Idempotency-Key for safe retries.
Inspect \`get_campaign\` and \`list_campaign_recipients\`. Only schedule live delivery with explicit approval of the content, audience and timing. Use \`schedule_campaign\` or \`POST /v1/campaigns/:id/schedule\` with \`confirm: true\`. See /api-docs and /openapi.json on this server.

## Content lives in Mailroom
**Templates** \`PUT /v1/templates/:key\`
\`\`\`json
{ "name": "Welcome", "stream": "updates", "topic": "tips",
  "from_name": "Ana from Acme", "from_local": "hello", "reply_to": "hello@example.com",
  "sample_data": { "user": { "first_name": "Ana" } },
  "variants": [
    { "locale": "en", "variant": "default", "subject": "Welcome, {{ user.first_name | \\"there\\" }}", "html": "<p>…</p>", "text": "…" },
    { "locale": "es", "variant": "default", "subject": "Bienvenida", "html": "<p>…</p>" },
    { "locale": "en", "variant": "posted", "subject": "Nice first post!", "html": "<p>…</p>" } ] }
\`\`\`
- Stable kebab-case keys. One variant per **language + version**; push the languages the app supports. \`text\` is generated from \`html\` if empty.
- \`variants\` is the template's **full set**: variants you leave out are deleted (listed in the response as \`removed_variants\`). To change one variant and keep the rest, send \`"replace_variants": false\` or use \`PUT /v1/templates/:key/variants/:locale/:variant\`. Omit \`variants\` to change only the settings.
- Sender fields are optional (default: the product's). The address is always \`<from_local>@<stream>.<domain>\`.
- Syntax: \`{{ name }}\` (escaped), \`{{{ html }}}\` (raw), \`{{ name | "fallback" }}\`, \`{{#each items}}{{ this.title }}{{ @index }}{{else}}…{{/each}}\`, and conditions that nest:
  \`{{#if user.state == "posted"}}…{{else if user.plan != "free" and user.posts > 3}}…{{else}}…{{/if}}\`, \`{{#unless x}}…{{/unless}}\`. Operators: \`== != > < >= <=\`, \`and\`, \`or\`, \`not\`, parentheses; values are paths, "strings", numbers, true/false/null. Syntax errors are rejected when saving.
- Always available: \`user.*\` (id, email, attributes), \`product.name\`, \`email\`, \`preferences_url\`, \`unsubscribe_url\`, plus the event's \`properties\` (sequences) or \`data\` (/v1/send).
- Helper: \`{{ login_url "/path" }}\` / \`{{ login_url "/path" days=3 }}\`: a signed sign-in link (section 5). \`login_url\` is reserved, so don't use it as a variable name.

**Varying an email by the user's data: two ways, pick per template**
- **One template with conditions** (default choice): one variant per language, and \`{{#if}}\` / \`{{else if}}\` on attributes inside it. Best when versions share most of the text.
- **Separate variants** (versions): when the versions are really different emails. Name them (\`posted\`, \`no_account\`…), add a \`default\` one, and set \`variant_from\` on the sequence step to the attribute that names the version.
Either way the values are read **when the email goes out**, so keep attributes current: send them with events, or update them any time with \`PUT /v1/contacts/:userId { attributes }\` (no event needed).
- Updates emails must contain a visible \`{{ preferences_url }}\` link (e.g. "Manage emails").
- Check with \`preview_template\` before relying on it.

**Language choice** for each email: the call's \`locale\` → the user's stored locale → closest match (\`pt-BR\` → \`pt\`) → the product's default language. **Version choice**: the requested/attribute version first; the right version in the default language beats the wrong version in the user's language; then "default".

**Sequences** \`PUT /v1/sequences/:key\`
\`\`\`json
{ "name": "Onboarding", "trigger_event": "user.signed_up", "exit_events": ["user.upgraded"],
  "entry": "once", "status": "active",
  "steps": [
    { "delay": "30m", "template": "welcome", "variant_from": "onboarding_state" },
    { "delay": "2d", "template": "tips-1" } ] }
\`\`\`
- Each delay counts from the preceding step or from enrollment for the first step. Delays: minutes, \`30m\`, \`2h\`, \`1d\`, \`1w\`.
- One email = a one-step sequence (milestones, alerts).
- \`entry: "once"\`: a user goes through it one time (onboarding). \`"every_time"\`: each event starts its own run (e.g. one alert per form submission).
- \`variant_from\`: the step's version is the value of that user attribute when the email goes out. Give the template a "default" variant as the fallback.
- \`resume_completed: true\`: emails added later also reach people who already finished.
- To edit steps, send back the step \`id\`s from GET: people in progress keep their place when you insert, remove or reorder.
- The dashboard calls sequences **Flows**. Use a declared event name or one built-in trigger in \`trigger_event\`. The built-in values are \`@created\`, \`@updated\`, \`@manual\`, \`@topic:<key>\`, \`@opened:<template>\`, \`@clicked:<template>\`, \`@join:<segment-id>\`, \`@leave:<segment-id>\` and \`@date:<segment-id>:<unix-ms>\`. These reserved values are only for configuration. Declare any exit, wait and goal events. Use existing updates templates.

### 6. Local development
In local dev, don't call Mailroom (it sends real email): log the email instead, e.g. print the sign-in link to the console. Numbers in \`data\` are inserted as given; pre-format them for the language if it matters (e.g. Arabic digits).

### 7. Switching from an existing email setup
- **Same behaviour first**: reproduce what the app sends today (content, look, timing, versions, sender, reply-to, who's excluded) before improving anything.
- **Opt-outs**: import everyone who already turned emails off: \`PATCH /v1/contacts/:userId/preferences { topics: {…: false}, email, locale }\`, one call per user.
- **Old links**: emails already in inboxes point to the app's old unsubscribe and link routes. Keep them working for a while; the old unsubscribe route should now update Mailroom.
- **No backfill**: existing users aren't enrolled in sequences unless the app sends their events; only new activity flows in. Decide deliberately if old users should get anything.
- **Sign-in safety**: during the switch, if the Mailroom call for an auth email fails, the app may fall back to its old provider so sign-in never breaks. Remove it once stable.
- **Timing gap**: emails the old system had scheduled (e.g. "30 min after sign-up") for people who signed up just before the deploy won't go out; accept it or send their events by hand.
- **Clean up last**: remove the old provider's code, cron jobs and DNS records only after Mailroom is live and emails show "delivered". DNS is the person's call.

## Don't
- Send events for unconfirmed, placeholder or test addresses (except a test user with your own email).
- Use \`/v1/send\` for updates, or loop over users sending emails. Use campaigns for broadcasts and events for flows.
- Put promotions in auth templates.
- Build unsubscribe headers or endpoints, or store email copy or send history in the app.
- Block user actions on Mailroom calls (except awaiting auth sends).

## Done when
- [ ] \`get_status\` shows every checklist item ok.
- [ ] Auth templates exist in the default language; a test \`/v1/send\` arrives.
- [ ] Every event the app sends is declared, fires at the right moment, and carries id, email, locale and current attributes.
- [ ] Contacts update on email/language change and are deleted with the account.
- [ ] The preferences page works and \`preferences_url\` is set.
- [ ] If templates use \`login_url\`: a test link signs the user in and lands on the path; an edited or expired link is refused.
- [ ] Test emails show as "delivered" in \`list_messages\`.

## Reference
- \`GET /v1/contacts/:id/timeline\` (MCP \`get_contact_timeline\`) shows recent delivery status, events, sequences, inbox activity and preferences. Use the external user ID or email, scoped to the current project.
- \`POST /v1/send\` · \`POST /v1/events\`
- \`GET|PUT|DELETE /v1/event-types/:name\` · \`GET /v1/event-types\`
- \`GET|PUT|DELETE /v1/templates/:key\` · \`GET /v1/templates\` · \`PUT|DELETE /v1/templates/:key/variants/:locale/:variant?\` · \`POST /v1/templates/:key/preview\`
- \`GET|PUT|DELETE /v1/sequences/:key\` · \`GET /v1/sequences\`
- \`GET /v1/topics\` · \`PUT /v1/topics/:key\`
- \`PUT|GET|DELETE /v1/contacts/:userId\` · \`PATCH /v1/contacts/:userId/preferences\`
- \`GET /v1/messages?to=&limit=\` · \`GET /v1/messages/:id\`
- \`GET|PATCH /v1/product\` · \`POST /v1/product/login-secret\` · \`GET /v1/checklist\`
`;

/**
 * The public page (/llms.txt): what Mailroom is, what an agent needs before it can use it,
 * and how to connect. The full guide is only served with an API key.
 */
export const publicIntro = (baseUrl: string) => `# Mailroom

Mailroom sends email for this person's apps: sign-in emails, onboarding, milestones and alerts, in every language the app supports, through AWS SES. An app reports what happened; Mailroom handles templates, timing, languages, unsubscribes, bounces and complaints.

This page only says how to get started. The full integration guide comes with an API key (below).

## What you need before you can use it
1. **A product for this app in Mailroom, with its sending domains verified.** Only the person can do this, in the Mailroom dashboard. You can't create or verify it.
2. **A product API key**. Start with a test key for simulations. An administrator can create dedicated read, send or full keys under Project settings. Store the key in the server environment.
   \`\`\`
   MAILROOM_URL=${baseUrl}
   MAILROOM_API_KEY=mr_test_…
   \`\`\`
   Look for these in the project's env files (\`.env\`, \`.dev.vars\`, secrets config). Use the key without printing or committing it. It only reaches this one product.

**If either is missing, stop and ask the person**, e.g. *"To use Mailroom I need this app added as a product in the Mailroom dashboard, its sending domains verified, and a product API key saved as MAILROOM_API_KEY in the project's .env."*

## Connect
**MCP (preferred).** The server sends the full guide as its instructions when you connect, and gives you tools for templates, events, sequences, tests and logs.
- Claude Code (in the app's repo, with the key from the env file):
  \`\`\`
  claude mcp add --transport http mailroom ${baseUrl}/mcp --header "Authorization: Bearer $MAILROOM_API_KEY"
  \`\`\`
- Codex (\`~/.codex/config.toml\`, with MAILROOM_API_KEY in the environment):
  \`\`\`
  [mcp_servers.mailroom]
  url = "${baseUrl}/mcp"
  bearer_token_env_var = "MAILROOM_API_KEY"
  \`\`\`
If the MCP tools don't show up until a restart, use the REST route below meanwhile.

**Without MCP.** With read or full access, \`GET ${baseUrl}/v1/guide\` with \`Authorization: Bearer $MAILROOM_API_KEY\` returns the full guide as text. The API is under \`${baseUrl}/v1\`.

## Then
Run \`verify_project\` (MCP) or \`GET /v1/whoami\`. Check the returned scope and project slug before making changes. Supply the expected slug with each request using the MCP product argument or the X-Mailroom-Product header. Use a unique \`idempotency_key\` for each event or send and keep it stable across retries.

## Sign-in links in emails
Templates can include a link that signs the user in and opens a page: \`{{ login_url "/path" }}\` (expires in 7 days) or \`{{ login_url "/path" days=3 }}\`. Mailroom renders
\`\`\`
<login_base_url>?u=<user id>&to=<path>&e=<unix expiry seconds>&s=<signature>
\`\`\`
where \`u\` is the app's own user id and \`s = base64url(HMAC-SHA256(secret, "u|to|e"))\` (no padding). The app's endpoint at \`login_base_url\` checks the signature (constant-time) and that \`e\` is in the future, signs in user \`u\`, and redirects to \`to\` (only paths starting with a single \`/\`).
Each product sets its \`login_base_url\` and gets a signing secret (shown once, rotatable) through the API with its key; the full guide has the steps and verification code. Previews and test sends carry a fake signature, so they never sign anyone in.
`;
