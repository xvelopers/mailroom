import type { Email } from 'postal-mime';
import type { Env, InboundMessage, Product } from '../env';
import { deliverMail, discardDraft, getDraft, mailContent, saveDraft, sentCopy, validAddress } from './inboxCompose';
import { HttpError, hmac, newId, normalizeEmail, now, timingSafeEqual } from '../lib/util';
import { parseStored, type InboxMessage } from './inbox';

export interface InboxReply {
  id: string;
  inbound_id: string | null;
  from_email: string;
  to_email: string;
  body: string;
  rich: number | null;
  files: string | null;
  status: string;
  error: string | null;
  created_at: number;
}

export async function threadReplies(env: Env, message: InboundMessage) {
  return (await env.DB.prepare(
    `SELECT m.id, r.inbound_id, m.from_email, m.to_email, r.body, m.status, m.error, m.created_at, s.rich, s.files
     FROM inbound_messages i JOIN inbox_replies r ON r.inbound_id = i.id
     JOIN messages m ON m.id = r.message_id AND m.product_id = i.product_id
     LEFT JOIN inbox_sent s ON s.message_id=m.id
     WHERE i.product_id = ? AND i.thread_id = ?
     UNION ALL SELECT m.id, NULL, m.from_email, m.to_email, s.body, m.status, m.error, m.created_at, s.rich, s.files
     FROM messages m JOIN inbox_sent s ON s.message_id=m.id WHERE m.product_id=? AND m.id=? AND m.template_key='inbox-compose'
     ORDER BY created_at`,
  ).bind(message.product_id, message.thread_id, message.product_id, message.thread_id).all<InboxReply>()).results;
}

function envelope(product: Product, message: InboxMessage, email: Email) {
  if (message.trashed_at) throw new HttpError(409, 'Restore this message before replying.');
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

// A newer incoming message or reply invalidates the displayed conversation, even in a second tab.
function signature(env: Env, session: string, message: InboundMessage, target: ReturnType<typeof envelope>, id: string, revision: number) {
  return hmac(env.APP_SECRET, JSON.stringify(['inbox-reply', session, message.product_id, message.id, target.from, target.to, target.subject, id, revision]));
}

export async function prepareReply(env: Env, product: Product, message: InboxMessage, email: Email, session: string, revision: number) {
  try {
    const target = envelope(product, message, email);
    const active = await env.DB.prepare('SELECT 1 FROM mailboxes WHERE product_id = ? AND local_part = ?')
      .bind(product.id, message.mailbox).first();
    if (!active) return { error: 'The receiving mailbox has been removed. Restore the address to reply.' };
    if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return { ...target, token: null };
    const id = newId('reply');
    return { ...target, token: id + '.' + revision + '.' + await signature(env, session, message, target, id, revision) };
  } catch (e) {
    if (e instanceof HttpError) return { error: e.message };
    throw e;
  }
}

export async function sendInboxReply(env: Env, product: Product, message: InboxMessage, session: string, author: string, fields: FormData) {
  const save = fields.get('intent') === 'draft';
  const content = await mailContent(fields, save);
  const { body } = content;
  const token = String(fields.get('reply_token') ?? '');
  const email = await parseStored(env, message);
  const target = envelope(product, message, email);
  const draft = await getDraft(env, product.id, author, message.id, true);
  if (Number(fields.get('revision') || 0) !== (draft?.updated_at ?? 0)) throw new HttpError(409, 'The reply draft changed. Reopen this message.');
  if (save) {
    await saveDraft(env, product.id, author, draft, message.id, target, content);
    return 'draft';
  }
  const match = /^(reply_[a-z0-9]{20})\.(\d{1,12})\.([\w-]{43})$/.exec(token);
  if (!match) throw new HttpError(400, 'Reload this message before replying.');
  const [, id, revision, mac] = match;
  if (!timingSafeEqual(mac, await signature(env, session, message, target, id, Number(revision)))) {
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
       WHERE p.id = ? AND p.domain = ? AND i.id = ? AND i.status != 'spam' AND i.trashed_at IS NULL
         AND ? = (SELECT count(DISTINCT t.id) + count(r.message_id) FROM inbound_messages t
                  LEFT JOIN inbox_replies r ON r.inbound_id=t.id WHERE t.product_id=p.id AND t.thread_id=i.thread_id)
       ON CONFLICT(id) DO NOTHING`,
    ).bind(id, to, from, to, subject, to, time, time, product.id, product.domain, message.id, Number(revision)),
    env.DB.prepare(
      `INSERT INTO inbox_replies (message_id, inbound_id, body)
       SELECT id, ?, ? FROM messages WHERE id = ? AND product_id = ?
       ON CONFLICT(message_id) DO NOTHING`,
    ).bind(message.id, body, id, product.id),
    sentCopy(env, product.id, author, id, subject, content, true),
  ]);
  if (!claim.meta.changes) {
    throw new HttpError(409, 'The conversation or mailbox changed. Check for a newer reply before sending again.');
  }
  await deliverMail(env, product, id, target, content, replyHeaders(email));
  if (draft) await discardDraft(env, product.id, author, draft.id, draft.updated_at);
  return 'sent';
}
