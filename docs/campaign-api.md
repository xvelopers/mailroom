# Campaign API

Create a draft from any backend that can send JSON. Review the saved audience before scheduling. Mailroom sends through the same scheduler as dashboard campaigns, with the same opt-outs, topic preferences, suppressions, delivery pacing and results.

- Open `/api-docs` on your installation for the interactive reference. Its **Try it out** actions use the selected server and can change real data. Only authorize on your own installation.
- Download `/openapi.json` for the campaign and segment endpoints. The specification uses OpenAPI 3.1.
- See [Next.js, Convex, Laravel, Python, Go and Rust examples](campaign-examples.md).

Use a **full** project key on a trusted server to write campaigns. A **read** key can view recipients and reports. Test and send keys have no campaign access. Set `MAILROOM_URL` to the origin, `MAILROOM_PRODUCT` to the expected project slug and `MAILROOM_API_KEY` to the private key. Use separate projects for testing and production.

## Create and review

Replace the example template with the key copied from an **Updates** template. Generate a unique idempotency key for each new draft. Preserve it for identical retries for up to 24 hours. Changing the body under the same key returns 409. A new draft request without a key creates another draft.

```sh
curl -fsS "$MAILROOM_URL/v1/campaigns" \
  -H "Authorization: Bearer $MAILROOM_API_KEY" \
  -H "X-Mailroom-Product: $MAILROOM_PRODUCT" \
  -H "Idempotency-Key: issue-42-draft-1" \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Monthly news",
    "template": "newsletter",
    "audience": {
      "source": "direct",
      "consent": true,
      "recipients": [
        "lee@example.test",
        {"email":"alex@example.test","locale":"nl","attributes":{"first_name":"Alex"}}
      ]
    }
  }'
```

A successful request returns HTTP 201 and a campaign with an `id`, `status: "draft"`, metrics by variant and exclusion counts. Creation never schedules email. View the draft in **Campaigns** or call the review endpoints below. A replay returns the original response. Fetch the campaign again for current results.

| Method and path | Purpose |
| --- | --- |
| GET `/v1/segments` | Find saved segment IDs and names. |
| POST `/v1/campaigns` | Save a draft from one audience and an updates template. |
| GET `/v1/campaigns?page=0` | List the newest campaigns first. |
| GET `/v1/campaigns/{id}` | Check status, statistics, exclusions and pending app connection errors. |
| GET `/v1/campaigns/{id}/recipients?view=eligible&page=0` | Review individual addresses, variants and delivery status. Views are `all`, `eligible`, `excluded` and `skipped`. |
| POST `/v1/campaigns/{id}/schedule` | Send `{"confirm":true}` for the next available tick. Include `scheduled_at` as a future Unix timestamp in milliseconds to delay delivery. |
| POST `/v1/campaigns/{id}/cancel` | Send `{}` to cancel pending work. In-flight sends can finish. |

Campaign and recipient lists return `data` and `next_page`. Pages hold 25 rows. Continue until `next_page` is null. A scheduled campaign keeps its first schedule. Cancel and create a fresh draft to change it.

## Audience choices

Set exactly one `audience` object. Omitting `audience` is an error. A segment ID from another project or an unrecognized source never falls back to all contacts.

| Source | Example |
| --- | --- |
| All saved contacts | `{"source":"contacts"}` |
| Saved Mailroom segment | `{"source":"contacts","segment":"seg_example"}` |
| Connected app | `{"source":"connected_app","segment":"premium-users"}` |
| One-time CSV text | `{"source":"csv","consent":true,"csv":"email,first_name\nlee@example.test,Lee"}` |
| Direct recipients | `{"source":"direct","consent":true,"recipients":["lee@example.test"]}` |

Direct and CSV sources require explicit permission. Only use `consent: true` for people who agreed to receive this email. Existing opt-outs still apply. New one-time addresses stay out of saved lists and flows. Mailroom retains delivery identity and preferences. Direct recipient objects support `email`, optional `locale` and `attributes`. Duplicate addresses reject the draft. The JSON request limit is 2 MiB. Direct lists support up to 10,000 rows and 1,850,000 bytes after normalization. CSV supports 1,000 recipients and 1 MiB.

For a [connected application](campaign-audiences.md), omit `segment` to request all eligible subscribers. When supplied, the app must filter its users and echo the exact segment name in **both** responses. The endpoint receives the segment on every page and every consent check. Unknown or ignored segments block review or pause delivery.

Optional draft fields include `variant_a` (defaults to `default`), a different `variant_b` for a 50/50 test, a declared conversion event in `goal`, and `track: true` for permitted engagement tracking. Templates with a topic default to `topic_consent: "explicit"`. Use `"preferences"` only when the topic's subscription default applies. See [eligibility and timing](campaigns.md).

## Campaign webhooks

Configure [signed delivery webhooks](platform.md#signed-delivery-webhooks) and enable them before delivery. Mailroom queues `campaign.progress` after a non-final processing batch, `campaign.completed` when no work remains, and `campaign.cancelled` when a campaign is cancelled. A one-batch send produces just the completion event alongside normal message events. Completion means processing finished. Check the counts for failures and use the report for later delivery and engagement updates.

```json
{
  "id":"event-id",
  "type":"campaign.progress",
  "campaign_id":"cmp_example",
  "created_at":1800000000000,
  "counts":{"batch":1,"total":10,"pending":2,"sent":8,"failed":0,"excluded":0,"skipped":0,"uncertain":0,"cancelled":0,"in_flight":0}
}
```

Verify the raw request signature, deduplicate using the event ID and acknowledge with a 2xx response. Events can arrive out of order. Avoid replacing a terminal state with a delayed progress update. Each retry carries the same event ID and counts. Check **Integrations → Webhook deliveries** to inspect failures and retry exhausted deliveries.
