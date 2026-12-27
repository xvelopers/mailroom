import { buildPushPayload, type PushSubscription } from '@block65/webcrypto-web-push';
import type { Env } from '../env';
import { decrypt, encrypt, HttpError, now, sha256 } from '../lib/util';
import { isAllowedEmail } from './dashboardAuth';

export type PushSession = { authId: string | null; legacyId: string | null; expiresAt: number };

function vapid(env: Env) {
  const keys = env.INBOX_PUSH_KEYS?.trim().match(/^(B[A-Za-z0-9_-]{86})\.([A-Za-z0-9_-]{43})$/);
  if (!keys) return null;
  const origin = new URL(env.APP_URL);
  const subject = origin.protocol === 'https:' ? origin.origin : 'mailto:admin@example.test';
  return { publicKey: keys[1], privateKey: keys[2], subject };
}

export const pushPublicKey = (env: Env) => vapid(env)?.publicKey;

// A subscription is untrusted input. Never turn its endpoint into a general HTTP relay.
function endpoint(value: unknown): string {
  const url = typeof value === 'string' && value.length <= 2048 && URL.parse(value);
  if (url && url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
    url.pathname.length > 1 && (
      url.hostname === 'fcm.googleapis.com' ||
      url.hostname === 'updates.push.services.mozilla.com' ||
      url.hostname === 'web.push.apple.com' ||
      /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname)
    )) return url.href;
  throw new HttpError(400, 'This push service is not supported.');
}

function subscription(value: unknown): PushSubscription {
  const sub = value as Partial<PushSubscription> | null;
  const keys = sub?.keys;
  if (typeof keys?.auth !== 'string' || !/^[\w-]{22}$/.test(keys.auth) ||
      typeof keys.p256dh !== 'string' || !/^B[\w-]{86}$/.test(keys.p256dh)) {
    throw new HttpError(400, 'Invalid browser subscription.');
  }
  return { endpoint: endpoint(sub?.endpoint), keys: { auth: keys.auth, p256dh: keys.p256dh }, expirationTime: null };
}

export async function changePush(env: Env, productId: string, session: PushSession, body: unknown) {
  const input = body as { action?: unknown; endpoint?: unknown; subscription?: unknown } | null;
  const action = input?.action;
  if (action !== 'status' && action !== 'disable' && action !== 'enable') throw new HttpError(400, 'Invalid push action.');
  const sub = action === 'enable' ? subscription(input?.subscription) : null;
  const hash = await sha256(sub?.endpoint ?? endpoint(input?.endpoint));
  const match = 'product_id = ? AND endpoint_hash = ? AND auth_id IS ? AND legacy_id IS ?';
  const args = [productId, hash, session.authId, session.legacyId];
  if (action === 'disable') {
    await env.DB.prepare('DELETE FROM inbox_push WHERE ' + match).bind(...args).run();
    return false;
  }
  if (action === 'status') {
    return !!(await env.DB.prepare('SELECT 1 FROM inbox_push WHERE ' + match + ' AND expires_at > ?')
      .bind(...args, now()).first());
  }
  const keys = vapid(env);
  if (!keys || !sub) throw new HttpError(503, 'Configure Web Push first.');
  if (!await env.DB.prepare('SELECT 1 FROM inbox_domains WHERE product_id = ?').bind(productId).first()) {
    throw new HttpError(409, 'Set up the inbox first.');
  }
  // Verify a real P-256 subscription before saving it, without contacting the provider.
  try {
    await buildPushPayload({ data: {} }, sub, keys);
  } catch {
    throw new HttpError(400, 'Could not verify notification keys.');
  }
  const encrypted = await encrypt(env.APP_SECRET, JSON.stringify(sub));
  const [, saved] = await env.DB.batch([
    env.DB.prepare('DELETE FROM inbox_push WHERE expires_at <= ?').bind(now()),
    env.DB.prepare(
      `INSERT INTO inbox_push(product_id,endpoint_hash,auth_id,legacy_id,subscription_enc,expires_at)
       SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM inbox_push WHERE product_id = ? AND endpoint_hash <> ?) < 25
       ON CONFLICT(product_id,endpoint_hash) DO UPDATE SET auth_id=excluded.auth_id, legacy_id=excluded.legacy_id,
         subscription_enc=excluded.subscription_enc, expires_at=excluded.expires_at`
    ).bind(...args, encrypted, session.expiresAt, productId, hash),
  ]);
  if (!saved.meta.changes) throw new HttpError(409, 'This inbox has reached the 25-device limit.');
  return true;
}

type Device = { endpoint_hash: string; subscription_enc: string; email: string; scope: string | null; slug: string };

// Run in waitUntil after storage. Provider failures must never cause SMTP redelivery.
export async function notifyInbox(env: Env, receipt: { productId: string; id: string }) {
  const keys = vapid(env);
  if (!keys) return;
  try {
    const { results } = await env.DB.prepare(
      `SELECT s.endpoint_hash, s.subscription_enc, p.slug, COALESCE(u.email,l.email) AS email, l.product_id AS scope
       FROM inbox_push s JOIN products p ON p.id=s.product_id
       LEFT JOIN auth_session a ON a.id=s.auth_id
       LEFT JOIN auth_user u ON u.id=a.userId AND u.emailVerified=1
       LEFT JOIN sessions l ON l.id_hash=s.legacy_id
       WHERE s.product_id=? AND s.expires_at>? AND (u.id IS NOT NULL OR l.expires_at>?) LIMIT 25`
    ).bind(receipt.productId, now(), now()).all<Device>();
    await Promise.all(results.map(async (device) => {
      try {
        if (device.scope ? device.scope !== receipt.productId : !isAllowedEmail(env, device.email)) return;
        const sub = subscription(JSON.parse(await decrypt(env.APP_SECRET, device.subscription_enc)));
        const payload = await buildPushPayload({
          data: { path: '/p/' + encodeURIComponent(device.slug) + '/inbox/' + encodeURIComponent(receipt.id) },
          options: { ttl: 300 },
        }, sub, keys);
        const res = await fetch(sub.endpoint, { ...payload, redirect: 'error', signal: AbortSignal.timeout(8000) });
        await res.body?.cancel();
        if (res.status === 404 || res.status === 410) {
          await env.DB.prepare('DELETE FROM inbox_push WHERE product_id=? AND endpoint_hash=? AND subscription_enc=?')
            .bind(receipt.productId, device.endpoint_hash, device.subscription_enc).run();
        } else if (!res.ok) {
          console.warn('Push provider declined an inbox notification', res.status);
        }
      } catch {
        console.warn('Could not deliver an inbox notification');
      }
    }));
  } catch {
    console.warn('Could not load inbox notification subscriptions');
  }
}
