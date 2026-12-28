import { Hono, type Context, type MiddlewareHandler } from 'hono';
import type { Env, Product } from '../env';
import { findContact, serializeContact, setTopicSubscription, setUnsubscribedAll, upsertContact } from '../services/contacts';
import { getContactTimeline } from '../services/contactTimeline';
import { idempotentRequest } from '../services/idempotency';
import {
  awsStatus,
  createApiKey,
  createProduct,
  getProductById,
  listIdentities,
  listProducts,
  provisionDomain,
  pushDnsToCloudflare,
  setUpDomain,
  refreshDomainStatus,
  requireProduct,
  setupAws,
  updateProduct,
} from '../services/products';
import { loginRenderOptions, loginSecretInfo, rotateLoginSecret } from '../services/login';
import { sendEmail } from '../services/send';
import { createSetupLink } from '../services/setupLinks';
import { deleteSequence, listSequences, processDue, requireSequence, serializeSequence, trackEvent, upsertSequence } from '../services/sequences';
import {
  deleteTemplate,
  deleteVariant,
  listTemplates,
  listTopics,
  listVariants,
  pickVariant,
  renderVariant,
  requireTemplate,
  serializeTemplate,
  upsertTemplate,
  upsertTopic,
  upsertVariant,
} from '../services/templates';
import { HttpError, now, parseJson, sha256, timingSafeEqual } from '../lib/util';
import { deleteEventType, getEventType, listEventTypes, serializeEventType, upsertEventType } from '../services/events';
import { productChecklist } from '../services/status';
import { registerCampaignApi } from './campaigns';
import { guide } from '../guide';

import type { KeyScope } from '../services/products';
import { directEmail } from '../services/delivery';
import { bodyLimit } from 'hono/body-limit';
export type Vars = { productId: string | null; admin: boolean; scope: KeyScope };
type C = Context<{ Bindings: Env; Variables: Vars }>;

export const api = new Hono<{ Bindings: Env; Variables: Vars }>();

// JSON errors here too, so the MCP server (which calls this router directly) gets them.
api.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: { code: err.code, message: err.message } }, err.status as any);
  console.error(err);
  return c.json({ error: { code: 'internal', message: 'Internal error' } }, 500);
});

// ---------- Auth: Bearer <product key | admin key> ----------
export const requireApiKey: MiddlewareHandler<{ Bindings: Env; Variables: Vars }> = async (c, next) => {
  const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new HttpError(401, 'Missing Authorization: Bearer <api key>', 'unauthorized');
  if (c.env.ADMIN_API_KEY && timingSafeEqual(token, c.env.ADMIN_API_KEY)) {
    c.set('admin', true);
    c.set('scope', 'full');
    c.set('productId', null);
    return next();
  }
  const row = await c.env.DB.prepare('SELECT id, product_id, scope FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL')
    .bind(await sha256(token))
    .first<{ id: string; product_id: string | null; scope: KeyScope }>();
  if (!row) throw new HttpError(401, 'Invalid API key', 'unauthorized');
  c.executionCtx.waitUntil(c.env.DB.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(now(), row.id).run());
  c.set('admin', row.product_id === null);
  c.set('scope', row.scope);
  c.set('productId', row.product_id);
  return next();
};

api.use('*', requireApiKey);
api.use('*', async (c, next) => {
  const scope = c.get('scope');
  const route = c.req.path.replace(/^\/v1(?=\/)/, '');
  const send = c.req.method === 'POST' && ['/send','/events','/emails'].includes(route);
  const preview = c.req.method === 'POST' && /^\/templates\/[^/]+\/preview$/.test(route);
  const identity = route === '/whoami' && c.req.method === 'GET';
  if (!identity && scope !== 'full' && !(scope === 'read' && (c.req.method === 'GET' || preview))
      && !((scope === 'send' || scope === 'test') && send)) {
    throw new HttpError(403,'API key scope does not allow this action','forbidden');
  }
  await next();
});

const body = async <T = any>(c: C): Promise<T> => {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new HttpError(400, 'Body must be JSON', 'invalid_json');
  }
};

function requireAdmin(c: C) {
  if (!c.get('admin')) throw new HttpError(403, 'This endpoint needs an admin API key', 'forbidden');
}

/** Product keys act on their own product. Admin keys pick one with the X-Mailroom-Product header (slug). */
async function product(c: C): Promise<Product> {
  const pid = c.get('productId');
  const header = c.req.header('x-mailroom-product');
  const query = c.req.query('product');
  if (header && query && header !== query) throw new HttpError(403, 'Wrong project', 'wrong_project');
  if (pid) {
    const p = await getProductById(c.env, pid);
    const expected = header || query;
    if (!p || (expected && expected !== p.slug)) throw new HttpError(403, 'Wrong project', 'wrong_project');
    return p;
  }
  const slug = header || query;
  if (!slug) throw new HttpError(400, 'Admin keys must name a product: X-Mailroom-Product: <slug>', 'product_required');
  return requireProduct(c.env, slug);
}

registerCampaignApi(api, product);

// ---------- Sending ----------

api.get('/whoami', async c => {
  const p = await product(c);
  return c.json({ product: { slug: p.slug, name: p.name }, scope: c.get('scope') });
});

api.post('/emails', bodyLimit({ maxSize: 1024 * 1024 }), async c => {
  const p = await product(c), input = await body(c);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(422, 'Provide an email object.');
  const simulate = c.get('scope') === 'test';
  return idempotentRequest(c.env,p.id,'send',c.req.header('Idempotency-Key'),
    input,async () => c.json(await directEmail(c.env,p,input,simulate)), simulate ? 'test-emails' : 'emails');
});

/**
 * Send one auth email now (sign-in link, code, reset, verification, security alert).
 * Only auth templates: everything else goes through events → sequences.
 * Nothing in `data` is stored.
 */
api.post('/send', async (c) => {
  const p = await product(c);
  const b = await body(c);
  const simulate = c.get('scope') === 'test';
  return idempotentRequest(c.env, p.id, 'send', c.req.header('Idempotency-Key'), b, async () => {
    if (!b?.template) throw new HttpError(400, '`template` is required', 'template_required');
    const t = await requireTemplate(c.env, p.id, b.template);
    if (t.stream !== 'auth') {
      throw new HttpError(
        400,
        `"${t.key}" is an updates template. /v1/send is for auth emails only; send an event (POST /v1/events) and let a sequence send it.`,
        'not_auth_template',
      );
    }
    const res = await sendEmail(c.env, p, {
      template: b.template,
      simulate,
      to: b.to,
      user: b.user,
      locale: b.locale,
      variant: b.variant,
      data: b.data,
    });
    return c.json(res, res.status === 'failed' ? 502 : 200);
  }, simulate ? 'test-send' : undefined);
});

/** Something happened in the product. Starts/stops sequences. */
api.post('/events', async (c) => {
  const p = await product(c);
  const b = await body(c);
  if (c.get('scope') === 'test') {
    if (!b?.user?.id || typeof b?.event !== 'string' || !await getEventType(c.env,p.id,b.event))
      throw new HttpError(400,'Provide a declared event and user id.');
    return idempotentRequest(c.env, p.id, 'events', c.req.header('Idempotency-Key'), b,
      async () => c.json({ simulated: true, event: b.event, sequences: [] }), 'test-events');
  }
  return idempotentRequest(c.env, p.id, 'events', c.req.header('Idempotency-Key'), b, async () => {
    const res = await trackEvent(c.env, p, { event: b?.event, user: b?.user, properties: b?.properties });
    // Zero-delay first steps go out right away instead of waiting for the next cron tick.
    if (res.resumed.length || res.sequences.some((s: any) => s.enrolled && s.next_run_at <= now())) c.executionCtx.waitUntil(processDue(c.env, 20));
    return c.json(res);
  });
});

// ---------- Declared events ----------

api.get('/event-types', async (c) => {
  const p = await product(c);
  const rows = await listEventTypes(c.env, p.id);
  return c.json({ event_types: await Promise.all(rows.map((e) => serializeEventType(c.env, e))) });
});

api.get('/event-types/:name', async (c) => {
  const p = await product(c);
  const e = await getEventType(c.env, p.id, c.req.param('name'));
  if (!e) throw new HttpError(404, `Event "${c.req.param('name')}" is not declared`, 'not_found');
  return c.json(await serializeEventType(c.env, e));
});

/** { description: "When the app sends it", properties?: { attr: "what it holds" } } */
api.put('/event-types/:name', async (c) => {
  const p = await product(c);
  const b = await c.req.json().catch(() => ({}));
  return c.json(await upsertEventType(c.env, p.id, c.req.param('name'), b));
});

api.delete('/event-types/:name', async (c) => {
  const p = await product(c);
  await deleteEventType(c.env, p.id, c.req.param('name'));
  return c.json({ deleted: true });
});

/** The full integration guide (the public /llms.txt only covers getting started). */
api.get('/guide', (c) => c.text(guide(c.env.APP_URL.replace(/\/$/, ''))));

/** What's set up and what's left, for this product. */
api.get('/checklist', async (c) => c.json(await productChecklist(c.env, await product(c))));

// ---------- Contacts ----------

api.put('/contacts/:id', async (c) => {
  const p = await product(c);
  const b = await body(c);
  const ct = await upsertContact(c.env, p.id, { ...b, id: c.req.param('id') });
  return c.json(await serializeContact(c.env, ct));
});

api.get('/contacts/:id', async (c) => {
  const p = await product(c);
  const ct = await findContact(c.env, p.id, c.req.param('id'));
  if (!ct) throw new HttpError(404, 'Contact not found', 'not_found');
  return c.json(await serializeContact(c.env, ct));
});

api.get('/contacts/:id/timeline', async (c) => {
  const p = await product(c);
  const ct = await findContact(c.env, p.id, c.req.param('id'));
  if (!ct) throw new HttpError(404, 'Contact not found', 'not_found');
  return c.json(await getContactTimeline(c.env, p.id, ct.id));
});

api.delete('/contacts/:id', async (c) => {
  const p = await product(c);
  const ct = await findContact(c.env, p.id, c.req.param('id'));
  if (ct) await c.env.DB.prepare('DELETE FROM contacts WHERE id = ?').bind(ct.id).run();
  return c.json({ deleted: !!ct });
});

/**
 * { topics: { "tips": false }, unsubscribed_all?: boolean, email?, locale? }
 * With `email`, a user Mailroom doesn't know yet is created first (e.g. existing users
 * changing settings before they've sent any event).
 */
api.patch('/contacts/:id/preferences', async (c) => {
  const p = await product(c);
  const b = await body(c);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(422, 'Provide a preferences object.');
  if (b.unsubscribed_all !== undefined && typeof b.unsubscribed_all !== 'boolean') {
    throw new HttpError(422, 'unsubscribed_all must be a boolean.');
  }
  const { topics = {} } = b;
  if (!topics || typeof topics !== 'object' || Array.isArray(topics)) {
    throw new HttpError(422, 'topics must be an object.');
  }
  // Validate the entire patch before creating a contact or changing any preferences.
  const updates: [string, boolean][] = [];
  for (const [key, value] of Object.entries(topics)) {
    if (typeof value !== 'boolean') throw new HttpError(422, 'Each topic preference must be a boolean.');
    updates.push([key, value]);
  }
  let ct = await findContact(c.env, p.id, c.req.param('id'));
  if (!ct && b.email) ct = await upsertContact(c.env, p.id, { id: c.req.param('id'), email: b.email, locale: b.locale });
  if (!ct) throw new HttpError(404, 'Unknown user: include `email` to create them', 'not_found');
  for (const [key, value] of updates) await setTopicSubscription(c.env, ct.id, key, value);
  if (typeof b.unsubscribed_all === 'boolean') await setUnsubscribedAll(c.env, ct.id, b.unsubscribed_all);
  return c.json(await serializeContact(c.env, (await findContact(c.env, p.id, ct.id))!));
});

// ---------- Templates ----------

api.get('/templates', async (c) => {
  const p = await product(c);
  const rows = await listTemplates(c.env, p.id);
  return c.json({ templates: rows.map((t) => ({ key: t.key, name: t.name, stream: t.stream, topic: t.topic, variants: t.variant_list, updated_at: t.updated_at })) });
});

api.get('/templates/:key', async (c) => {
  const p = await product(c);
  return c.json(await serializeTemplate(c.env, await requireTemplate(c.env, p.id, c.req.param('key'))));
});

/** Create or update a template and (optionally) its language variants in one call. */
api.put('/templates/:key', async (c) => {
  const p = await product(c);
  return c.json(await upsertTemplate(c.env, p, c.req.param('key'), await body(c)));
});

api.put('/templates/:key/variants/:locale/:variant?', async (c) => {
  const p = await product(c);
  const t = await requireTemplate(c.env, p.id, c.req.param('key'));
  const b = await body(c);
  await upsertVariant(c.env, p, t.id, { ...b, locale: c.req.param('locale'), variant: c.req.param('variant') || 'default' });
  return c.json(await serializeTemplate(c.env, t));
});

api.delete('/templates/:key/variants/:locale/:variant?', async (c) => {
  const p = await product(c);
  const t = await requireTemplate(c.env, p.id, c.req.param('key'));
  await deleteVariant(c.env, t.id, c.req.param('locale'), c.req.param('variant') || 'default');
  return c.json(await serializeTemplate(c.env, t));
});

api.delete('/templates/:key', async (c) => {
  const p = await product(c);
  await deleteTemplate(c.env, p.id, c.req.param('key'));
  return c.json({ deleted: true });
});

/** Render without sending. Body: { locale?, variant?, data? } (data defaults to the template's sample_data). */
api.post('/templates/:key/preview', async (c) => {
  const p = await product(c);
  const t = await requireTemplate(c.env, p.id, c.req.param('key'));
  const b = await c.req.json().catch(() => ({}));
  const v = pickVariant(await listVariants(c.env, t.id), b.locale, b.variant, p.default_locale);
  if (!v) throw new HttpError(400, 'Template has no variants yet', 'template_empty');
  const data: Record<string, any> = { product: { name: p.name, domain: p.domain }, unsubscribe_url: '#unsubscribe', preferences_url: '#preferences', ...parseJson(t.sample_data, {}), ...(b.data || {}) };
  // {{ login_url }} renders with a fake signature: a preview never signs anyone in.
  const login = await loginRenderOptions(c.env, p, [v.subject, v.html, v.text], data.user?.id, 'fake');
  return c.json({ locale: v.locale, variant: v.variant, ...renderVariant(v, data, login) });
});

// ---------- Topics ----------

api.get('/topics', async (c) => {
  const p = await product(c);
  return c.json({ topics: (await listTopics(c.env, p.id)).map(({ key, name, description, default_subscribed }) => ({ key, name, description, default_subscribed: !!default_subscribed })) });
});

api.put('/topics/:key', async (c) => {
  const p = await product(c);
  return c.json(await upsertTopic(c.env, p.id, c.req.param('key'), await body(c)));
});

// ---------- Sequences ----------

api.get('/sequences', async (c) => {
  const p = await product(c);
  const rows = await listSequences(c.env, p.id);
  return c.json({
    sequences: rows.map((s) => ({ key: s.key, name: s.name, trigger_event: s.trigger_event, status: s.status, steps: s.step_count, active: s.active_count })),
  });
});

api.get('/sequences/:key', async (c) => {
  const p = await product(c);
  return c.json(await serializeSequence(c.env, await requireSequence(c.env, p.id, c.req.param('key'))));
});

/**
 * { name, trigger_event, exit_events?, status?, allow_reenroll?, steps: [{ id?, delay: "1d", template }] }
 * Pass existing step ids back to keep people's progress when you insert/reorder steps.
 */
api.put('/sequences/:key', async (c) => {
  const p = await product(c);
  return c.json(await upsertSequence(c.env, p, c.req.param('key'), await body(c)));
});

api.delete('/sequences/:key', async (c) => {
  const p = await product(c);
  await deleteSequence(c.env, p.id, c.req.param('key'));
  return c.json({ deleted: true });
});

// ---------- Messages ----------

api.get('/messages', async (c) => {
  const p = await product(c);
  const limit = Math.min(Number(c.req.query('limit')) || 50, 200);
  const to = c.req.query('to');
  const q = to
    ? c.env.DB.prepare('SELECT * FROM messages WHERE product_id = ? AND to_email = ? ORDER BY created_at DESC LIMIT ?').bind(p.id, to.toLowerCase(), limit)
    : c.env.DB.prepare('SELECT * FROM messages WHERE product_id = ? ORDER BY created_at DESC LIMIT ?').bind(p.id, limit);
  return c.json({ messages: (await q.all()).results });
});

api.get('/messages/:id', async (c) => {
  const p = await product(c);
  const m = await c.env.DB.prepare('SELECT * FROM messages WHERE product_id = ? AND id = ?').bind(p.id, c.req.param('id')).first();
  if (!m) throw new HttpError(404, 'Message not found', 'not_found');
  return c.json(m);
});

// ---------- This product's own settings (product key) ----------

api.get('/product', async (c) => {
  const p = await product(c);
  const secret = await loginSecretInfo(c.env, p.id);
  return c.json({
    product: p,
    login_links: { base_url: p.login_base_url, secret_set: secret.set, secret_created_at: secret.created_at },
    identities: (await listIdentities(c.env, p.id)).map((i) => ({ domain: i.domain, stream: i.stream, verified: !!i.verified })),
  });
});

/** Product keys may change: preferences_url, login_base_url, reply_to, from_name, default_locale. */
api.patch('/product', async (c) => {
  const p = await product(c);
  const b = await body(c);
  const allowed = { preferences_url: b.preferences_url, login_base_url: b.login_base_url, reply_to: b.reply_to, from_name: b.from_name, default_locale: b.default_locale };
  return c.json({ product: await updateProduct(c.env, p, allowed) });
});

/**
 * Create or rotate the secret that signs {{ login_url }} links. Returned once; store it in the app.
 * Rotating signs new emails with the new secret at once.
 */
api.post('/product/login-secret', async (c) => {
  const p = await product(c);
  return c.json(await rotateLoginSecret(c.env, p), 201);
});

// ---------- Admin: products, domains, keys, setup ----------

api.get('/products', async (c) => {
  requireAdmin(c);
  return c.json({ products: await listProducts(c.env) });
});

api.post('/products', async (c) => {
  requireAdmin(c);
  const p = await createProduct(c.env, await body(c));
  // Creates the SES identities and adds the DNS records to Cloudflare when the zone is there.
  const dns = await setUpDomain(c.env, p);
  const ids = await listIdentities(c.env, p.id);
  return c.json({ product: p, dns, identities: ids.map((i) => ({ ...i, dns_records: parseJson(i.dns_records, []) })) }, 201);
});

api.get('/products/:slug', async (c) => {
  requireAdmin(c);
  const p = await requireProduct(c.env, c.req.param('slug'));
  const ids = await listIdentities(c.env, p.id);
  return c.json({ product: p, identities: ids.map((i) => ({ ...i, dns_records: parseJson(i.dns_records, []) })) });
});

api.patch('/products/:slug', async (c) => {
  requireAdmin(c);
  const p = await requireProduct(c.env, c.req.param('slug'));
  return c.json({ product: await updateProduct(c.env, p, await body(c)) });
});

/** Create both SES identities (auth.<domain>, updates.<domain>) and return the DNS records. */
api.post('/products/:slug/domain/provision', async (c) => {
  requireAdmin(c);
  const p = await requireProduct(c.env, c.req.param('slug'));
  const ids = await provisionDomain(c.env, p);
  return c.json({ identities: ids.map((i) => ({ ...i, dns_records: parseJson(i.dns_records, []) })) });
});

/** Write the DNS records into Cloudflare (if the domain's zone is there). */
api.post('/products/:slug/domain/push-dns', async (c) => {
  requireAdmin(c);
  const p = await requireProduct(c.env, c.req.param('slug'));
  return c.json(await pushDnsToCloudflare(c.env, p));
});

api.post('/products/:slug/domain/refresh', async (c) => {
  requireAdmin(c);
  const p = await requireProduct(c.env, c.req.param('slug'));
  return c.json({ identities: await refreshDomainStatus(c.env, p) });
});

/** A one-time dashboard sign-in link (15 minutes) scoped to this product. */
api.post('/products/:slug/setup-link', async (c) => {
  requireAdmin(c);
  const p = await requireProduct(c.env, c.req.param('slug'));
  return c.json(await createSetupLink(c.env, p), 201);
});

api.post('/products/:slug/keys', async (c) => {
  requireAdmin(c);
  const p = await requireProduct(c.env, c.req.param('slug'));
  const b = await body(c);
  if (!b || typeof b !== 'object' || Array.isArray(b) || (b.name !== undefined && typeof b.name !== 'string')) {
    throw new HttpError(400, 'Provide a key name and optional scope.');
  }
  return c.json(await createApiKey(c.env, p.id, b.name?.trim() || 'API key', b.scope ?? 'test'), 201);
});

api.post('/setup', async (c) => {
  requireAdmin(c);
  return c.json({ steps: await setupAws(c.env) });
});

api.get('/status', async (c) => {
  requireAdmin(c);
  return c.json(await awsStatus(c.env));
});
