# Integration guide

Connect your app to Mailroom, verify the project and choose how to send your first email.

## 1. Connect your project

Open **Project settings → API keys** and create a **test** key. Keep it in your server environment. A test key simulates delivery so you can check your integration without emailing a customer.

```dotenv
MAILROOM_URL=https://mailroom.example.com
MAILROOM_PRODUCT=your-project-slug
MAILROOM_API_KEY=your-test-key
```

Replace the example URL with your Mailroom origin. The slug is the part of your dashboard URL immediately after `/p/`.

## 2. Verify the connection

```sh
curl -fsS "$MAILROOM_URL/v1/whoami" \
  -H "Authorization: Bearer $MAILROOM_API_KEY" \
  -H "X-Mailroom-Product: $MAILROOM_PRODUCT"
```

Check that `product.slug` matches your project and `scope` is `test`. See [API authentication](api.md#authentication) for key permissions.

## 3. Choose a sending method

| What you want to send | How to start |
| --- | --- |
| A sign-in link or a password reset | [Send an authentication email](api.md#send-an-authentication-email) |
| An email rendered by your app | [Send a transactional email](api.md#send-a-direct-transactional-email) |
| A welcome series or timed reminders | [Start a flow](automation.md#choose-a-trigger) |
| An announcement to subscribers | [Create a campaign](campaigns.md) |
| An update to users selected by your app | [Connect your audience](campaign-audiences.md) |

Use the [TypeScript SDK](sdk.md) or follow a [framework example](campaign-examples.md) for Next.js, Convex, Laravel, Python, Go or Rust. To connect a coding agent, follow the [MCP guide](mcp.md) or share the [plain-text introduction](/llms.txt).

## 4. Go live

Verify your domain under **Sending domains**. Check **Delivery logs** for your test results and create a dedicated key with the minimum permissions your app needs. A send key can trigger real mail. Campaign drafts and scheduling require a full key and separate approval to send.

Review [reports and integrations](platform.md) to track outcomes, configure webhooks and invite teammates.
