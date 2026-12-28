import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env, Product } from '../env';
import { HttpError, isKey, newId, now } from '../lib/util';
import { campaignExclusions, campaignMetrics, campaignRecipients, cancelCampaign, createCampaign, getCampaign, listCampaigns, scheduleCampaign } from '../services/campaigns';
import { directRecipients, type ExternalAudience } from '../services/campaignAudience';
import { idempotentRequest } from '../services/idempotency';
import { listSegments } from '../services/segments';
import type { Vars } from './api';

type Bindings = { Bindings: Env; Variables: Vars };
type C = Context<Bindings>;
const invalid = (message: string): never => { throw new HttpError(422, message, 'invalid_campaign'); };

function fields(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('Expected a JSON object.');
  for (const key of Object.keys(input)) if (!allowed.includes(key)) invalid('Unexpected field: ' + key.slice(0, 60));
  return input as Record<string, unknown>;
}

function key(value: unknown, label: string) {
  if (typeof value !== 'string' || !isKey(value)) return invalid('Invalid ' + label + '.');
  return value;
}

function readAudience(value: unknown): { segment: string; external?: ExternalAudience } {
  const { source } = fields(value, ['source', 'segment', 'recipients', 'csv', 'consent']);
  if (source === 'contacts' || source === 'connected_app') {
    const data = fields(value, ['source', 'segment']);
    const segment = data.segment === undefined ? undefined : key(data.segment, 'segment');
    return source === 'contacts' ? { segment: segment ?? '' } : { segment: '', external: { kind: 'app', segment } };
  }
  if (source !== 'csv' && source !== 'direct') return invalid('Choose contacts, connected_app, csv or direct.');
  const data = fields(value, ['source', 'consent', source === 'csv' ? 'csv' : 'recipients']);
  if (data.consent !== true) return invalid('Confirm permission to contact these recipients with audience.consent=true.');
  if (source === 'direct') return { segment: '', external: { kind: 'direct', recipients: directRecipients(data.recipients) } };
  if (typeof data.csv !== 'string') return invalid('Provide UTF-8 CSV text including an email header.');
  return { segment: '', external: { kind: 'csv', csv: data.csv } };
}

async function body(c: C): Promise<unknown> {
  try { return await c.req.json(); }
  catch { throw new HttpError(400, 'Body must be JSON', 'invalid_json'); }
}

function page(c: C) {
  const raw = c.req.query('page') ?? '0';
  if (!/^(0|[1-9]\d{0,5})$/.test(raw)) return invalid('Use a zero-based page number.');
  return Number(raw);
}
function paginated<T>(rows: T[], index: number) {
  return { data: rows.slice(0, 25), next_page: rows.length > 25 ? index + 1 : null };
}

async function report(env: Env, pid: string, id: string) {
  const campaign = await getCampaign(env, pid, id);
  const [metrics, exclusions] = await Promise.all([campaignMetrics(env, campaign), campaignExclusions(env, campaign)]);
  const snapshot = JSON.parse(campaign.content);
  // Keep the public report independent of private columns added by future migrations.
  return {
    id: campaign.id, name: campaign.name, segment_name: campaign.segment_name, status: campaign.status,
    scheduled_at: campaign.scheduled_at, created_at: campaign.created_at, updated_at: campaign.updated_at,
    template_key: campaign.template_key, variant_a: campaign.variant_a, variant_b: campaign.variant_b,
    goal: campaign.goal, track: campaign.track, progress_batch: campaign.progress_batch,
    audience_source: snapshot.source === 'app' ? 'connected_app' : snapshot.source ?? 'contacts',
    audience_error: campaign.audience_error, topic: snapshot.template.topic ?? null,
    explicit_opt_ins: !!snapshot.explicit, metrics, exclusions,
  };
}

export function registerCampaignApi(api: Hono<Bindings>, product: (c: C) => Promise<Product>) {
  api.get('/segments', async c => {
    const p = await product(c);
    return c.json({ data: (await listSegments(c.env, p.id)).map(({ id, name }) => ({ id, name })) });
  });
  api.get('/campaigns', async c => {
    const p = await product(c), index = page(c);
    return c.json(paginated(await listCampaigns(c.env, p.id, index), index));
  });
  api.get('/campaigns/:id', async c => c.json(await report(c.env, (await product(c)).id, c.req.param('id'))));
  api.get('/campaigns/:id/recipients', async c => {
    const campaign = await getCampaign(c.env, (await product(c)).id, c.req.param('id'));
    const index = page(c), view = c.req.query('view') ?? 'all';
    if (!['all','eligible','excluded','skipped'].includes(view)) return invalid('Invalid recipient filter.');
    return c.json(paginated(await campaignRecipients(c.env, campaign, index, view), index));
  });
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: () => { throw new HttpError(413, 'Request too large.', 'too_large'); } });
  api.post('/campaigns', limit(2 * 1024 * 1024), async c => {
    const p = await product(c), input = await body(c);
    return idempotentRequest(c.env, p.id, 'send', c.req.header('Idempotency-Key'), input, async () => {
      const b = fields(input, ['name','template','audience','variant_a','variant_b','goal','track','topic_consent']);
      if (typeof b.name !== 'string') return invalid('Provide a campaign name.');
      if (b.track !== undefined && typeof b.track !== 'boolean') return invalid('track must be a boolean.');
      if (b.topic_consent !== undefined && b.topic_consent !== 'explicit' && b.topic_consent !== 'preferences') {
        return invalid('topic_consent must be explicit or preferences.');
      }
      const { id } = await createCampaign(c.env, p, {
        nonce: newId('draft'), name: b.name.trim(), template: key(b.template, 'template key'),
        ...readAudience(b.audience), explicit: b.topic_consent !== 'preferences', track: b.track === true,
        a: b.variant_a === undefined ? 'default' : key(b.variant_a, 'variant_a'),
        b: b.variant_b === undefined ? '' : key(b.variant_b, 'variant_b'),
        goal: b.goal === undefined ? '' : key(b.goal, 'goal'),
      });
      return c.json(await report(c.env, p.id, id), 201);
    }, 'campaigns');
  });
  api.post('/campaigns/:id/schedule', limit(4096), async c => {
    const p = await product(c), id = c.req.param('id');
    const data = fields(await body(c), ['confirm','scheduled_at']);
    if (data.confirm !== true) return invalid('Review the recipients and set confirm=true to schedule live delivery.');
    const when = data.scheduled_at === undefined ? now() : data.scheduled_at;
    if (typeof when !== 'number' || !Number.isSafeInteger(when)) return invalid('Use a Unix timestamp in milliseconds.');
    await scheduleCampaign(c.env, p.id, id, when);
    return c.json(await report(c.env, p.id, id));
  });
  api.post('/campaigns/:id/cancel', limit(4096), async c => {
    const p = await product(c), id = c.req.param('id');
    fields(await body(c), []);
    await cancelCampaign(c.env, p.id, id);
    return c.json(await report(c.env, p.id, id));
  });
}
