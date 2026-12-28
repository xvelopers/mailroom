# TypeScript SDK

Copy [`sdk/index.ts`](../sdk/index.ts) into your server project as `mailroom.ts`. The client uses Fetch and has no package dependencies. Node 24 can run the file directly. TypeScript projects can also compile or bundle it with their server code.

Create a project key under **Project settings → API keys**. Start with a test key. Set `MAILROOM_URL`, `MAILROOM_API_KEY`, and `MAILROOM_PRODUCT` in your server environment. Use the expected project slug from the dashboard URL for `MAILROOM_PRODUCT`. Keep the key out of browsers and public build variables.

```ts
import { Mailroom, MailroomError } from './mailroom.ts';

const mail = new Mailroom({
  baseUrl: process.env.MAILROOM_URL!,
  apiKey: process.env.MAILROOM_API_KEY!,
  product: process.env.MAILROOM_PRODUCT!,
});

const { product, scope } = await mail.whoami();
console.log(product.slug, scope);
```

Use your deployment's HTTPS origin or `http://localhost:8787` for local development. The client adds `/v1`, sends the expected project in `X-Mailroom-Product`, and rejects redirects. A project mismatch returns `wrong_project`. All scopes can call `whoami()`.

| Key scope | Available operations |
| --- | --- |
| `test` | Simulate auth emails, direct emails, and declared events. Test events do not enroll contacts. |
| `send` | Send auth and direct emails and submit events. |
| `read` | Read contacts, timelines, and sequences and preview templates. |
| `full` | All SDK operations, including editing contacts, preferences, and sequences. |

## Send an email or submit an event

The following examples use a test key. Substitute the template, declared event, and verified sender for your project. Use a unique operation ID from your application for each real send.

```ts
if (scope !== 'test') throw new Error('Use a test key for these examples.');

await mail.sendAuth({
  template: 'login-code',
  to: 'recipient@example.test',
  data: { code: 'example' },
}, { idempotencyKey: 'example-auth-1' });

await mail.sendEmail({
  from: 'Example <login@auth.example.test>',
  to: 'recipient@example.test',
  subject: 'Confirm your sign-in',
  text: 'Open the app to confirm this sign-in.',
  reply_to: 'support@example.test',
}, { idempotencyKey: 'example-direct-1' });

await mail.trackEvent({
  event: 'trial.started',
  user: { id: 'user-42', email: 'recipient@example.test' },
  properties: { plan: 'starter' },
}, { idempotencyKey: 'example-event-1' });
```

`sendAuth` renders an authentication template. Inspect the result's `status` for `sent`, `simulated`, or `suppressed`. Direct email accepts a single sender on `auth.<project-domain>`, one recipient, a subject, and `html`, `text`, or both. Its response includes `id` and, for simulations, `test: true`. For updates, use events and [sequences](automation.md). Event properties are stored, so leave out passwords and sign-in codes.

## Draft and review a campaign

Use a **full** project key for writes. A read key can inspect campaigns. Test and send keys cannot access them. Choose an updates template and a [supported audience](campaign-api.md#audience-choices).

```ts
const draft = await mail.campaigns.create({
  name: 'Monthly news',
  template: 'newsletter',
  audience: { source: 'contacts' },
}, { idempotencyKey: 'news-42-draft-1' });
const firstPage = await mail.campaigns.recipients(draft.id, 0, 'eligible');
const report = await mail.campaigns.get(draft.id);
```

Use `mail.campaigns.segments()` to find segment IDs and `mail.campaigns.list(page)` for existing campaigns. Review all pages before calling `mail.campaigns.schedule(draft.id, { confirm: true })`. This authorizes live delivery. Include `scheduled_at` in Unix milliseconds to schedule for later. Use `mail.campaigns.cancel(draft.id)` to stop pending deliveries. See [PHP and other backend examples](campaign-examples.md).

## Manage a sequence

Use a full key in a separate server process for changes. Declare the referenced events and create the updates templates first. This example saves a paused flow.

```ts
const flow = await mail.putSequence('trial', {
  status: 'paused',
  trigger_event: 'trial.started',
  goal_event: 'trial.upgraded',
  steps: [{
    condition: { source: 'event', field: 'plan', operator: 'equals', value: 'starter' },
    then: [{
      wait_for: { event: 'account.connected', timeout: '2d' },
      then: [{ template: 'next-step' }],
      else: [{ template: 'connect-reminder' }],
    }],
    else: [{ template: 'personal-welcome' }],
  }],
});
console.log(flow.goal);
```

Call `mail.listSequences()` for summaries and `mail.getSequence('trial')` for the step tree, enrollment counts and goal conversion rate. Supplying `steps` replaces the entire tree. Keep existing step IDs when editing. For a settings-only update, omit `steps`.

## Work with contacts and previews

```ts
await mail.upsertContact('user-42', {
  email: 'recipient@example.test',
  attributes: { plan: 'starter' },
});
await mail.setPreferences('user-42', { topics: { news: false } });
const contact = await mail.getContact('user-42');
const timeline = await mail.getContactTimeline('user-42');
const preview = await mail.previewTemplate('next-step', {
  locale: 'en', data: { user: { id: contact.id } },
});
```

## Handle failures

The client makes one request per call. HTTP failures throw `MailroomError` with `status`, `code`, and, when available, `messageId` and `retryAfter`. Network failures and cancellation propagate from Fetch. Pass `{ signal: AbortSignal.timeout(10000) }` as a final options argument to set a ten-second deadline.

```ts
try {
  await mail.whoami({ signal: AbortSignal.timeout(10000) });
} catch (error) {
  if (error instanceof MailroomError) console.error(error.status, error.code);
  throw error;
}
```

For a retry, pass the same `idempotencyKey` and identical payload. Use distinct keys for auth and direct emails. A local timeout can occur after acceptance by the provider. For `idempotency_unknown`, inspect delivery logs before starting another operation. See the [API guide](api.md#retry-a-send-or-event) for retention and replay behavior.
