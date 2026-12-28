# Mailroom MCP

Every Mailroom Worker includes a stateless Streamable HTTP server at `/mcp`. Each project has its own credentials. Use the API key from the installation that owns your project. Never send a self-hosted project key to another installation.

## Connect

1. In **Project settings**, create a dedicated project API key. Store it in the client's private environment as `MAILROOM_API_KEY`.
2. Under **Connect a coding agent**, copy the MCP URL. Use that URL in the client with an `Authorization` header containing `Bearer ` followed by the key.
3. Call `verify_project` with `{"product":"your-project-slug"}` and check both `product.slug` and `scope`. A mismatched slug fails. Set `X-Mailroom-Product` on your client or pass the expected `product` with each project tool call.
4. Read `get_instructions` for integration examples. Available tools follow the [key scope](api.md#authentication). Test keys simulate events and email. Read keys allow previews. Send and full keys can trigger real delivery. Use full access only for project changes.

For Codex, substitute your origin in `~/.codex/config.toml`.

```toml
[mcp_servers.mailroom]
url = "https://mailroom.example.com/mcp"
bearer_token_env_var = "MAILROOM_API_KEY"
```

In a checkout, set `MAILROOM_URL` to the origin, `MAILROOM_PRODUCT` to the expected project slug and run `npm run mcp:check`. The command verifies public metadata and the authentication challenge. When a project key is present it also verifies the project and reports the scope without sending messages.

## Common tasks

| Goal | Tools |
| --- | --- |
| Verify project and key permissions | `verify_project` |
| Check sending domains and integration requirements | `get_status`, `get_instructions` |
| Create and preview localized emails | `put_template`, `preview_template` |
| Configure automation | `declare_event`, `put_sequence`, `put_topic` |
| Diagnose a recipient issue | `get_contact_timeline`, `get_contact`, `list_messages` |
| Find segments and campaigns | `list_segments`, `list_campaigns` |
| Draft a campaign | `create_campaign` |
| Review results and recipients | `get_campaign`, `list_campaign_recipients` |
| Schedule or stop delivery | `schedule_campaign`, `cancel_campaign` |
| Trigger real mail | `send_event`, `send_auth_email` |

Use a full project key to create a [campaign](campaign-api.md) and a read or full key to review it. Check recipients and exclusions before asking for approval to schedule. Only call `schedule_campaign` with `confirm: true` after approval. Include `scheduled_at` in Unix milliseconds for a future send. Omitting it authorizes the next available tick.

Use a unique `idempotency_key` for each draft, event or send. Keep that value and the other arguments identical when retrying within 24 hours. See [retry behavior](api.md#retry-a-send-or-event). Admin-only tools are hidden from project keys. Use an admin key only for administration and specify the target product slug for project calls.

## Publish a self-hosted server

Registry publication is optional. It makes the origin, version and connection instructions public. The [official MCP Registry](https://modelcontextprotocol.io/registry/remote-servers) accepts a hosted server without an npm package.

For a custom domain you control, install the [official publisher](https://modelcontextprotocol.io/registry/quickstart) and complete the [deployment setup](deployment.md). The following sequence uses [HTTP namespace verification](https://modelcontextprotocol.io/registry/authentication#http-authentication). Substitute your deployment hostname.

```sh
npm run mcp:prepare
mcp-publisher validate .mcp-registry/server.json
npm run deploy
npm run mcp:check
mcp-publisher login http --domain mailroom.example.com --private-key-file .mcp-registry/signing.key
mcp-publisher publish .mcp-registry/server.json
```

Back up the ignored `.mcp-registry/signing.key` privately. Only its public key belongs in the Worker. Keep `MCP_REGISTRY_PUBLIC_KEY` in your deployment environment on subsequent releases. The Worker serves the proof at `/.well-known/mcp-registry-auth` and the manifest at `/mcp/server.json`. Bump `MCP_VERSION` in `src/lib/mcpManifest.ts` before publishing a new version.
