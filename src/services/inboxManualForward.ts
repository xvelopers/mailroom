import type { Email } from 'postal-mime';
import type { Env, InboundMessage, Product } from '../env';
import { AwsError, sesSend } from '../lib/aws';
import { htmlToText } from '../lib/render';
import { HttpError, hmac, newId, normalizeEmail, now, timingSafeEqual } from '../lib/util';
import { parseStored } from './inbox';

export const FORWARD_NOTE_LIMIT = 4_000;

/** A single ASCII mailbox. Disallow display names, quoted strings, address lists and control characters. */
function mailbox(address: string) {
  const [local, domain, ...extra] = address.split('@');
  return address.length <= 254 && !extra.length && !!domain && local.length <= 64
    && /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) && !/^\.|\.\.|\.$/.test(local)
    && domain.includes('.') && domain.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

// Only the previewed text goes out. Never attach the raw .eml, reuse its
// headers, include tracking pixels or extract private URLs from HTML attributes.
function preview(product: Product, message: InboundMessage, email: Email) {
  if (message.status === 'spam' || message.product_id !== product.id) {
    throw new HttpError(403, 'This message cannot be forwarded.');
  }
  const from = `${message.mailbox}@${product.domain}`;
  const [local, domain] = message.to_address.split('@');
  if (domain !== product.domain || local.split('+')[0] !== message.mailbox || !mailbox(from) || !mailbox(message.to_address)) {
    throw new HttpError(409, 'The receiving address no longer belongs to this project.');
  }
  const subject = message.subject?.trim() || '(no subject)';
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(subject)) throw new HttpError(400, 'The original subject contains invalid characters.');
  let text = email.text?.trim();
  if (!text && email.html) {
    if (email.html.length > 256_000) throw new HttpError(400, 'This message is too large to forward.');
    text = htmlToText(email.html.replace(/<a\b[^<>]*>/gi, ''));
  }
  text = text?.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '').trim();
  if (!text) throw new HttpError(400, 'There is no message text to forward.');
  if (text.length > 64_000) throw new HttpError(400, 'This message is too large to forward.');
  const quote = [
    '---------- Forwarded message ----------',
    ...(mailbox(message.from_email) ? ['From: ' + message.from_email] : []),
    'Received: ' + new Date(message.received_at).toUTCString(),
    '',
    text.replace(/^/gm, '> '),
  ].join('\n');
  return { from, subject: 'Fwd: ' + Array.from(subject).slice(0, 195).join(''), quote };
}

function sign(env: Env, session: string, message: InboundMessage, content: ReturnType<typeof preview>, id: string) {
  return hmac(env.APP_SECRET, JSON.stringify(['manual-forward', session, message.product_id, message.id, content, id]));
}

export async function prepareForward(env: Env, product: Product, message: InboundMessage, email: Email, session: string) {
  if (message.status === 'spam' || message.product_id !== product.id) return null;
  try {
    const content = preview(product, message, email);
    const active = await env.DB.prepare('SELECT 1 FROM mailboxes WHERE product_id = ? AND local_part = ?')
      .bind(product.id, message.mailbox).first();
    if (!active) return { error: 'Restore the receiving mailbox to forward this message.' };
    if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return { error: 'Configure Amazon SES credentials to forward mail.' };
    const id = newId('fwd');
    return { ...content, token: id + '.' + await sign(env, session, message, content, id) };
  } catch (error) {
    if (error instanceof HttpError) return { error: error.message };
    throw error;
  }
}

export async function sendInboxForward(
  env: Env, product: Product, message: InboundMessage, session: string, fields: Record<string, string | string[]>,
) {
  if (fields.confirm_forward !== '1') throw new HttpError(400, 'Review the message and confirm before forwarding.');
  const recipient = fields.forward_to;
  if (typeof recipient !== 'string' || /[\r\n]/.test(recipient) || !mailbox(recipient.trim())) {
    throw new HttpError(400, 'Enter one valid recipient email address.');
  }
  const to = normalizeEmail(recipient);
  const note = fields.forward_note ?? '';
  if (typeof note !== 'string' || note.length > FORWARD_NOTE_LIMIT || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(note)) {
    throw new HttpError(400, 'Use a plain-text note of up to 4,000 characters.');
  }
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new HttpError(503, 'Configure Amazon SES to forward mail.');
  const token = typeof fields.forward_token === 'string' && /^(fwd_[a-z0-9]{20})\.([\w-]{43})$/.exec(fields.forward_token);
  if (!token || message.product_id !== product.id || message.status === 'spam') throw new HttpError(403, 'This message cannot be forwarded.');
  const [, id, mac] = token;
  const content = preview(product, message, await parseStored(env, message));
  if (!timingSafeEqual(mac, await sign(env, session, message, content, id))) {
    throw new HttpError(409, 'The message or sign-in has changed. Review the message again.');
  }
  if (to.replace(/\+[^@]*@/, '@') === content.from) throw new HttpError(400, 'Choose a different destination mailbox.');

  // Use one delivery-log row as the form reservation. The subject, note and
  // forwarded text stay out of both the log and the original conversation.
  const time = now();
  const status = await env.DB.prepare(
    `INSERT INTO messages (id, product_id, stream, template_key, from_email, to_email, status, created_at, updated_at)
     SELECT ?, p.id, 'reply', 'inbox-forward', ?, ?,
            CASE WHEN EXISTS (SELECT 1 FROM suppressions WHERE product_id IN ('*', p.id) AND email = ?)
                 THEN 'suppressed' ELSE 'queued' END, ?, ?
     FROM products p JOIN inbound_messages i ON i.product_id = p.id
     JOIN mailboxes b ON b.product_id = p.id AND b.local_part = i.mailbox
      WHERE p.id = ? AND p.domain = ? AND i.id = ? AND i.mailbox = ? AND i.status != 'spam' AND i.trashed_at IS NULL
     ON CONFLICT(id) DO NOTHING RETURNING status`,
  ).bind(id, content.from, to, to, time, time, product.id, product.domain, message.id, message.mailbox).first<string>('status');
  if (status === 'suppressed') throw new HttpError(409, 'Forward blocked. The recipient is on the suppression list.');
  if (status !== 'queued') throw new HttpError(409, 'This form was already submitted or the mailbox changed. Check the delivery log.');

  let sesId: string;
  try {
    sesId = await sesSend(env, {
      from: content.from, to, replyTo: content.from, subject: content.subject,
      text: [note.trim(), content.quote].filter(Boolean).join('\n\n'), retries: 0,
      tags: { mr_product: product.slug, mr_stream: 'reply', mr_template: 'inbox-forward', mr_message: id },
    });
    if (!sesId) throw new Error('Missing SES message ID');
  } catch (error) {
    const rejected = error instanceof AwsError && error.status >= 400 && error.status < 500;
    const detail = rejected
      ? 'Amazon SES rejected the forward. Check the mailbox identity and sending permissions.'
      : 'Amazon SES did not confirm the forward. Check delivery before retrying.';
    await env.DB.prepare('UPDATE messages SET status = ?, error = ?, updated_at = ? WHERE id = ? AND product_id = ?')
      .bind(rejected ? 'failed' : 'queued', detail, now(), id, product.id).run();
    throw new HttpError(502, detail);
  }
  await env.DB.prepare("UPDATE messages SET status = 'sent', ses_message_id = ?, updated_at = ? WHERE id = ? AND product_id = ?")
    .bind(sesId, now(), id, product.id).run();
}
