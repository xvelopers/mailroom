import type { Env, Product } from '../env';
import { AwsError, sesSend, type SendArgs } from '../lib/aws';
import { HttpError, hmac, newId, normalizeEmail, now, sha256, timingSafeEqual } from '../lib/util';
import { formattedMail } from './inboxFormat';

export const BODY_LIMIT = 20_000;
export const UPLOAD_LIMIT = 5 * 1024 * 1024;
type Files = NonNullable<SendArgs['attachments']>;
type Content = { body: string; rich: boolean; files: Files };
type Envelope = { from: string; to: string; subject: string };
export type Draft = {
  id: string; inbound_id: string | null; from_email: string; to_email: string;
  subject: string; body: string; rich: number; updated_at: number;
};
export type Sent = {
  id: string; from_email: string; to_email: string; subject: string; body: string | null; rich: number;
  files: string; author: string | null; inbound_id: string | null; created_at: number; status: string;
};

export function validAddress(address: string) {
  const [local, domain, ...extra] = address.split('@');
  return address.length <= 254 && !extra.length && !!domain && local.length <= 64
    && /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) && !/^\.|\.\.|\.$/.test(local)
    && domain.includes('.') && domain.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

const types = new Map([
  ['txt', 'text/plain'], ['csv', 'text/csv'], ['pdf', 'application/pdf'], ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp'], ['gif', 'image/gif'],
]);

export async function mailContent(fields: FormData, draft: boolean): Promise<Content> {
  const body = String(fields.get('body') ?? '').trim();
  if ((!draft && !body) || String(fields.get('body') ?? '').length > BODY_LIMIT || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(String(fields.get('body')))) {
    throw new HttpError(400, 'Enter a message of up to 20,000 characters.');
  }
  const files: Files = [];
  let size = 0;
  if (!draft) for (const file of fields.getAll('attachments')) {
    if (typeof file === 'string') throw new HttpError(400, 'Invalid attachment.');
    if (!file.name && !file.size) continue;
    size += file.size;
    if (files.length >= 3 || size > UPLOAD_LIMIT || !file.size) throw new HttpError(400, 'Attach up to three nonempty files, 5 MB in total.');
    const type = types.get(file.name.split('.').pop()!.toLowerCase());
    if (!type || !/^[\p{L}\p{N}][\p{L}\p{N} ._()\-]{0,119}\.[a-z]+$/iu.test(file.name)) {
      throw new HttpError(400, 'Use a simple filename and attach only PDFs, text, CSV or images.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    files.push({ FileName: file.name, ContentType: type, RawContent: btoa(binary), ContentDisposition: 'ATTACHMENT', ContentTransferEncoding: 'BASE64' });
  }
  return { body, rich: fields.get('rich') === '1', files };
}

export async function getDraft(env: Env, product: string, author: string, id: string, reply = false) {
  return env.DB.prepare(`SELECT * FROM inbox_drafts WHERE product_id=? AND author=? AND ${reply ? 'inbound_id' : 'id'}=?`)
    .bind(product, author, id).first<Draft>();
}

export async function discardDraft(env: Env, product: string, author: string, id: string, revision: number) {
  await env.DB.prepare('DELETE FROM inbox_drafts WHERE product_id=? AND author=? AND id=? AND updated_at=?')
    .bind(product, author, id, revision).run();
}

export async function saveDraft(env: Env, product: string, author: string, draft: Draft | null, inbound: string | null, target: Envelope, content: Content) {
  const id = draft?.id ?? newId('draft');
  const values = [target.from, target.to, target.subject, content.body, +content.rich, now()];
  const result = await (draft
    ? env.DB.prepare(`UPDATE inbox_drafts SET from_email=?,to_email=?,subject=?,body=?,rich=?,updated_at=?
        WHERE id=? AND product_id=? AND author=? AND updated_at=?`).bind(...values, id, product, author, draft.updated_at)
    : env.DB.prepare(`INSERT OR IGNORE INTO inbox_drafts(from_email,to_email,subject,body,rich,updated_at,id,product_id,author,inbound_id)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(...values, id, product, author, inbound)).run();
  if (!result.meta.changes) throw new HttpError(409, 'Draft changed in another tab. Reopen it before saving.');
  return id;
}

export async function sentMessage(env: Env, product: string, id: string) {
  return env.DB.prepare(`SELECT m.id,m.from_email,m.to_email,m.status,m.created_at,coalesce(s.subject,m.subject,'Forwarded message') AS subject,
      coalesce(s.body,r.body) AS body,s.rich,s.files,s.author,r.inbound_id
    FROM messages m LEFT JOIN inbox_sent s ON s.message_id=m.id LEFT JOIN inbox_replies r ON r.message_id=m.id
    WHERE m.product_id=? AND m.id=? AND m.stream='reply' AND m.template_key IN ('inbox-compose','inbox-reply','inbox-forward')
      AND m.status NOT IN ('failed','queued','suppressed')`).bind(product, id).first<Sent>();
}

export function sentCopy(env: Env, product: string, author: string, id: string, subject: string, content: Content, reply: boolean) {
  return env.DB.prepare(`INSERT OR IGNORE INTO inbox_sent(message_id,author,subject,body,rich,files)
    SELECT id,?,?,?,?,? FROM messages WHERE id=? AND product_id=?`)
    .bind(author, subject, reply ? null : content.body, +content.rich, JSON.stringify(content.files.map(f => f.FileName)), id, product);
}

export async function deliverMail(env: Env, product: Product, id: string, target: Envelope, content: Content, headers?: Record<string, string>) {
  const status = await env.DB.prepare('SELECT status FROM messages WHERE id=? AND product_id=?').bind(id, product.id).first<string>('status');
  if (status === 'suppressed') throw new HttpError(409, 'Message blocked. This address is on the suppression list.');
  if (status !== 'queued') throw new HttpError(409, 'Check the delivery log before sending again.');
  let sesId: string;
  try {
    sesId = await sesSend(env, {
      ...target, replyTo: target.from, text: content.body, html: content.rich ? formattedMail(content.body) : undefined,
      attachments: content.files, headers, retries: 0,
      tags: { mr_product: product.slug, mr_stream: 'reply', mr_message: id },
    });
    if (!sesId) throw new Error('Missing SES message ID');
  } catch (e) {
    const rejected = e instanceof AwsError && e.status >= 400 && e.status < 500;
    const error = rejected
      ? 'Amazon SES rejected the message. Check the mailbox identity, region and sending permissions.'
      : 'Amazon SES did not confirm the send. Check delivery before retrying to avoid duplicate messages.';
    await env.DB.prepare('UPDATE messages SET status=?,error=?,updated_at=? WHERE id=? AND product_id=?')
      .bind(rejected ? 'failed' : 'queued', error, now(), id, product.id).run();
    throw new HttpError(502, error);
  }
  await env.DB.prepare("UPDATE messages SET status='sent',ses_message_id=?,updated_at=? WHERE id=? AND product_id=?")
    .bind(sesId, now(), id, product.id).run();
}

function signature(env: Env, product: Product, session: string, id: string, draft: Draft | null) {
  return hmac(env.APP_SECRET, JSON.stringify(['inbox-compose', product.id, product.domain, session, id, draft?.id, draft?.updated_at]));
}

export async function composeToken(env: Env, product: Product, session: string, draft: Draft | null) {
  // Two tabs viewing the same saved revision share a single send reservation.
  const id = draft ? 'out_' + (await sha256(draft.id + ':' + draft.updated_at)).slice(0, 20) : newId('out');
  return id + '.' + await signature(env, product, session, id, draft);
}

export async function submitCompose(env: Env, product: Product, author: string, session: string, fields: FormData) {
  const draftId = String(fields.get('draft') ?? '');
  const draft = draftId ? await getDraft(env, product.id, author, draftId) : null;
  const token = /^(out_[a-z0-9]{20})\.([\w-]{43})$/.exec(String(fields.get('compose_token')));
  if (!token || (draftId && !draft) || draft?.inbound_id || !timingSafeEqual(token[2], await signature(env, product, session, token[1], draft))) {
    throw new HttpError(409, 'This draft or session changed. Reopen the message.');
  }
  const id = token[1];
  const save = fields.get('intent') === 'draft';
  const from = String(fields.get('from') || '');
  const recipient = String(fields.get('to') || '');
  const to = normalizeEmail(recipient);
  const subject = String(fields.get('subject') || '');
  if (!validAddress(from) || from.split('@')[1] !== product.domain || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(recipient + subject)
    || to.length > 254 || subject.length > 200 || (!save && (!validAddress(to) || !subject.trim() || from === to))) {
    throw new HttpError(400, 'Choose a mailbox, one valid recipient and a subject up to 200 characters.');
  }
  const mailbox = from.split('@')[0];
  const target = { from, to, subject: subject.trim() };
  const content = await mailContent(fields, save);
  if (save) {
    const active = await env.DB.prepare('SELECT 1 FROM mailboxes WHERE product_id=? AND local_part=?').bind(product.id, mailbox).first();
    if (!active) throw new HttpError(409, 'This mailbox is unavailable.');
    return { draft: await saveDraft(env, product.id, author, draft, null, target, content) };
  }
  if (fields.get('intent') !== 'send') throw new HttpError(400, 'Review and send the message explicitly.');
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new HttpError(503, 'Configure Amazon SES before sending.');
  const time = now();
  const [claim] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO messages(id,product_id,contact_id,stream,template_key,from_email,to_email,status,created_at,updated_at)
      SELECT ?,p.id,(SELECT id FROM contacts WHERE product_id=p.id AND email=? LIMIT 1),'reply','inbox-compose',?,?,
        CASE WHEN EXISTS (SELECT 1 FROM suppressions WHERE product_id IN ('*',p.id) AND email=?) THEN 'suppressed' ELSE 'queued' END,?,?
      FROM products p JOIN mailboxes b ON b.product_id=p.id AND b.local_part=?
      WHERE p.id=? AND p.domain=? ON CONFLICT(id) DO NOTHING`)
      .bind(id, to, from, to, to, time, time, mailbox, product.id, product.domain),
    sentCopy(env, product.id, author, id, target.subject, content, false),
  ]);
  if (!claim.meta.changes) throw new HttpError(409, 'Already submitted or mailbox unavailable. Check Sent.');
  await deliverMail(env, product, id, target, content);
  if (draft) await discardDraft(env, product.id, author, draft.id, draft.updated_at);
  return { sent: id };
}
