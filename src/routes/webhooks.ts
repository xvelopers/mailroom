import { Hono } from 'hono';
import type { Env } from '../env';
import { getProduct, getSetting, setSetting, webhookPath } from '../services/products';
import { setUnsubscribedAll } from '../services/contacts';
import { now, timingSafeEqual } from '../lib/util';

/**
 * SES → SNS → here. The path carries a secret derived from APP_SECRET, and we only accept
 * messages from the topic Setup created.
 */
export const webhooks = new Hono<{ Bindings: Env }>();

webhooks.post('/ses/:secret', async (c) => {
  const expected = (await webhookPath(c.env)).split('/').pop()!;
  if (!timingSafeEqual(c.req.param('secret'), expected)) return c.text('not found', 404);
  const msg = JSON.parse(await c.req.text());
  const topic = await getSetting(c.env, 'sns_topic_arn');
  if (topic && msg.TopicArn !== topic) return c.text('wrong topic', 403);

  if (msg.Type === 'SubscriptionConfirmation') {
    const url = new URL(msg.SubscribeURL);
    if (!/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname)) return c.text('bad subscribe url', 400);
    await fetch(url.toString());
    await setSetting(c.env, 'sns_confirmed_at', String(now()));
    return c.text('confirmed');
  }
  if (msg.Type !== 'Notification') return c.text('ignored');

  const ev = JSON.parse(msg.Message);
  await handleSesEvent(c.env, ev);
  return c.text('ok');
});

const STATUS: Record<string, string> = {
  Send: 'sent',
  Delivery: 'delivered',
  Bounce: 'bounced',
  Complaint: 'complained',
  Reject: 'failed',
  DeliveryDelay: 'delayed',
  'Rendering Failure': 'failed',
};
// Later events must not be overwritten by earlier ones arriving late.
const RANK: Record<string, number> = { queued: 0, sent: 1, delayed: 2, delivered: 3, failed: 4, bounced: 5, complained: 6 };

async function handleSesEvent(env: Env, ev: any) {
  const type: string = ev.eventType || ev.notificationType;
  const sesId: string | undefined = ev.mail?.messageId;
  const tags = ev.mail?.tags || {};
  const productSlug: string | undefined = tags.mr_product?.[0];
  const status = STATUS[type];
  if (sesId && status) {
    const m = await env.DB.prepare('SELECT id, status FROM messages WHERE ses_message_id = ?').bind(sesId).first<{ id: string; status: string }>();
    if (m && (RANK[status] ?? 0) >= (RANK[m.status] ?? 0)) {
      const detail =
        type === 'Bounce' ? `${ev.bounce?.bounceType}/${ev.bounce?.bounceSubType}: ${ev.bounce?.bouncedRecipients?.[0]?.diagnosticCode || ''}`.trim()
        : type === 'Complaint' ? `complaint: ${ev.complaint?.complaintFeedbackType || 'abuse'}`
        : type === 'DeliveryDelay' ? `delayed: ${ev.deliveryDelay?.delayType}`
        : type === 'Reject' ? `rejected: ${ev.reject?.reason}`
        : null;
      await env.DB.prepare('UPDATE messages SET status = ?, error = COALESCE(?, error), updated_at = ? WHERE id = ?').bind(status, detail, now(), m.id).run();
    }
  }

  if (type === 'Bounce' && ev.bounce?.bounceType === 'Permanent') {
    for (const r of ev.bounce.bouncedRecipients || []) {
      await env.DB.prepare("INSERT OR IGNORE INTO suppressions (product_id, email, reason, detail, created_at) VALUES ('*', ?, 'bounce', ?, ?)")
        .bind(String(r.emailAddress).toLowerCase(), r.diagnosticCode || null, now())
        .run();
    }
  }

  if (type === 'Complaint' && productSlug) {
    const product = await getProduct(env, productSlug);
    if (!product) return;
    for (const r of ev.complaint?.complainedRecipients || []) {
      const email = String(r.emailAddress).toLowerCase();
      await env.DB.prepare("INSERT OR IGNORE INTO suppressions (product_id, email, reason, created_at) VALUES (?, ?, 'complaint', ?)")
        .bind(product.id, email, now())
        .run();
      // A spam report = stop all updates from this product. Auth emails still go out.
      const contact = await env.DB.prepare('SELECT id FROM contacts WHERE product_id = ? AND email = ?').bind(product.id, email).first<string>('id');
      if (contact) await setUnsubscribedAll(env, contact, true);
    }
  }
}
