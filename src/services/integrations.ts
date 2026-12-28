import Stripe from 'stripe';
import type { Env, Product } from '../env';
import { hmac, HttpError, now, normalizeEmail } from '../lib/util';
import { features } from './delivery';
import { trackEvent } from './sequences';

export type AudienceConnection = { url: string; token: string };
type Integration = { url?: string; secret?: string; stripe?: string; audience?: AudienceConnection };
/** Operators explicitly pin destinations and signing secrets in a Worker secret.
 * Dashboard input, API keys and incoming events can never change a fetch destination.
 */
export function integration(env: Env, productId: string): Integration {
  try {
    const value = JSON.parse(env.MAILROOM_INTEGRATIONS || '{}')[productId];
    if (!value || typeof value !== 'object') return {};
    const config: Integration = {};
    if (typeof value.stripe === 'string' && value.stripe.startsWith('whsec_')) config.stripe = value.stripe;
    if (
      typeof value.url === 'string' &&
      URL.canParse(value.url) &&
      typeof value.secret === 'string' &&
      value.secret.length >= 32
    ) {
      const url = new URL(value.url);
      if (url.protocol === 'https:' && !url.username && !url.password) {
        config.url = url.href;
        config.secret = value.secret;
      }
    }
    const app = value.audience;
    if (typeof app?.url === 'string' && URL.canParse(app.url) &&
        typeof app.token === 'string' && /^[!-~]{32,512}$/.test(app.token)) {
      const url = new URL(app.url);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
        config.audience = { url: url.href, token: app.token };
      }
    }
    return config;
  } catch {
    return {};
  }
}

export async function processWebhooks(env: Env) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM widget_limits WHERE expires<?').bind(t),
    env.DB.prepare('DELETE FROM signups WHERE expires<?').bind(t),
    env.DB.prepare('DELETE FROM campaign_hooks WHERE due_at IS NULL AND created_at<?').bind(t - 30 * 86400000),
    env.DB.prepare('DELETE FROM outbound_hooks WHERE due_at IS NULL AND created_at<?').bind(t - 30 * 86400000),
  ]);
  if (!env.MAILROOM_INTEGRATIONS) return;
  const { results } = await env.DB.prepare(
    `SELECT h.id,h.product_id,h.message_id,h.status,h.created_at,h.attempts,h.due_at,NULL AS counts
      FROM outbound_hooks h JOIN project_features f ON h.product_id=f.product_id
      WHERE f.webhook=1 AND due_at<=? AND attempts<6
     UNION ALL SELECT h.id,h.product_id,h.campaign_id,h.status,h.created_at,h.attempts,h.due_at,h.counts
      FROM campaign_hooks h JOIN project_features f ON h.product_id=f.product_id
      WHERE f.webhook=1 AND due_at<=? AND attempts<6 ORDER BY due_at LIMIT 12`,
  )
    .bind(t, t)
    .all<{
      counts: string | null;
      id: string;
      product_id: string;
      message_id: string;
      created_at: number;
      status: string;
      attempts: number;
    }>();
  for (const row of results) {
    const table = row.counts === null ? 'outbound_hooks' : 'campaign_hooks';
    const { url, secret } = integration(env, row.product_id);
    if (!url || !secret) {
      // Temporarily missing configuration must not block other projects in the queue.
      await env.DB.prepare(`UPDATE ${table} SET due_at=?,result='Configuration missing' WHERE id=? AND due_at<=?`)
        .bind(t + 300000, row.id, t)
        .run();
      continue;
    }
    const lease = await env.DB.prepare(
      `UPDATE ${table} SET attempts=attempts+1,due_at=? WHERE id=? AND attempts=? AND due_at<=?`,
    )
      .bind(t + 300000, row.id, row.attempts, t)
      .run();
    if (!lease.meta.changes) continue;
    const body = JSON.stringify({
      id: row.id,
      ...(row.counts === null ? { type: 'message.' + row.status, message_id: row.message_id }
        : { type: 'campaign.' + row.status, campaign_id: row.message_id, counts: JSON.parse(row.counts) }),
      created_at: row.created_at,
    });
    const timestamp = String(Math.floor(now() / 1000));
    let code = 0;
    try {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: {
          'Content-Type': 'application/json',
          'Mailroom-Timestamp': timestamp,
          'Mailroom-Signature': await hmac(secret, timestamp + '.' + body),
        },
        body,
      });
      code = response.status;
      await response.body?.cancel();
    } catch {
      /* No response. Retry with the same event id. */
    }
    const delivered = code >= 200 && code < 300;
    const next = delivered || row.attempts >= 5 ? null : now() + 60000 * 3 ** row.attempts;
    await env.DB.prepare(`UPDATE ${table} SET result=?,due_at=? WHERE id=? AND attempts=?`)
      .bind(delivered ? 'delivered' : code ? 'HTTP ' + code : 'network failure', next, row.id, row.attempts + 1)
      .run();
  }
}

export const billingEvents = [
  'checkout.session.completed',
  'invoice.paid',
  'invoice.payment_failed',
  'customer.subscription.updated',
  'customer.subscription.deleted',
];

export async function stripeEvent(env: Env, product: Product, raw: string, header: string) {
  const secret = integration(env, product.id).stripe;
  if (!secret || !(await features(env, product.id))?.stripe) throw new HttpError(404, 'Integration disabled');
  const event = await Stripe.webhooks
    .constructEventAsync(raw, header, secret, 300, Stripe.createSubtleCryptoProvider())
    .catch(() => {
      throw new HttpError(400, 'Invalid Stripe signature');
    });
  if (!billingEvents.includes(event.type)) return { ignored: true };
  const payload = event.data.object as unknown as {
    client_reference_id?: string;
    metadata?: Record<string, string>;
    customer_email?: string;
    customer_details?: { email?: string };
    customer?: string;
    status?: string;
    currency?: string;
    amount_total?: number;
    amount_paid?: number;
  };
  const name = 'stripe.' + event.type;
  // Match existing customers only. Never let a checkout email replace an app identity.
  const ref = payload.metadata?.mailroom_user_id || payload.client_reference_id;
  const contact =
    ref &&
    (await env.DB.prepare('SELECT external_id,email FROM contacts WHERE product_id=? AND external_id=?')
      .bind(product.id, ref)
      .first<{ external_id: string; email: string }>());
  const email = payload.customer_email || payload.customer_details?.email;
  if (!contact || (email && normalizeEmail(email) !== contact.email)) throw new HttpError(422, 'Unknown customer');
  const declared = await env.DB.prepare('SELECT 1 FROM event_types WHERE product_id=? AND name=?')
    .bind(product.id, name)
    .first();
  if (!declared) throw new HttpError(422, 'Declare ' + name + ' first');
  const claim = await env.DB.prepare("INSERT OR IGNORE INTO stripe_events VALUES(?,?,?,?,'processing')")
    .bind(product.id, event.id, name, now())
    .run();
  if (!claim.meta.changes) return { duplicate: true };
  try {
    await trackEvent(env, product, {
      event: name,
      user: { id: contact.external_id },
      properties: {
        stripe_event_id: event.id,
        amount_minor: payload.amount_total ?? payload.amount_paid,
        currency: payload.currency,
        status: payload.status,
      },
    });
    await env.DB.prepare("UPDATE stripe_events SET status='processed' WHERE product_id=? AND event_id=?")
      .bind(product.id, event.id)
      .run();
    return { processed: true };
  } catch {
    await env.DB.prepare("UPDATE stripe_events SET status='review' WHERE product_id=? AND event_id=?")
      .bind(product.id, event.id)
      .run();
    throw new HttpError(500, 'Could not confirm processing. Review the event before replaying.');
  }
}
