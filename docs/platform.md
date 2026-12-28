# Teams, reports and integrations

Apply migrations 0015–0018 before deploying the Worker, following the [upgrade instructions](deployment.md#upgrades). All external integrations on this page are optional. Start locally with [demo data](../README.md#run-locally). Keep production credentials and customer records out of local tests.

## Grant project access

An administrator listed in `ALLOWED_EMAILS` can open **Team**, enter an address and save one role per project. Members can use the installation’s normal sign-in page immediately. Saving access does not send an invitation. Share the project URL with the member. Changes apply on the next dashboard request.

| Role | Access |
| --- | --- |
| Viewer | Read contacts, segments, campaigns, reports and outgoing product delivery logs |
| Editor | Viewer access plus managing contacts, segments, templates, topics, events, sequences and campaigns, including real sends |
| Support | [Inbox tools](inbox-tools.md) and live chat, including replying to visitors and sending mail |
| Platform administrator | All projects, credentials, team access, email infrastructure and integration settings |

Dashboard roles are independent of [API key scopes](api.md#authentication). Existing setup links grant privileged access to their named project. For a permanent teammate, create a membership instead of sharing credentials.

## Design a template

In **Templates**, open a language or variant and select **Visual**. Add headings, paragraphs, images, buttons, dividers or raw HTML. Reorder blocks with the drag handle or arrow buttons. **Undo removal** restores the last removed block. Use HTTPS links or a template variable, for example `{{ preferences_url }}`.

Switch to **HTML** for the source. Hand-edited markup stays editable as HTML when you switch back. Check the live preview, plain text, sample data and unsubscribe link before saving each variant. Dashboard test sends can deliver real mail. Use a test API key and a synthetic recipient for simulated delivery.

## Read the reports

**Reports** groups message statuses by stream and template over the last 7 or 30 days. Queued, simulated and suppressed sends are excluded. The delivery count depends on confirmed provider feedback. See [campaigns](campaigns.md) for seven-day attribution by variant and [automations](automation.md) for 30-day goals per enrollment.

Tracking is off by default. Enable it for updates under **Integrations** or opt in when reviewing a campaign. Only use tracking when appropriate for your recipients. Campaigns preserve the choice saved with the draft.

For tracked HTML updates, Mailroom adds an image request and redirects eligible HTTPS links on the project domain or its subdomains. Links with query strings, fragments, explicit ports and common sign-in or preference paths stay direct. Keep sensitive URLs out of tracked content. Authentication messages do not use tracking. Mailroom records the first open and click per message for 90 days after sending. Existing links still redirect after that window. Image blocking, privacy features and scanners can change the counts.

## Choose a delivery provider

Amazon SES is the default. To switch product delivery, verify the sender identities in Resend, add `RESEND_API_KEY` as a private Worker secret and select **Resend → Save integrations** in the project. Removing the key while Resend is selected causes sends to fail. Switch back to SES before removing it.

The Resend adapter supports sending. This installation still uses SES for dashboard sign-in and inbox mail. SES feedback through SNS supplies delivery, bounce and complaint status. Resend sends record provider acceptance or failure without importing later Resend feedback. Monitor provider suppressions separately.

## Embed a website widget

1. Open **Integrations** and enter one HTTPS website origin, such as `https://www.example.test`. Use the exact scheme and host, without a path.
2. Select a signup topic, enable live chat, or both. Save and copy the generated iframe from **Embed on your site**.
3. Add the iframe to your page. If the site limits embedded frames, allow the Mailroom origin in its `frame-src` policy. Check the widget from the permitted origin.

**Signup** sends a confirmation link that expires after one hour. The recipient must open it and select **Subscribe**. A new contact receives updates only for explicitly subscribed topics. Existing opt-outs on other topics and global opt-outs remain in force. Suppressed addresses receive no confirmation.

**Live chat** uses a private thread token stored in browser session storage when available. It refreshes every five seconds while visible. Support staff can answer or close a conversation in **Live chat**. The visitor sees the label “Support”. The dashboard lists up to 100 conversations and the latest 100 messages per conversation. Treat visitor names as unverified. Keep private account information out of chat.

Both widgets have public, rate-limited endpoints. The allowed origin controls framing. It does not authenticate visitors. Monitor volume and apply Cloudflare rate limits appropriate for the site.

## Configure integration secrets

Copy the project ID shown in **Integrations → Connection details**. Store the following JSON as the encrypted Worker secret `MAILROOM_INTEGRATIONS`. Replace the placeholders and include an entry for each project. Omit unused properties. Preserve other projects when replacing this secret.

```json
{
  "prod_example": {
    "url": "https://app.example.test/webhooks/mailroom",
    "secret": "<at least 32 random characters>",
    "stripe": "whsec_replace_with_your_endpoint_secret"
  }
}
```

The URL and signing secret belong to your application. The Stripe value is the endpoint signing secret. Never put secrets into the repository, public build variables, embed code or a dashboard form. Once the necessary secret fields are present, enable each integration independently in the project.

### Campaign audience

Add an optional [audience connection](campaign-audiences.md) under the same project ID. The campaign picker shows the configured hostname. The bearer token stays in the Worker secret.

### Signed delivery webhooks

Select **Send signed delivery webhooks**. Mailroom queues status changes for real messages, including suppressions. The JSON body contains an event ID, a type such as `message.sent`, a `message_id` and `created_at` in Unix milliseconds. It omits recipient addresses, subjects and bodies.

The same endpoint receives [campaign events](campaign-api.md#campaign-webhooks) for progress, completion and cancellation. Handle these separately using `campaign_id` and `counts`. Only message events have a `message_id`.

Verify `Mailroom-Signature` against the exact raw body. Use the shared secret to compute HMAC-SHA256 over the UTF-8 bytes of `Mailroom-Timestamp`, a literal period and the raw body, then encode as base64url without padding. Compare in constant time. Reject stale timestamps (seconds), deduplicate by event ID, persist the event and return HTTP 2xx. Do not rely on arrival order.

The scheduler tries up to six times with increasing delays. It does not follow redirects. Check **Webhook deliveries** for recent results and retry exhausted deliveries after fixing the receiver. A retry preserves the event ID. Finished records are cleaned up after 30 days.

### Stripe events

1. Declare the desired event names under **Events** and test a paused [sequence](automation.md). Supported names are `stripe.checkout.session.completed`, `stripe.invoice.paid`, `stripe.invoice.payment_failed`, `stripe.customer.subscription.updated` and `stripe.customer.subscription.deleted`.
2. Configure a [Stripe webhook destination](https://docs.stripe.com/webhooks) at the URL shown under **Connection details**. Subscribe to the matching Stripe events without the `stripe.` prefix. Use separate test and live projects with separate secrets.
3. Supply the existing application's external user ID as `metadata.mailroom_user_id` on the event object, or as the checkout `client_reference_id`. Set it on your server. Include a matching email if provided. Mailroom rejects unknown or mismatched customers.
4. Save the signing secret and enable **Listen for Stripe events**. Inspect the event status in **Integrations** and the contact timeline before activating sends.

Mailroom verifies signatures and deduplicates event IDs. It records selected event properties, including amounts in minor currency units where present. It never creates charges. A processing failure marked **review** needs manual investigation before retriggering automation. Replaying a claimed event ID does not run it twice.
