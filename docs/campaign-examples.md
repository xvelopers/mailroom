# Campaign examples for server applications

Choose **one** example to create a draft. Each backend uses the [same JSON API](campaign-api.md). Set these private environment variables on the server that creates drafts.

| Variable | Value |
| --- | --- |
| `MAILROOM_URL` | Your trusted HTTPS origin without a trailing slash, or `http://localhost:8787` locally |
| `MAILROOM_PRODUCT` | Your project slug |
| `MAILROOM_API_KEY` | A full project key from **Project settings → API keys** |
| `MAILROOM_DRAFT_KEY` | A unique identifier for this draft. Reuse it only for identical retries within 24 hours. |

Create an **Updates** template with the key `newsletter` or substitute your own key. Restrict draft creation to authorized staff or an internal job. These examples stop before scheduling. Review the audience in **Campaigns**, then schedule in the dashboard or use the [confirmed scheduling endpoint](campaign-api.md#create-and-review).

## Next.js

Copy [the TypeScript client](../sdk/index.ts) to `lib/mailroom.ts`. Call this helper from a trusted server job. The example uses all saved contacts subject to Mailroom eligibility checks. To select users from Convex, set `audience` to `{ source: 'connected_app', segment: 'premium-users' }` after configuring the connector below.

```ts
// lib/newsletter.ts
import 'server-only'
import { Mailroom } from './mailroom'

export async function draftNewsletter() {
  const mail = new Mailroom({
    baseUrl: process.env.MAILROOM_URL!,
    apiKey: process.env.MAILROOM_API_KEY!,
    product: process.env.MAILROOM_PRODUCT!,
  })
  const draft = await mail.campaigns.create({
    name: 'Monthly news',
    template: 'newsletter',
    audience: { source: 'contacts' },
  }, { idempotencyKey: process.env.MAILROOM_DRAFT_KEY! })
  return draft.id
}
```

## Convex

For a Next.js app backed by Convex, you can create and review drafts entirely in Mailroom. In that case, implement just the HTTP connector and keep the Mailroom project key out of Convex. To create drafts programmatically from Convex instead, copy [the client](../sdk/index.ts) to `convex/mailroom.ts` and use this internal action.

```ts
// convex/newsletter.ts
import { internalAction } from './_generated/server'
import { Mailroom } from './mailroom'

export const draft = internalAction({
  args: {},
  handler: async () => {
    const mail = new Mailroom({
      baseUrl: process.env.MAILROOM_URL!,
      apiKey: process.env.MAILROOM_API_KEY!,
      product: process.env.MAILROOM_PRODUCT!,
    })
    const campaign = await mail.campaigns.create({
      name: 'Premium news',
      template: 'newsletter',
      audience: { source: 'connected_app', segment: 'premium-users' },
    }, { idempotencyKey: process.env.MAILROOM_DRAFT_KEY! })
    return campaign.id
  },
})
```

### Convex HTTP connector

In this example one Convex deployment serves one project. It accepts only general updates with the `premium-users` segment. Adapt the query to your actual consent, verification and subscription fields. For a shared database, scope both queries to the tenant associated with the connector token. Use unique normalized lowercase emails.

1. Add `.index("by_audience", ["plan", "marketingOptIn", "verified", "email"])` and `.index("by_email", ["email"])` to the example `users` table definition, or use equivalent existing indexes.
2. Store a dedicated random `MAILROOM_AUDIENCE_TOKEN` in Convex. Configure the [Mailroom audience connection](campaign-audiences.md#set-up-one-project) with the same token and your deployed Convex HTTP URL ending in `/mailroom/audience`.
3. Save these queries and register the POST route. Use an updates template without a topic for this example. In the dashboard choose **Connected application** and enter `premium-users`.

```ts
// convex/audience.ts
import { v } from 'convex/values'
import { internalQuery } from './_generated/server'

export const list = internalQuery({
  args: { after: v.string(), limit: v.number() },
  handler: async (ctx, { after, limit }) => {
    const rows = await ctx.db.query('users').withIndex('by_audience', q =>
      q.eq('plan', 'premium').eq('marketingOptIn', true)
        .eq('verified', true).gt('email', after)
    ).take(limit + 1)
    return {
      recipients: rows.slice(0, limit).map(u => ({ email: u.email, subscribed: true })),
      next_cursor: rows.length > limit ? rows[limit - 1].email : null,
    }
  },
})

export const check = internalQuery({
  args: { emails: v.array(v.string()) },
  handler: async (ctx, { emails }) => {
    const eligible: string[] = []
    for (const email of emails) {
      const user = await ctx.db.query('users')
        .withIndex('by_email', q => q.eq('email', email)).unique()
      if (user?.plan === 'premium' && user.marketingOptIn && user.verified) {
        eligible.push(email)
      }
    }
    return { eligible }
  },
})
```

```ts
// convex/http.ts — merge the route into your existing router if you have one
import { httpRouter } from 'convex/server'
import { httpAction } from './_generated/server'
import { internal } from './_generated/api'

const http = httpRouter()
http.route({
  path: '/mailroom/audience',
  method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const token = process.env.MAILROOM_AUDIENCE_TOKEN
    if (!token || token.length < 32 || request.headers.get('authorization') !== 'Bearer ' + token) {
      return new Response(null, { status: 401 })
    }
    const body = await request.json().catch(() => null)
    const segment = 'premium-users'
    if (body?.segment !== segment || body.topic !== null) {
      return new Response(null, { status: 422 })
    }
    if (body.action === 'list' && Number.isInteger(body.limit) &&
        body.limit > 0 && body.limit <= 500 &&
        (body.cursor === null || typeof body.cursor === 'string')) {
      const result = await ctx.runQuery(internal.audience.list, {
        after: body.cursor ?? '', limit: body.limit,
      })
      return Response.json({ segment, ...result })
    }
    if (body.action === 'check' && Array.isArray(body.emails) &&
        body.emails.length <= 500 && body.emails.every((e: unknown) => typeof e === 'string')) {
      const result = await ctx.runQuery(internal.audience.check, { emails: body.emails })
      return Response.json({ segment, ...result })
    }
    return new Response(null, { status: 422 })
  }),
})
export default http
```

The list freezes the draft audience. The second query checks the same membership rules before each batch. A user who opts out or downgrades after review is skipped. To support all consenting users, explicitly handle an omitted segment with its own indexed query and matching consent check. Reject unknown names.

## Laravel and PHP

Copy [Campaigns.php](../sdk/php/Campaigns.php) to `app/Support/Campaigns.php`. Use PHP 8.1+ with cURL. Merge these keys into `config/services.php`.

```php
'mailroom' => [
    'url' => env('MAILROOM_URL'),
    'key' => env('MAILROOM_API_KEY'),
    'product' => env('MAILROOM_PRODUCT'),
    'draft_key' => env('MAILROOM_DRAFT_KEY'),
],
```

Run this in a private job or Artisan command. It assumes verified users with explicit marketing permission for general updates. Use the [Laravel connector](campaign-audiences.md#laravel-example) for a live consent recheck. Direct recipients are a snapshot. Persist the same list and key when retrying.

```php
require_once app_path('Support/Campaigns.php');

$config = config('services.mailroom');
$client = new \Mailroom\Campaigns($config['url'], $config['key'], $config['product']);
$emails = \App\Models\User::query()->whereNotNull('email_verified_at')
    ->where('marketing_opt_in', true)->orderBy('id')->limit(10001)->pluck('email')->all();
if (!$emails || count($emails) > 10000) {
    throw new \RuntimeException('Expected 1 to 10000 eligible recipients.');
}
$draft = $client->create([
    'name' => 'Monthly news',
    'template' => 'newsletter',
    'audience' => ['source' => 'direct', 'consent' => true, 'recipients' => $emails],
], $config['draft_key']);
$report = $client->get($draft['id']);
```

## Python

Install `requests`. This example uses a one-time CSV of consenting subscribers. Replace the test address with a permitted test recipient.

```python
import os
import requests

response = requests.post(
    os.environ["MAILROOM_URL"] + "/v1/campaigns",
    headers={
        "Authorization": "Bearer " + os.environ["MAILROOM_API_KEY"],
        "X-Mailroom-Product": os.environ["MAILROOM_PRODUCT"],
        "Idempotency-Key": os.environ["MAILROOM_DRAFT_KEY"],
    },
    json={"name": "Monthly news", "template": "newsletter",
          "audience": {"source": "csv", "consent": True, "csv": "email\nlee@example.test"}},
    timeout=45, allow_redirects=False,
)
if response.status_code != 201:
    raise RuntimeError(f"Draft failed ({response.status_code})")
print(response.json()["id"])
```

## Go

Run this file with `go run main.go`. It uses only the standard library.

```go
package main

import (
    "encoding/json"
    "fmt"
    "net/http"
    "os"
    "strings"
    "time"
)

func main() {
    body := `{"name":"Monthly news","template":"newsletter","audience":{"source":"contacts"}}`
    req, err := http.NewRequest("POST", os.Getenv("MAILROOM_URL")+"/v1/campaigns", strings.NewReader(body))
    if err != nil { panic(err) }
    req.Header.Set("Content-Type", "application/json")
    req.Header.Set("Authorization", "Bearer "+os.Getenv("MAILROOM_API_KEY"))
    req.Header.Set("X-Mailroom-Product", os.Getenv("MAILROOM_PRODUCT"))
    req.Header.Set("Idempotency-Key", os.Getenv("MAILROOM_DRAFT_KEY"))
    client := http.Client{Timeout: 45*time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
        return http.ErrUseLastResponse
    }}
    res, err := client.Do(req)
    if err != nil { panic(err) }
    defer res.Body.Close()
    if res.StatusCode != 201 { panic(res.Status) }
    var draft struct{ ID string `json:"id"` }
    if err := json.NewDecoder(res.Body).Decode(&draft); err != nil { panic(err) }
    fmt.Println(draft.ID)
}
```

## Rust

Add `reqwest` with its `json` feature, `serde_json` and `tokio` with `macros` and `rt-multi-thread`.

```rust
use std::{env::var, time::Duration};
use serde_json::{json, Value};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let res = client.post(format!("{}/v1/campaigns", var("MAILROOM_URL")?))
        .bearer_auth(var("MAILROOM_API_KEY")?)
        .header("X-Mailroom-Product", var("MAILROOM_PRODUCT")?)
        .header("Idempotency-Key", var("MAILROOM_DRAFT_KEY")?)
        .json(&json!({
            "name": "Monthly news", "template": "newsletter",
            "audience": {"source": "contacts"}
        }))
        .send().await?;
    if res.status() != reqwest::StatusCode::CREATED {
        return Err(format!("Draft failed ({})", res.status()).into());
    }
    let draft: Value = res.json().await?;
    println!("{}", draft["id"].as_str().ok_or("Missing draft ID")?);
    Ok(())
}
```
