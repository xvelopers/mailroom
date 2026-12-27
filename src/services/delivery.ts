import type { Env, Product } from '../env';
import { type SendArgs, sesSend } from '../lib/aws';
import { decrypt, encrypt, HttpError, now, newId, isEmail, normalizeEmail } from '../lib/util';

export type ProjectFeatures = {
  tracking: number;
  delivery: 'ses' | 'resend';
  webhook: number;
  stripe: number;
  signup_topic: string | null;
  widget_origin: string | null;
  chat: number;
};

export const features = (env: Env, productId: string) =>
  env.DB.prepare('SELECT * FROM project_features WHERE product_id=?').bind(productId).first<ProjectFeatures>();

// Provider selection applies to outgoing product mail. Inbound replies and dashboard sign-in
// retain their existing SES configuration and threading guarantees.
export async function deliver(env: Env, product: Product, mail: SendArgs) {
  if ((await features(env, product.id))?.delivery !== 'resend') {
    return sesSend(env, mail);
  }
  if (!env.RESEND_API_KEY) throw new HttpError(503, 'Resend API key is missing');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: mail.from,
      to: [mail.to],
      subject: mail.subject,
      html: mail.html || undefined,
      text: mail.text || undefined,
      reply_to: mail.replyTo || undefined,
      headers: mail.headers,
      attachments: mail.attachments?.map((a) => ({
        filename: a.FileName,
        content: a.RawContent,
        content_type: a.ContentType,
      })),
    }),
  });
  if (!response.ok) throw new HttpError(502, 'Resend rejected delivery (' + response.status + ')');
  const data = (await response.json()) as { id?: string };
  if (!data.id) throw new Error('No message ID returned');
  return data.id;
}

export async function prepareEngagement(
  env: Env,
  product: Product,
  id: string,
  html: string,
  track: boolean | undefined,
  excluded: (string | null)[],
) {
  if (!(track ?? (await features(env, product.id))?.tracking)) return html;
  const root = env.APP_URL.replace(/\/$/, '') + '/engage/';
  const token = (href?: string) =>
    encrypt(
      env.APP_SECRET,
      JSON.stringify({
        purpose: 'engagement',
        id,
        productId: product.id,
        href,
        expires: now() + 90 * 86400000,
      }),
    );
  // Keep sign-in, unsubscribe, cross-domain and token-bearing links direct.
  const links = Array.from(html.matchAll(/<a\b[^>]*?\shref\s*=\s*(["'])(https:\/\/[^"'<>\s]+)\1/gi)).slice(0, 100);
  const tokens = new Map<string, string>();
  let result = '',
    offset = 0;
  for (const match of links) {
    const href = match[2].replace(/&amp;/gi, '&');
    if (!URL.canParse(href) || excluded.includes(href) || href.length > 1500) continue;
    const url = new URL(href);
    if (
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      (url.hostname !== product.domain && !url.hostname.endsWith('.' + product.domain)) ||
      /login|reset|confirm|auth|verify|unsubscribe|preference|token|password/i.test(url.pathname)
    )
      continue;
    const start = match.index! + match[0].lastIndexOf(match[2]);
    if (!tokens.has(href)) tokens.set(href, await token(href));
    result += html.slice(offset, start) + root + tokens.get(href);
    offset = start + match[2].length;
  }
  result += html.slice(offset);
  const pixel = '<img src="' + root + (await token()) + '" alt="" width="1" height="1" style="border:0" />';
  return /<\/body>/i.test(result) ? result.replace(/<\/body>/i, pixel + '</body>') : result + pixel;
}

export async function engage(env: Env, token: string) {
  const item = await decrypt(env.APP_SECRET, token)
    .then((s) => JSON.parse(s))
    .catch(() => null);
  if (item?.purpose !== 'engagement' || (item.href && !item.href.startsWith('https://')))
    throw new HttpError(404, 'Unknown link');
  if (item.expires > now()) {
    const column = item.href ? 'clicked_at' : 'opened_at';
    await env.DB.prepare(
      `INSERT INTO message_engagement(message_id,product_id,${column})
      SELECT id,product_id,? FROM messages WHERE id=? AND product_id=? AND stream='updates'
      ON CONFLICT(message_id) DO UPDATE SET ${column}=coalesce(${column},excluded.${column})`,
    )
      .bind(now(), item.id, item.productId)
      .run()
      .catch(() => {
        console.warn('Engagement recording unavailable');
      });
  }
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
  if (item.href) return new Response(null, { status: 302, headers: { ...headers, Location: item.href } });
  const image = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (ch) =>
    ch.charCodeAt(0),
  );
  return new Response(image, { headers: { ...headers, 'Content-Type': 'image/gif' } });
}

// Resend send-email wire format. A single recipient and the project's auth identity
// keep bulk marketing on the consent-checked campaign path.
export async function directEmail(env: Env, product: Product, input: Record<string, unknown>, test: boolean) {
  const recipient = Array.isArray(input.to) && input.to.length === 1 ? input.to[0] : input.to;
  const from = typeof input.from === 'string' ? input.from.trim() : '';
  const address = from.includes('<') ? from.match(/^[^<>@,\r\n]*<([^<>\s]+)>$/)?.[1] : from;
  if (
    !address ||
    !isEmail(address) ||
    !address.toLowerCase().endsWith('@auth.' + product.domain) ||
    typeof recipient !== 'string' ||
    !isEmail(recipient) ||
    /[<>,;\r\n]/.test(address + recipient)
  ) {
    throw new HttpError(422, 'Use one recipient and a verified auth.' + product.domain + ' sender.');
  }
  const allowed = ['to', 'from', 'subject', 'text', 'html', 'reply_to'];
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) throw new HttpError(422, 'Unsupported field: ' + key);
  const { subject, html, text, reply_to: replyTo } = input;
  if (
    typeof subject !== 'string' ||
    !subject.trim() ||
    subject.length > 998 ||
    /[\r\n]/.test(subject) ||
    (!html && !text) ||
    (html != null && typeof html !== 'string') ||
    (text != null && typeof text !== 'string') ||
    (replyTo != null && (typeof replyTo !== 'string' || /[<>,;\r\n]/.test(replyTo) || !isEmail(replyTo)))
  ) {
    throw new HttpError(422, 'Provide a subject, valid reply address and HTML or text.');
  }
  const id = newId('msg'),
    to = normalizeEmail(recipient);
  if (
    !test &&
    (await env.DB.prepare("SELECT 1 FROM suppressions WHERE email=? AND product_id IN ('*',?) AND reason='bounce'")
      .bind(to, product.id)
      .first())
  )
    throw new HttpError(422, 'Recipient is suppressed');
  await env.DB.prepare(
    `INSERT INTO messages(id,product_id,stream,template_key,to_email,from_email,status,created_at,updated_at)
    VALUES(?,?,'auth','direct',?,?,?,?,?)`,
  )
    .bind(id, product.id, to, from, test ? 'simulated' : 'queued', now(), now())
    .run();
  if (!test) {
    let providerId: string;
    try {
      providerId = await deliver(env, product, {
        to,
        from,
        html,
        text,
        subject,
        replyTo,
        retries: 0,
        tags: { mr_product: product.slug, mr_stream: 'auth', mr_message: id },
      });
    } catch {
      await env.DB.prepare(
        "UPDATE messages SET status='failed',error='Check provider before retrying',updated_at=? WHERE id=?",
      )
        .bind(now(), id)
        .run();
      throw new HttpError(502, 'Could not confirm delivery. Check provider before retrying.');
    }
    await env.DB.prepare("UPDATE messages SET status='sent',ses_message_id=?,updated_at=? WHERE id=?")
      .bind(providerId, now(), id)
      .run();
  }
  return { id, ...(test ? { test: true } : {}) };
}
