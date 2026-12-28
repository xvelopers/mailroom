const text = { type: 'string' };
const bool = { type: 'boolean' };
const number = { type: 'integer', minimum: 0 };
const nullable = (type: string) => ({ type: [type, 'null'] });
const array = (items: object) => ({ type: 'array', items });
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: 'object', additionalProperties: false, properties, required });
const key = { ...text, pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$' };
const email = { ...text, format: 'email', maxLength: 320 };
const consent = { ...bool, const: true, description: 'Confirm permission to contact this audience.' };
const source = (name: string) => ({ ...text, const: name });
const recipient = object({ email, locale: { ...text, pattern: '^[a-zA-Z0-9_-]{1,35}$' },
  attributes: { type: 'object', additionalProperties: true } }, ['email']);

export const draftFields = {
  name: { ...text, minLength: 1, maxLength: 100 },
  template: { ...key, description: 'An updates template key with saved content.' },
  audience: {
    type: 'object', description: 'Choose exactly one audience. Without a segment, contacts targets all saved contacts.',
    oneOf: [
      object({ source: source('contacts'), segment: { ...key, description: 'Saved Mailroom segment ID.' } }, ['source']),
      object({ source: source('connected_app'), segment: { ...key, description: 'Optional application segment, echoed by list and check.' } }, ['source']),
      object({ source: source('csv'), consent, csv: { ...text, description: 'UTF-8 CSV with an email header. Up to 1,000 recipients and 1 MiB.' } }),
      object({ source: source('direct'), consent, recipients: { ...array({ oneOf: [email, recipient] }), minItems: 1, maxItems: 10000 } }),
    ],
  },
  variant_a: { ...key, default: 'default' }, variant_b: { ...key, description: 'Optional different variant for a 50/50 split.' },
  track: { ...bool, default: false }, goal: { ...key, description: 'Declared conversion event.' },
  topic_consent: { ...text, enum: ['explicit','preferences'], default: 'explicit' },
};
export const draftRequired = ['name','template','audience'];
export const scheduleFields = {
  confirm: { ...bool, const: true, description: 'Set true only after reviewing recipients. This queues real delivery.' },
  scheduled_at: { ...number, description: 'Unix milliseconds in the future. Omit for the next available tick.' },
};
export const pageField = { ...number, maximum: 999999, default: 0 };
export const viewField = { ...text, enum: ['all','eligible','excluded','skipped'], default: 'all' };
const counts = Object.fromEntries(['eligible','pending','excluded','sent','delivered','failed','suppressed','uncertain','opened','clicked','converted'].map(k => [k, number]));
const summary = {
  id: text, name: text, segment_name: text, status: { ...text, enum: ['draft','scheduled','running','completed','cancelled'] },
  scheduled_at: nullable('integer'), created_at: number,
};
const report = object({ ...summary, updated_at: number, template_key: key, variant_a: text, variant_b: nullable('string'),
  goal: nullable('string'), track: { type: 'integer', enum: [0,1] }, topic: nullable('string'), explicit_opt_ins: bool,
  audience_source: { ...text, enum: ['contacts','csv','direct','connected_app'] }, audience_error: nullable('string'),
  progress_batch: number, metrics: array(object({ variant: text, ...counts })), exclusions: array(object({ reason: text, count: number })),
});
const page = (schema: object) => object({ data: array(schema), next_page: nullable('integer') });
const json = (schema: object) => ({ 'application/json': { schema } });
const response = (schema: object, status = 200) => ({
  [status]: { description: 'Success', content: json(schema) },
  default: { description: 'Request failed', content: json(object({ error: object({ code: text, message: text }) })) },
});
const param = (name: string, location: string, schema: object, description: string) =>
  ({ name, in: location, schema, description, required: location === 'path' });
const id = param('id', 'path', text, 'Campaign ID returned by create.');
const product = param('X-Mailroom-Product', 'header', key, 'Expected project slug. Required for admin keys.');
const index = param('page','query',pageField,'Zero-based page, 25 items per page.');
const examples = {
  saved: { source: 'contacts', segment: 'seg_example' },
  app: { source: 'connected_app', segment: 'premium-users' },
  direct: { source: 'direct', consent: true, recipients: [{ email: 'alex@example.test', attributes: { first_name: 'Alex' } }] },
  csv: { source: 'csv', consent: true, csv: 'email,first_name\nalex@example.test,Alex' },
};

export const campaignSpec = {
  openapi: '3.1.0',
  info: { title: 'Mailroom Campaigns', version: '1.0.0', description:
    'Create a draft, review the audience and explicitly schedule delivery. Use a project key. Read keys can inspect campaigns. Only full keys can modify them. Test and send keys cannot access campaigns. Times are Unix milliseconds.' },
  servers: [{ url: '/v1' }],
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }, schemas: { Campaign: report } },
  security: [{ bearer: [] }],
  paths: {
    '/segments': { parameters: [product], get: { tags: ['Campaigns'], operationId: 'listSegments', summary: 'List saved audiences',
      responses: response(object({ data: array(object({ id: text, name: text })) })) } },
    '/campaigns': { parameters: [product], get: { tags: ['Campaigns'], operationId: 'listCampaigns', summary: 'List campaigns',
      parameters: [index], responses: response(page(object({ ...summary, sent: number }))) },
      post: { tags: ['Campaigns'], operationId: 'createCampaign', summary: 'Create a draft without sending',
        description: 'Up to 2 MiB per request. Reuse an Idempotency-Key only for identical retries within 24 hours.',
        parameters: [param('Idempotency-Key','header',{ ...text, maxLength: 255, pattern: '^[!-+\\x2D-~]+$' },'A unique operation ID, without personal data.')],
        requestBody: { required: true, content: { 'application/json': { schema: object(draftFields, draftRequired),
          examples: Object.fromEntries(Object.entries(examples).map(([k,audience]) => [k, { value: { name: 'Monthly news', template: 'newsletter', audience } }])) } } },
        responses: response({ $ref: '#/components/schemas/Campaign' },201) } },
    '/campaigns/{id}': { parameters: [product,id], get: { tags: ['Campaigns'], operationId: 'getCampaign', summary: 'Review a campaign and its metrics',
      responses: response({ $ref: '#/components/schemas/Campaign' }) } },
    '/campaigns/{id}/recipients': { parameters: [product,id], get: { tags: ['Campaigns'], operationId: 'listCampaignRecipients', summary: 'Inspect the reviewed recipients',
      parameters: [index, param('view','query',viewField,'Filter by eligibility.')],
      responses: response(page(object({ contact_id: text, email, variant: text, status: text, reason: nullable('string'), delivery: nullable('string') }))) } },
    '/campaigns/{id}/schedule': { parameters: [product,id], post: { tags: ['Campaigns'], operationId: 'scheduleCampaign', summary: 'Schedule live delivery',
      requestBody: { required: true, content: json(object(scheduleFields, ['confirm'])) }, responses: response({ $ref: '#/components/schemas/Campaign' }) } },
    '/campaigns/{id}/cancel': { parameters: [product,id], post: { tags: ['Campaigns'], operationId: 'cancelCampaign', summary: 'Cancel pending delivery',
      description: 'A send already in progress may still finish.', requestBody: { required: true, content: json(object({})) },
      responses: response({ $ref: '#/components/schemas/Campaign' }) } },
  },
};
