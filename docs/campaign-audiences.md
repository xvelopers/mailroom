# Connect your application's subscribers

Your app chooses who may receive a campaign. Mailroom fetches the list when you click **Review recipients**, freezes the draft and checks consent again before each batch. No contact import or direct database connection is required.

## Set up one project

1. Apply the Mailroom migrations, including `0020_campaign_audiences.sql`. Use `npm run db:migrate:local` for local development.
2. Implement the two POST actions below on one HTTPS endpoint in your application. Give the endpoint a dedicated random bearer token, 32–512 printable ASCII characters without spaces. Use separate tokens for each project.
3. Copy the project ID from **Integrations → Connection details**. Add the following entry to the existing `MAILROOM_INTEGRATIONS` JSON secret. Preserve other projects and any webhook or Stripe fields. For local development, set this JSON on one line in the untracked `.dev.vars`. For Cloudflare use an encrypted Worker secret.
4. Open **Integrations → Campaign audience** to check the hostname. This confirms configuration only. To test the connection, choose **Campaigns → New campaign**, select an updates template, click **Continue**, choose **Connected application** and review the draft. Stop before scheduling to test without sending.

```json
{
  "prod_example": {
    "audience": {
      "url": "https://app.example.test/api/mailroom/audience",
      "token": "<replace-with-a-dedicated-random-token>"
    }
  }
}
```

The URL cannot contain credentials, query parameters or a fragment. Redirects are rejected. Only the operator's secret can select the destination. Rotating a token at the same URL is supported. Changing the endpoint URL requires a fresh draft for that endpoint.

## API contract

Mailroom sends JSON with `Authorization: Bearer <token>`. Authenticate both actions, use the same permission query for each, and keep the returned data scoped to this project. The optional topic is the template's subscription key. A null topic means general updates. Return only people who agreed to receive that type of email.

**List at review**

```json
{"action":"list","topic":null,"limit":500,"cursor":null}
```

```json
{
  "recipients": [
    {"email":"alex@example.test","subscribed":true,"locale":"en","attributes":{"first_name":"Alex"}}
  ],
  "next_cursor":null
}
```

Use a stable sort and a new opaque string cursor for each page. Return null or omit the cursor at the end. Each email must be unique ignoring case. A boolean `subscribed` is required. False marks a row excluded. Personalization is optional and applies only to this campaign. Never send credentials or sign-in links.

The limits are 500 rows and 1 MiB per response, 40 pages, 10,000 rows, 1.8 MB of normalized data and 20 seconds for the whole list. A malformed page or exceeded limit fails the review without saving a partial list.

**Check before sending**

```json
{"action":"check","topic":null,"emails":["alex@example.test","pat@example.test"]}
```

```json
{"eligible":["alex@example.test"]}
```

Return only addresses from the request that still qualify. Here Pat is skipped. Mailroom never adds a new recipient during delivery. An unavailable endpoint, unexpected address or malformed reply leaves the batch pending. The scheduler retries the check automatically. Cancel the campaign if the endpoint will remain unavailable. Local unsubscribe, suppression and topic rules apply separately.

## Application segments

Enter a segment key in the **Connected application** audience field or use `{"source":"connected_app","segment":"premium-users"}` in the [campaign API](campaign-api.md). Mailroom includes `"segment":"premium-users"` on each list and check request. Apply the same segment filter to both actions and return the exact segment key alongside `recipients` or `eligible`. A missing or mismatched echo blocks review or pauses delivery. Reject unknown segments. Without a segment the existing request and response formats still work.

See the [Convex example](campaign-examples.md#convex-http-connector) for a filtered audience.

## Laravel example

This example assumes one application with numeric user IDs, unique lower-case email addresses, a verified email timestamp and a boolean `marketing_opt_in`. Adapt those fields to the consent records in your app. It accepts general updates only. Add topic-specific checks before using templates with a topic.

Store the bearer token in the Laravel environment as `MAILROOM_AUDIENCE_TOKEN`. Add this entry to `config/services.php` and put the route in `routes/api.php`.

```php
'mailroom' => ['audience_token' => env('MAILROOM_AUDIENCE_TOKEN')],
```

```php
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

Route::post('/mailroom/audience', function (Request $request) {
    $token = (string) config('services.mailroom.audience_token');
    abort_unless(strlen($token) >= 32 && hash_equals($token, (string) $request->bearerToken()), 401);
    abort_if($request->input('topic') !== null || $request->input('segment') !== null, 422);

    $users = User::query()->whereNotNull('email_verified_at')->where('marketing_opt_in', true);
    if ($request->input('action') === 'check') {
        $data = $request->validate([
            'emails' => ['required', 'array', 'max:500'],
            'emails.*' => ['required', 'email', 'distinct'],
        ]);
        return response()->json(['eligible' => $users->whereIn('email', $data['emails'])->pluck('email')]);
    }

    $data = $request->validate([
        'action' => ['required', 'in:list'],
        'limit' => ['required', 'integer', 'between:1,500'],
        'cursor' => ['nullable', 'integer', 'min:0'],
    ]);
    $limit = (int) $data['limit'];
    $rows = $users->where('id', '>', $data['cursor'] ?? 0)
        ->orderBy('id')->limit($limit + 1)->get(['id', 'email']);
    $page = $rows->take($limit);
    return response()->json([
        'recipients' => $page->map(fn ($user) => [
            'email' => $user->email,
            'subscribed' => true,
        ])->values(),
        'next_cursor' => $rows->count() > $limit ? (string) $page->last()->id : null,
    ]);
});
```
