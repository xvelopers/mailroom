export const MCP_VERSION = '0.4.0';

// Keep published metadata identical to the running server without baking in a deployment.
export function mcpManifest(appUrl: string) {
  const { hostname, origin } = new URL(appUrl);
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: hostname.split('.').reverse().join('.') + '/mailroom',
    title: 'Mailroom',
    description: 'Manage Mailroom campaigns, templates, events, flows and delivery history.',
    version: MCP_VERSION,
    websiteUrl: origin + '/llms.txt',
    remotes: [{
      type: 'streamable-http',
      url: origin + '/mcp',
      headers: [{
        name: 'Authorization',
        description: 'Bearer followed by a space and your Mailroom project API key',
        isRequired: true,
        isSecret: true,
      }],
    }],
  };
}
