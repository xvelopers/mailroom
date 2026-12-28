// The dashboard and the static documentation build share these stable URLs.
export const docGroups = [
  { title: 'Get started', pages: [
    ['start', 'Integration guide'],
    ['platform', 'Teams & integrations'],
    ['inbox-tools', 'Inbox'],
    ['automation', 'Flows'],
  ] },
  { title: 'Campaigns', pages: [
    ['campaigns', 'Campaigns & segments'],
    ['campaign-audiences', 'Connect your audience'],
    ['campaign-examples', 'Framework examples'],
  ] },
  { title: 'Developers', pages: [
    ['api', 'REST API'],
    ['campaign-api', 'Campaign API'],
    ['sdk', 'TypeScript SDK'],
    ['mcp', 'MCP'],
  ] },
  { title: 'Self-hosting', pages: [
    ['overview', 'Project overview', 'README.md'],
    ['deploy-button', 'Deploy to Cloudflare'],
    ['deployment', 'Setup & upgrades'],
    ['security', 'Security', 'SECURITY.md'],
    ['contributing', 'Contributing', 'CONTRIBUTING.md'],
  ] },
] as const;

export const docs = docGroups.flatMap(({ title, pages }) => pages.map(([id, label, file]) => ({
  id, label, group: title, file: file ?? 'docs/' + id + '.md',
})));

export function docsPath(slug?: string) {
  return (slug ? '/p/' + encodeURIComponent(slug) : '') + '/docs/';
}

export type DocsEntry = { title: string; html: string; headings: { id: string; text: string; level: number }[] };
export type SearchSection = { page: string; id: string; title: string; text: string };
