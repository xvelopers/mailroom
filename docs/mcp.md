# Mailroom MCP

Every Mailroom Worker includes a stateless Streamable HTTP server at `/mcp`. Each project has its own credentials. Use the API key from the installation that owns your project. Never send a self-hosted project key to another installation.

## Connect

1. In **Project settings**, create a dedicated project API key. Store it in the client's private environment as `MAILROOM_API_KEY`.
2. Under **Connect a coding agent**, copy the MCP URL. Use that URL in the client with an `Authorization` header containing `Bearer ` followed by the key.
3. Call `get_status` and verify the returned `product.slug`. Read `get_instructions` for integration examples. A project key can edit templates and trigger real mail. Use `preview_template` to check a template without sending it.

For Codex, substitute your origin in `~/.codex/config.toml`.

```toml
[mcp_servers.mailroom]
url = "https://mailroom.example.com/mcp"
bearer_token_env_var = "MAILROOM_API_KEY"
```

In a checkout, set `MAILROOM_URL` to the origin and run `npm run mcp:check`. The command verifies public metadata and the authentication challenge. When a project key is present it also initializes the server and checks its tools without sending messages.

## Common tasks

| Goal | Tools |
| --- | --- |
| Check sending domains and integration requirements | `get_status`, `get_instructions` |
| Create and preview localized emails | `put_template`, `preview_template` |
| Configure automation | `declare_event`, `put_sequence`, `put_topic` |
| Diagnose a recipient issue | `get_contact_timeline`, `get_contact`, `list_messages` |
| Trigger real mail | `send_event`, `send_auth_email` |

Use a unique `idempotency_key` for each event or send. Keep that value and the other arguments identical when retrying within 24 hours. See [retry behavior](api.md#retry-a-send-or-event). Admin-only tools are hidden from project keys. Use an admin key only for administration and specify the target product slug for project calls.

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
