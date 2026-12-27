import type { Email } from 'postal-mime';
import type { Env, InboundMessage, Product } from '../env';
import { AwsError, sesSend } from '../lib/aws';
import { HttpError, hmac, newId, normalizeEmail, now, timingSafeEqual } from '../lib/util';
import { parseStored } from './inbox';

export const MAX_REPLY_LENGTH = 20_000;

export interface InboxReply {
  id: string;
  inbound_id: string;
  from_email: string;
  to_email: string;
  body: string;
  status: string;
  error: string | null;
  created_at: number;
}

export async function threadReplies(env: Env, message: InboundMessage) {
  return (await env.DB.prepare(
    `SELECT m.id, r.inbound_id, m.from_email, m.to_email, r.body, m.status, m.error, m.created_at
     FROM inbound_messages i JOIN inbox_replies r ON r.inbound_id = i.id
     JOIN messages m ON m.id = r.message_id AND m.product_id = i.product_id
     WHERE i.product_id = ? AND i.thread_id = ? ORDER BY m.created_at`,
  ).bind(message.product_id, message.thread_id).all<InboxReply>()).results;
}

// Only send to one unambiguous ASCII mailbox. Never pass a display name or an
// address list from an incoming header to SES.
function validAddress(address: string) {
  const [local, domain, ...extra] = address.split('@');
  return address.length <= 254 && !extra.length && !!domain && local.length <= 64
    && /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) && !/^\.|\.\.|\.$/.test(local)
    && domain.includes('.') && domain.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

function envelope(product: Product, message: InboundMessage, email: Email) {
  if (message.status === 'spam') throw new HttpError(409, 'Move this message out of spam before replying.');
  const from = `${message.mailbox}@${product.domain}`;
  const [mailbox, domain] = message.to_address.split('@');
  if (message.product_id !== product.id || domain !== product.domain || mailbox.split('+')[0] !== message.mailbox
    || !validAddress(from) || !validAddress(message.to_address)) {
    throw new HttpError(409, 'The receiving address no longer belongs to this project.');
  }
  const replyHeaders = email.headers.filter((h) => h.key === 'reply-to');
  let to = message.from_email;
  if (replyHeaders.length) {
    const target = email.replyTo?.[0];
    if (replyHeaders.length !== 1 || email.replyTo?.length !== 1 || !target || !('address' in target) || !target.address) {
      throw new HttpError(400, 'This message has no single valid Reply-To address.');
    }
    to = normalizeEmail(target.address);
  }
  if (!validAddress(to) || to === from || to === message.to_address) {
    throw new HttpError(400, 'This message has no valid external reply address.');
  }
  const original = message.subject || '(no subject)';
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(original)) throw new HttpError(400, 'The original subject contains invalid characters.');
  const subject = Array.from(/^re:/i.test(original) ? original : `Re: ${original}`).slice(0, 200).join('');
  return { from, to, subject };
}

function replyHeaders(email: Email) {
  const valid = (id: string) => id.length < 500 && /^<[a-z0-9._%+!#$&'*^~=-]+@[a-z0-9.-]+>$/i.test(id);
  const parent = email.messageId?.trim();
  if (!parent || !valid(parent)) return undefined;
  // Keep the immediate parent when trimming a long chain for the SES header limit.
  const ids = [...new Set((email.references?.match(/<[^<>\s]+>/g) ?? []).slice(-20).filter(valid))].filter((id) => id !== parent);
  ids.push(parent);
  while (ids.join(' ').length > 980) ids.shift();
  return { 'In-Reply-To': parent, References: ids.join(' ') };
}

// Tie each form to the session, source message and exact addresses the user saw.
function signature(env: Env, session: string, message: InboundMessage, target: ReturnType<typeof envelope>, id: string) {
  return hmac(env.APP_SECRET, JSON.stringify(['inbox-reply', session, message.product_id, message.id, target.from, target.to, target.subject, id]));
}

export async function prepareReply(env: Env, product: Product, message: InboundMessage, email: Email, session: string) {
  try {
    const target = envelope(product, message, email);
    const active = await env.DB.prepare('SELECT 1 FROM mailboxes WHERE product_id = ? AND local_part = ?')
      .bind(product.id, message.mailbox).first();
    if (!active) return { error: 'The receiving mailbox has been removed. Restore the address to reply.' };
    if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return { ...target, token: null };
    const id = newId('reply');
    return { ...target, token: id + '.' + await signature(env, session, message, target, id) };
  } catch (e) {
    if (e instanceof HttpError) return { error: e.message };
    throw e;
  }
}

export async function sendInboxReply(env: Env, product: Product, message: InboundMessage, session: string, token: string, text: string) {
  const body = text.trim();
  if (!body || text.length > MAX_REPLY_LENGTH || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
    throw new HttpError(400, 'Enter a plain-text reply of up to 20,000 characters.');
  }
  const match = /^(reply_[a-z0-9]{20})\.([\w-]{43})$/.exec(token);
  if (!match) throw new HttpError(400, 'Reload this message before replying.');
  const [, id, mac] = match;
  const email = await parseStored(env, message);
  const target = envelope(product, message, email);
  if (!timingSafeEqual(mac, await signature(env, session, message, target, id))) {
    throw new HttpError(409, 'The message or sign-in has changed. Reload before replying.');
  }
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new HttpError(503, 'Configure Amazon SES to send replies.');

  // Atomically reserve a single delivery attempt and save the private body.
  // A double-click or replay must never start another send, even after a timeout.
  const { from, to, subject } = target;
  const time = now();
  const [claim] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO messages (id, product_id, contact_id, stream, template_key, from_email, to_email, subject, status, created_at, updated_at)
       SELECT ?, p.id, (SELECT id FROM contacts WHERE product_id = p.id AND email = ? LIMIT 1), 'reply', 'inbox-reply', ?, ?, ?,
              CASE WHEN EXISTS (SELECT 1 FROM suppressions WHERE product_id IN ('*', p.id) AND email = ?)
                   THEN 'suppressed' ELSE 'queued' END, ?, ?
       FROM products p JOIN inbound_messages i ON i.product_id = p.id
       JOIN mailboxes b ON b.product_id = p.id AND b.local_part = i.mailbox
       WHERE p.id = ? AND p.domain = ? AND i.id = ? AND i.status != 'spam'
       ON CONFLICT(id) DO NOTHING`,
    ).bind(id, to, from, to, subject, to, time, time, product.id, product.domain, message.id),
    env.DB.prepare(
      `INSERT INTO inbox_replies (message_id, inbound_id, body)
       SELECT id, ?, ? FROM messages WHERE id = ? AND product_id = ?
       ON CONFLICT(message_id) DO NOTHING`,
    ).bind(message.id, body, id, product.id),
  ]);
  if (!claim.meta.changes) {
    throw new HttpError(409, 'This form was already submitted or the mailbox changed. Check the conversation before sending again.');
  }
  const status = await env.DB.prepare('SELECT status FROM messages WHERE id = ? AND product_id = ?').bind(id, product.id).first<string>('status');
  if (status === 'suppressed') throw new HttpError(409, 'Reply blocked. This address is on the suppression list.');
  if (status !== 'queued') throw new HttpError(409, 'Reply was not sent. Check the conversation before sending again.');

  let sesId: string;
  try {
    sesId = await sesSend(env, {
      from, to, replyTo: from, subject, text: body, headers: replyHeaders(email), retries: 0,
      tags: { mr_product: product.slug, mr_stream: 'reply', mr_message: id },
    });
    if (!sesId) throw new Error('Missing SES message ID');
  } catch (e) {
    const rejected = e instanceof AwsError && e.status >= 400 && e.status < 500;
    const error = rejected
      ? 'Amazon SES rejected the reply. Check the mailbox identity, region and sending permissions.'
      : 'Amazon SES did not confirm the send. Check delivery before retrying to avoid duplicate replies.';
    await env.DB.prepare('UPDATE messages SET status = ?, error = ?, updated_at = ? WHERE id = ? AND product_id = ?')
      .bind(rejected ? 'failed' : 'queued', error, now(), id, product.id).run();
    throw new HttpError(502, error);
  }
  await env.DB.prepare("UPDATE messages SET status = 'sent', ses_message_id = ?, updated_at = ? WHERE id = ? AND product_id = ?")
    .bind(sesId, now(), id, product.id).run();
}
