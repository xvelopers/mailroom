import { Hono, type Context } from 'hono';
import { HttpError } from '../lib/util';
import { draftFields, draftRequired, pageField, scheduleFields, viewField } from '../lib/campaignSpec';
import { MCP_VERSION } from '../lib/mcpManifest';
import type { Env } from '../env';
import { guide } from '../guide';
import { api, requireApiKey, type Vars } from './api';

/**
 * MCP server (Streamable HTTP, stateless, JSON responses). A thin layer over the REST API:
 * every tool becomes one /v1 request made with the caller's own key, so tools and REST
 * always behave the same.
 */
type Bindings = { Bindings: Env; Variables: Vars };
export const mcp = new Hono<Bindings>();
type McpContext = Context<Bindings>;

const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const CURRENT = '2026-07-28';
const VERSIONS = [CURRENT, ...LEGACY];
const SERVER_INFO = { name: 'mailroom', title: 'Mailroom', version: MCP_VERSION };
const IDEMPOTENCY = {
  idempotency_key: { type: 'string', maxLength: 255, pattern: '^[!-+\\x2D-~]+$', description: 'Stable ID for one send or event. Reuse it with identical inputs when retrying within 24 hours.' },
};

type Args = Record<string, any>;
type Tool = {
  name: string;
  description: string;
  input: Record<string, unknown>;
  required?: string[];
  call: (a: Args) => { method: string; path: string; body?: unknown };
};

const str = (description: string) => ({ type: 'string', description });
const obj = (description: string) => ({ type: 'object', description });
const arr = (description: string, items: Record<string, unknown> = { type: 'object' }) => ({ type: 'array', description, items });
const enc = encodeURIComponent;
const without = (a: Args, ...keys: string[]) => Object.fromEntries(Object.entries(a).filter(([k]) => !keys.includes(k) && k !== 'product'));

const TOOLS: Tool[] = [
  {
    name: 'verify_project', description: 'Check the API key project and permission level before taking action.',
    input: { product: str('Expected project slug. A mismatch fails without sending.') },
    call: () => ({ method: 'GET', path: '/whoami' }),
  },
  {
    name: 'get_instructions',
    description: 'The full integration guide: what the app must do, what not to do, API shapes, template syntax. Read it before integrating.',
    input: {},
    call: () => ({ method: 'GUIDE', path: '' }),
  },
  {
    name: 'get_status',
    description: "Start here. What's set up for this product and what's left (domains, preferences URL, templates, events, sequences), each failing item with its fix; declared events and which sequences they start/stop; last 24h of sending.",
    input: {},
    call: () => ({ method: 'GET', path: '/checklist' }),
  },
  {
    name: 'update_product_settings',
    description: 'Change this product\'s preferences_url (the app\'s email settings page), login_base_url (the app endpoint {{ login_url }} links point to), reply_to, from_name or default_locale.',
    input: {
      preferences_url: str('https URL of the app page where signed-in users manage their emails'),
      login_base_url: str('https URL of the app endpoint that verifies {{ login_url }} links and signs the user in, e.g. https://api.example.com/email/login (no query string)'),
      reply_to: str('email'),
      from_name: str('default sender name'),
      default_locale: str('e.g. en'),
    },
    call: (a) => ({ method: 'PATCH', path: '/product', body: without(a) }),
  },
  {
    name: 'rotate_login_secret',
    description:
      'Create (or replace) the secret that signs {{ login_url }} links. Returned ONCE: write it straight into the app\'s server env (e.g. MAILROOM_LOGIN_SECRET), never into code or the browser. ' +
      'Replacing it means links already sent stop verifying once the app uses the new one. Only call this when setting up sign-in links or when the person asks to rotate.',
    input: {},
    call: () => ({ method: 'POST', path: '/product/login-secret' }),
  },

  // Events
  { name: 'list_event_types', description: 'Declared events, how often each was received, and which sequences use them.', input: {}, call: () => ({ method: 'GET', path: '/event-types' }) },
  {
    name: 'declare_event',
    description: 'Declare (or update) an event the app will send, e.g. "user.signed_up". Events must be declared before the app sends them or a sequence uses them.',
    input: { name: str('thing.past_tense, e.g. account.connected'), description: str('When the app sends it'), properties: obj('Documentation: attributes/properties sent with it, e.g. {"plan":"free | pro"}') },
    required: ['name', 'description'],
    call: (a) => ({ method: 'PUT', path: `/event-types/${enc(a.name)}`, body: without(a, 'name') }),
  },
  { name: 'delete_event_type', description: 'Remove a declared event (refused while a sequence uses it).', input: { name: str('event name') }, required: ['name'], call: (a) => ({ method: 'DELETE', path: `/event-types/${enc(a.name)}` }) },
  {
    name: 'send_event',
    description: 'Send an event exactly as the app would (POST /v1/events). Real: it starts sequences and sends real email, so test with a user whose email is your own.',
    input: { ...IDEMPOTENCY, event: str('declared event name'), user: obj('{ id, email, locale, attributes }; attributes = current state that templates and variant_from read'), properties: obj('details of this occurrence, available in the sequence\'s templates') },
    required: ['event', 'user'],
    call: (a) => ({ method: 'POST', path: '/events', body: without(a, 'idempotency_key') }),
  },

  // Templates
  { name: 'list_templates', description: 'All templates with their stream, topic and variants (language:version).', input: {}, call: () => ({ method: 'GET', path: '/templates' }) },
  { name: 'get_template', description: 'One template with every variant\'s subject/html/text and the variables it uses.', input: { key: str('template key') }, required: ['key'], call: (a) => ({ method: 'GET', path: `/templates/${enc(a.key)}` }) },
  {
    name: 'put_template',
    description:
      'Create or update a template. variants is the full set (one per language, optionally per version): existing variants not listed are removed and returned in removed_variants. Pass replace_variants: false to add or update only the listed ones; omit variants to change only the settings. ' +
      'Content can change with the user\'s data: use variables ({{ user.first_name | "there" }}) and conditions that nest ' +
      '({{#if user.state == "posted"}}…{{else if user.plan != "free" and user.posts > 3}}…{{else}}…{{/if}}; ops == != > < >= <=, and/or/not) ' +
      'for versions that share most text, or separate named variants (e.g. "posted", plus "default") picked by a sequence step\'s variant_from for really different emails. ' +
      'Values are read when the email goes out. Signed sign-in links: {{ login_url "/path" }} (7 days) or {{ login_url "/path" days=3 }}; needs login_base_url and a signing secret first. Syntax errors are rejected. Full syntax: get_instructions.',
    input: {
      key: str('stable kebab-case key, e.g. welcome'),
      name: str('display name'),
      stream: { type: 'string', enum: ['auth', 'updates'] },
      topic: str('updates only: what people can mute, e.g. tips'),
      description: str('what it is for'),
      from_name: str('sender name override'),
      from_local: str('part before the @ override, e.g. hello'),
      reply_to: str('reply-to override'),
      sample_data: obj('example data for previews'),
      variants: arr('[{ locale, variant?, subject, html?, text? }]. subject/html/text may use {{ vars }}, {{#if cond}}…{{else if cond}}…{{else}}…{{/if}}, {{#each list}}…{{/each}}'),
      replace_variants: { type: 'boolean', description: 'default true: variants not listed are removed. false = merge, keep the others' },
    },
    required: ['key'],
    call: (a) => ({ method: 'PUT', path: `/templates/${enc(a.key)}`, body: without(a, 'key') }),
  },
  {
    name: 'preview_template',
    description: 'Render a template without sending: which variant is picked for a locale/version and the resulting subject/html/text. Pass data (e.g. { user: { state: "posted" } }) to check each condition branch.',
    input: { key: str('template key'), locale: str('e.g. es'), variant: str('version, e.g. posted'), data: obj('variables (defaults to sample_data)') },
    required: ['key'],
    call: (a) => ({ method: 'POST', path: `/templates/${enc(a.key)}/preview`, body: without(a, 'key') }),
  },
  {
    name: 'delete_template_variant',
    description: 'Delete one variant (refused for the last one).',
    input: { key: str('template key'), locale: str('locale'), variant: str('version, default "default"') },
    required: ['key', 'locale'],
    call: (a) => ({ method: 'DELETE', path: `/templates/${enc(a.key)}/variants/${enc(a.locale)}/${enc(a.variant || 'default')}` }),
  },
  { name: 'delete_template', description: 'Delete a template (refused while a sequence uses it).', input: { key: str('template key') }, required: ['key'], call: (a) => ({ method: 'DELETE', path: `/templates/${enc(a.key)}` }) },
  {
    name: 'send_auth_email',
    description: 'Send an auth email now, exactly as the app would (POST /v1/send). Only auth templates.',
    input: { ...IDEMPOTENCY, template: str('auth template key'), to: str('recipient'), locale: str('e.g. en'), variant: str('version'), data: obj('variables') },
    required: ['template', 'to'],
    call: (a) => ({ method: 'POST', path: '/send', body: without(a, 'idempotency_key') }),
  },

  // Sequences & topics
  { name: 'list_sequences', description: 'All sequences: trigger, status, entry mode, steps, people in progress.', input: {}, call: () => ({ method: 'GET', path: '/sequences' }) },
  { name: 'get_sequence', description: 'One sequence with its steps (and step ids) and enrollment counts.', input: { key: str('sequence key') }, required: ['key'], call: (a) => ({ method: 'GET', path: `/sequences/${enc(a.key)}` }) },
  {
    name: 'put_sequence',
    description: 'Create or update a sequence. Steps replace the list: send back existing step ids to keep people\'s progress. Delays count from enrollment or the preceding step.',
    input: {
      key: str('kebab-case key'),
      name: str('display name'),
      trigger_event: str('Declared event name or built-in flow trigger (@created, @updated, @manual, @topic:<key>, @opened:<template>, @clicked:<template>, @join:<segment-id>, @leave:<segment-id>, @date:<segment-id>:<unix-ms>)'),
      exit_events: arr('declared events that stop it', { type: 'string' }),
      goal_event: str('Declared event measuring conversions within 30 days of enrollment'),
      entry: { type: 'string', enum: ['once', 'every_time'] },
      status: { type: 'string', enum: ['active', 'paused'] },
      allow_reenroll: { type: 'boolean', description: 'once-entry only: can start again after finishing' },
      resume_completed: { type: 'boolean', description: 'emails added later reach people who finished' },
      steps: arr('Send {id?,delay,template,variant_from?}, branch {condition:{source:"contact"|"event",field,operator,value?}, then:[], else:[]} or wait {wait_for:{event,timeout},then:[],else:[]}. Delays use minutes or 1d, 30m.'),
    },
    required: ['key'],
    call: (a) => ({ method: 'PUT', path: `/sequences/${enc(a.key)}`, body: without(a, 'key') }),
  },
  { name: 'delete_sequence', description: 'Delete a sequence and everyone\'s progress in it.', input: { key: str('sequence key') }, required: ['key'], call: (a) => ({ method: 'DELETE', path: `/sequences/${enc(a.key)}` }) },
  { name: 'list_topics', description: 'Topics people can mute.', input: {}, call: () => ({ method: 'GET', path: '/topics' }) },
  {
    name: 'put_topic',
    description: 'Create or update a topic.',
    input: { key: str('e.g. tips'), name: str('shown to users'), description: str('shown to users'), default_subscribed: { type: 'boolean' } },
    required: ['key'],
    call: (a) => ({ method: 'PUT', path: `/topics/${enc(a.key)}`, body: without(a, 'key') }),
  },

  // People & logs
  {
    name: 'get_contact_timeline',
    description: 'Read recent deliveries, inbound activity, events, sequences and subscription status for a single contact. Excludes message bodies.',
    input: { id: str('app user ID or email') },
    required: ['id'],
    call: (a) => ({ method: 'GET', path: `/contacts/${enc(a.id)}/timeline` }),
  },
  { name: 'get_contact', description: 'A user by app user id or email: attributes, language, topic preferences.', input: { id: str('app user id or email') }, required: ['id'], call: (a) => ({ method: 'GET', path: `/contacts/${enc(a.id)}` }) },
  {
    name: 'list_messages',
    description: 'Recent emails and their status (sent, delivered, bounced, complained, failed, suppressed) with errors.',
    input: { to: str('filter by recipient'), limit: { type: 'number' } },
    call: (a) => ({ method: 'GET', path: `/messages?${new URLSearchParams(Object.entries({ to: a.to, limit: a.limit }).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))}` }),
  },

  {
    name: 'list_segments', description: 'List saved Mailroom audience segment IDs and names.',
    input: {}, call: () => ({ method: 'GET', path: '/segments' }),
  },
  {
    name: 'list_campaigns', description: 'List campaign summaries, 25 per page starting at zero.',
    input: { page: pageField }, call: a => ({ method: 'GET', path: '/campaigns?page=' + enc(a.page ?? 0) }),
  },
  {
    name: 'create_campaign', description: 'Create a draft from an updates template. This does not schedule or send. Review the recipients before requesting delivery.',
    input: { ...draftFields, idempotency_key: { ...IDEMPOTENCY.idempotency_key, description: 'Unique draft request ID. Reuse for identical retries within 24 hours.' } },
    required: draftRequired,
    call: a => ({ method: 'POST', path: '/campaigns', body: without(a, 'idempotency_key') }),
  },
  {
    name: 'get_campaign', description: 'Review campaign status, exclusions and per-variant results.',
    input: { id: str('Campaign ID') }, required: ['id'],
    call: a => ({ method: 'GET', path: '/campaigns/' + enc(a.id) }),
  },
  {
    name: 'list_campaign_recipients', description: 'Review recipient addresses and delivery states for a campaign. Contains personal data.',
    input: { id: str('Campaign ID'), page: pageField, view: viewField }, required: ['id'],
    call: a => ({ method: 'GET', path: '/campaigns/' + enc(a.id) + '/recipients?page=' + enc(a.page ?? 0) + '&view=' + enc(a.view ?? 'all') }),
  },
  {
    name: 'schedule_campaign', description: 'Queue live email delivery for a reviewed campaign. Only call with explicit user approval of the audience, content and timing.',
    input: { id: str('Campaign ID'), ...scheduleFields }, required: ['id','confirm'],
    call: a => ({ method: 'POST', path: '/campaigns/' + enc(a.id) + '/schedule', body: without(a, 'id') }),
  },
  {
    name: 'cancel_campaign', description: 'Cancel a campaign and stop pending deliveries. In-flight sends may finish.',
    input: { id: str('Campaign ID') }, required: ['id'],
    call: a => ({ method: 'POST', path: '/campaigns/' + enc(a.id) + '/cancel', body: {} }),
  },

  // Admin key only
  { name: 'list_products', description: 'Admin key only: every product.', input: {}, call: () => ({ method: 'GET', path: '/products' }) },
  {
    name: 'create_product',
    description: 'Admin key only: add a product (creates its auth./updates. sending domains in Mailroom; a person then verifies them in the dashboard).',
    input: { slug: str('e.g. example-app'), name: str('display name'), domain: str('root domain'), default_locale: str('e.g. en'), from_name: str('sender name') },
    required: ['slug', 'name', 'domain'],
    call: (a) => ({ method: 'POST', path: '/products', body: without(a) }),
  },
];

const PRODUCT_ARG = { product: str('Expected project slug. Required for admin keys unless supplied by header.') };

const ADMIN_TOOLS = new Set(['create_product', 'list_products']);
const readOnly = (name: string) => name === 'verify_project' || /^(list_|get_|preview_)/.test(name);
function permitted(scope: Vars['scope'], name: string) {
  if (name === 'get_instructions' || name === 'verify_project') return true;
  if (scope === 'read') return readOnly(name);
  if (scope === 'test' || scope === 'send') return name === 'send_event' || name === 'send_auth_email';
  return scope === 'full';
}
function toolList(admin: boolean, scope: Vars['scope']) {
  return TOOLS.filter((t) => (admin || !ADMIN_TOOLS.has(t.name)) && permitted(scope,t.name)).map((t) => ({
    name: t.name,
    description: t.description,
    annotations: {
      readOnlyHint: readOnly(t.name),
      destructiveHint: !readOnly(t.name) && !['create_product', 'create_campaign', 'send_event', 'send_auth_email'].includes(t.name),
      idempotentHint: readOnly(t.name),
      openWorldHint: !readOnly(t.name),
    },
    inputSchema: { type: 'object', properties: { ...t.input, ...(!ADMIN_TOOLS.has(t.name) && PRODUCT_ARG) },
      ...(t.required ? { required: t.required } : {}), additionalProperties: false },
  }));
}

const toolError = (text: string) => ({ content: [{ type: 'text', text }], isError: true });
function isObject(value: unknown): value is Args {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function callTool(c: McpContext, name: string, args: Args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool || !permitted(c.get('scope'),name) || (ADMIN_TOOLS.has(name) && !c.get('admin'))) return toolError('Unknown or unavailable tool');
  if (!isObject(args)) return toolError('Expected an object for arguments');
  for (const r of tool.required || []) if (args[r] == null) return toolError('Missing argument: ' + r);
  for (const [key, value] of Object.entries(args)) {
    if (key === 'product') {
      if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(value)) return toolError('Invalid product slug');
      if (!c.get('admin')) {
        const match = await c.env.DB.prepare('SELECT id FROM products WHERE id = ? AND slug = ?').bind(c.get('productId'), value).first();
        if (!match) return toolError('This key belongs to a different project.');
      }
      continue;
    }
    if (!Object.hasOwn(tool.input, key)) return toolError('Unknown argument: ' + key);
    const schema = tool.input[key] as { type: string; enum?: string[] };
    const valid = schema.type === 'array' ? Array.isArray(value) : schema.type === 'object' ? isObject(value) : schema.type === 'integer' ? Number.isSafeInteger(value) : typeof value === schema.type;
    if (!valid || (schema.enum && !schema.enum.includes(value))) return toolError('Invalid argument: ' + key);
    if (['id', 'key', 'name', 'locale', 'variant'].includes(key) && (value === '.' || value === '..')) return toolError('Invalid path parameter');
  }
  const req = tool.call(args);
  if (req.method === 'GUIDE') return { content: [{ type: 'text', text: guide(c.env.APP_URL) }] };
  const headers: Record<string, string> = { authorization: c.req.header('authorization')! };
  const expected = c.req.header('x-mailroom-product');
  if (expected && args.product && args.product !== expected) return toolError('Project does not match X-Mailroom-Product.');
  if (args.product || expected) headers['x-mailroom-product'] = args.product || expected;
  if (args.idempotency_key !== undefined) {
    if (!/^[\x21-\x7e]{1,255}$/.test(args.idempotency_key) || args.idempotency_key.includes(',')) return toolError('Invalid idempotency_key');
    headers['idempotency-key'] = args.idempotency_key;
  }
  if (req.body !== undefined) headers['content-type'] = 'application/json';
  const res = await api.fetch(new Request('https://mailroom.internal' + req.path, {
    method: req.method, headers, body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
  }), c.env, c.executionCtx);
  const text = await res.text();
  let pretty = text;
  try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch {}
  return { content: [{ type: 'text', text: pretty }], isError: !res.ok };
}

const rpcError = (id: unknown, code: number, message: string, data?: unknown) =>
  ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, data } });

async function handle(c: McpContext, msg: Args, modern: boolean) {
  const { id, method, params } = msg;
  const ok = (result: object) => ({ jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result } : result });
  const cache = modern ? { ttlMs: 0, cacheScope: 'private' } : {};
  if (msg.jsonrpc !== '2.0' || typeof method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && !Number.isInteger(id))) return rpcError(null, -32600, 'Invalid request');
  if (id === undefined) return null;
  switch (method) {
    case 'initialize':
      if (modern) return rpcError(id, -32601, 'Use server/discover');
      return ok({
        protocolVersion: LEGACY.includes(params?.protocolVersion) ? params.protocolVersion : LEGACY[0],
        capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: guide(c.env.APP_URL),
      });
    case 'server/discover':
      return ok({ resultType: 'complete', supportedVersions: VERSIONS, serverInfo: SERVER_INFO,
        capabilities: { tools: {} }, ttlMs: 0, cacheScope: 'private', instructions: guide(c.env.APP_URL) });
    case 'ping': return ok({});
    case 'tools/list': return ok({ ...cache, tools: toolList(c.get('admin'),c.get('scope')) });
    case 'tools/call':
      if (typeof params?.name !== 'string') return rpcError(id, -32602, 'Provide a tool name');
      return ok(await callTool(c, params.name, params.arguments ?? {}));
    case 'resources/list': return ok({ ...cache, resources: [] });
    case 'prompts/list': return ok({ ...cache, prompts: [] });
    default: return rpcError(id, -32601, 'Method not found');
  }
}

mcp.onError((error, c) => {
  if (error instanceof HttpError && error.status === 401) {
    c.header('WWW-Authenticate', 'Bearer realm="Mailroom"');
    return c.json(rpcError(null, -32001, 'A valid Mailroom API key is required'), 401);
  }
  return c.json(rpcError(null, -32603, 'Internal server error'), 500);
});

mcp.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  const origin = c.req.header('origin');
  if (origin !== undefined && origin !== new URL(c.env.APP_URL).origin) return c.json(rpcError(null, -32000, 'Forbidden origin'), 403);
  await next();
});

mcp.post('/', requireApiKey, async (c) => {
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json(rpcError(null, -32700, 'Parse error'), 400); }
  if (!isObject(body)) return c.json(rpcError(null, -32600, 'Expected one request'), 400);
  const version = c.req.header('MCP-Protocol-Version');
  const declared = body.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  const modern = declared !== undefined || version === CURRENT;
  if (modern && (version !== declared || c.req.header('Mcp-Method') !== body.method ||
      (body.method === 'tools/call' && c.req.header('Mcp-Name') !== body.params?.name))) {
    return c.json(rpcError(body.id, -32020, 'MCP headers do not match request'), 400);
  }
  if ((version && !VERSIONS.includes(version)) || (declared !== undefined && declared !== CURRENT)) {
    return c.json(rpcError(body.id, -32022, 'Unsupported protocol version', { supported: VERSIONS, requested: version ?? declared }), 400);
  }
  const result = await handle(c, body, modern);
  return result ? c.json(result) : c.body(null, 202);
});

// Stateless HTTP only. There is no session to delete or unsolicited SSE stream.
mcp.on(['GET', 'DELETE'], '/', (c) => c.body(null, 405, { Allow: 'POST' }));
