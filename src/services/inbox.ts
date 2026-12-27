import PostalMime, { type Email } from 'postal-mime';
import type { Env, InboundMessage, InboxDomain, InboxStatus, Mailbox, Product } from '../env';
import {
  catchAllGoesTo, cloudflareId, enableEmailRouting, foreignMx, getCatchAll, getEmailRouting, listRoutingRules,
  redirectNamedRule, removeMx, restoreMx, routeCatchAllToWorker, type MxRecord, type NamedRoutingRule,
} from '../lib/cloudflare';
import { HttpError, newId, normalizeEmail, now, parseJson, sha256, signToken, verifyToken } from '../lib/util';
import { verifiedProjectZone, withCloudflareOperation } from './projectCloudflare';

// =====================================================================
// Receiving: Cloudflare Email Routing → email() handler → R2 + D1
// =====================================================================

export interface AttachmentInfo {
  filename: string;
  mimeType: string;
  size: number;
}

type AuthResults = { spf: string | null; dkim: string | null; dmarc: string | null };

/**
 * Cloudflare prepends its own Authentication-Results header before calling the Worker, so only the first
 * one counts, and only if Cloudflare wrote it: anything further down could have been written by the sender.
 */
export function cloudflareAuthResults(email: Pick<Email, 'headers'>): AuthResults {
  const header = email.headers.find((h) => h.key === 'authentication-results');
  const none = { spf: null, dkim: null, dmarc: null };
  if (!header || header.value.split(';')[0].trim().toLowerCase() !== 'mx.cloudflare.net') return none;
  const result = (method: string) => header.value.match(new RegExp(`(?:^|;)\\s*${method}=([a-z]+)`, 'i'))?.[1].toLowerCase() ?? null;
  return { spf: result('spf'), dkim: result('dkim'), dmarc: result('dmarc') };
}

/** Clear forgeries go to Spam; anything merely unauthenticated still lands in the inbox. */
const looksForged = (a: AuthResults) => a.dmarc === 'fail' || (a.spf === 'fail' && a.dkim !== 'pass');

function snippetOf(email: Email): string {
  const source = email.text || (email.html || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return source
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

const attachmentSize = (content: Email['attachments'][number]['content']) =>
  typeof content === 'string' ? Math.floor((content.length * 3) / 4) : content.byteLength;

const messageIds = (value: string | undefined) => value?.match(/<[^<>\s]+>/g) ?? [];

/** Handles one incoming email for one recipient. Throwing makes Cloudflare answer 4xx, so the sender retries. */
export async function receiveEmail(env: Env, message: Pick<ForwardableEmailMessage, 'to' | 'from' | 'raw' | 'setReject'>, productId?: string) {
  const to = normalizeEmail(message.to);
  const at = to.lastIndexOf('@');
  const domain = to.slice(at + 1);
  const product = await env.DB.prepare(
    'SELECT p.* FROM products p JOIN inbox_domains d ON d.product_id = p.id WHERE p.domain = ? AND (? IS NULL OR p.id = ?)',
  ).bind(domain, productId ?? null, productId ?? null).first<Product>();
  const mailbox = to.slice(0, at).split('+')[0];
  const exists = product && await env.DB.prepare('SELECT 1 FROM mailboxes WHERE product_id = ? AND local_part = ?').bind(product.id, mailbox).first();
  if (!product || !exists) {
    message.setReject('Address does not exist');
    return;
  }

  const raw = await new Response(message.raw).arrayBuffer();
  const email = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' });
  const messageId = email.messageId?.trim() || null;
  if (messageId) {
    // A retry of something already stored (Cloudflare may redeliver after a timeout).
    const seen = await env.DB.prepare('SELECT id FROM inbound_messages WHERE product_id = ? AND mailbox = ? AND message_id = ?')
      .bind(product.id, mailbox, messageId).first();
    if (seen) return;
  }

  const id = newId('inm');
  const sender = email.from && 'address' in email.from && email.from.address ? email.from : null;
  const fromEmail = normalizeEmail(sender?.address || message.from);
  const auth = cloudflareAuthResults(email);
  const related = [...messageIds(email.inReplyTo), ...messageIds(email.references)].slice(-50);
  let thread = related.length
    ? await env.DB.prepare(
        `SELECT thread_id FROM inbound_messages WHERE product_id = ? AND mailbox = ? AND message_id IN (${related.map(() => '?').join(',')}) ORDER BY received_at DESC LIMIT 1`,
      ).bind(product.id, mailbox, ...related).first<string>('thread_id')
    : null;
  // Some clients only return the last SES Message-ID in In-Reply-To. SES adds
  // its sending host to the ID returned by SendEmail.
  if (!thread) {
    const sentIds = related.flatMap((id) => {
      const match = /^<([a-z0-9-]+)@(?:[a-z0-9-]+\.)*amazonses\.com>$/i.exec(id);
      return match ? [match[1]] : [];
    });
    if (sentIds.length) {
      thread = await env.DB.prepare(
        `SELECT i.thread_id FROM messages m JOIN inbox_replies r ON r.message_id = m.id
         JOIN inbound_messages i ON i.id = r.inbound_id AND i.product_id = m.product_id
         WHERE m.product_id = ? AND i.mailbox = ? AND m.ses_message_id IN (${sentIds.map(() => '?').join(',')})
         ORDER BY m.created_at DESC LIMIT 1`,
      ).bind(product.id, mailbox, ...sentIds).first<string>('thread_id');
    }
  }
  const contactId = await env.DB.prepare('SELECT id FROM contacts WHERE product_id = ? AND email = ?').bind(product.id, fromEmail).first<string>('id');
  const attachments: AttachmentInfo[] = email.attachments
    .filter((a) => a.disposition !== 'inline' || !a.contentId)
    .map((a) => ({ filename: a.filename || 'attachment', mimeType: a.mimeType, size: attachmentSize(a.content) }));

  const r2Key = `${product.id}/${id}.eml`;
  await env.INBOX.put(r2Key, raw, { httpMetadata: { contentType: 'message/rfc822' } });
  const stored = await env.DB.prepare(
    `INSERT INTO inbound_messages (id, product_id, thread_id, to_address, mailbox, from_email, from_name, subject, snippet, message_id,
       attachments, size, r2_key, spf, dkim, dmarc, status, contact_id, received_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(product_id, mailbox, message_id) WHERE message_id IS NOT NULL DO NOTHING`,
  )
    .bind(
      id, product.id, thread || id, to, mailbox, fromEmail, sender?.name?.trim() || null,
      email.subject?.trim() || null, snippetOf(email) || null, messageId, JSON.stringify(attachments), raw.byteLength, r2Key,
      auth.spf, auth.dkim, auth.dmarc, looksForged(auth) ? 'spam' : 'inbox', contactId, now(),
    )
    .run();
  // Only the winner of concurrent deliveries may trigger inbox actions.
  if (!stored.meta.changes) {
    await env.INBOX.delete(r2Key);
    return;
  }
  if (looksForged(auth) || email.headers.some((h) => h.key.toLowerCase() === 'x-mailroom-forwarded')) return;
  return { productId: product.id, mailbox, id };
}

// =====================================================================
// Mailboxes: the addresses a project receives mail at
// =====================================================================

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

export const listMailboxes = async (env: Env, productId: string) =>
  (await env.DB.prepare('SELECT * FROM mailboxes WHERE product_id = ? ORDER BY local_part').bind(productId).all<Mailbox>()).results;

export async function addMailbox(env: Env, product: Product, input: { local_part: string; display_name?: string | null }): Promise<Mailbox> {
  const local = input.local_part.trim().toLowerCase().replace(new RegExp(`@${product.domain.replace(/\./g, '\\.')}$`), '');
  if (!LOCAL_PART.test(local) || local.includes('..')) {
    throw new HttpError(400, 'Use letters, digits, dots, dashes or underscores for the address, e.g. hello or ana.lopez', 'invalid_mailbox');
  }
  if (await env.DB.prepare('SELECT 1 FROM mailboxes WHERE product_id = ? AND local_part = ?').bind(product.id, local).first()) {
    throw new HttpError(409, `${local}@${product.domain} already exists`, 'exists');
  }
  const box: Mailbox = { product_id: product.id, local_part: local, display_name: input.display_name?.trim() || null, created_at: now() };
  await env.DB.prepare('INSERT INTO mailboxes (product_id, local_part, display_name, created_at) VALUES (?,?,?,?)')
    .bind(box.product_id, box.local_part, box.display_name, box.created_at)
    .run();
  return box;
}

/** Stops new mail to the address; mail it already received stays. */
export const removeMailbox = (env: Env, productId: string, local: string) =>
  env.DB.prepare('DELETE FROM mailboxes WHERE product_id = ? AND local_part = ?').bind(productId, local).run();

// =====================================================================
// Turning a project's inbox on (Cloudflare Email Routing + catch-all → this Worker)
// =====================================================================

export const getInboxDomain = (env: Env, productId: string) =>
  env.DB.prepare('SELECT * FROM inbox_domains WHERE product_id = ?').bind(productId).first<InboxDomain>();

async function inboxTarget(env: Env, product: Product) {
  const projectZone = (await verifiedProjectZone(env, product))!;
  const { zone } = projectZone;
  const worker = zone.account.id === env.INBOX_ACCOUNT_ID ? env.INBOX_WORKER : await env.DB.prepare(
    'SELECT worker_name FROM project_inbox_relays WHERE product_id = ? AND account_id = ? AND zone_id = ?',
  ).bind(product.id, zone.account.id, zone.id).first<string>('worker_name');
  if (!worker) {
    throw new HttpError(409, 'Install the Mailroom inbox relay Worker in this zone’s Cloudflare account, then retry Inbox setup.', 'cf_relay_missing');
  }
  return { ...projectZone, worker };
}

async function activationFingerprint(records: MxRecord[], rule?: NamedRoutingRule) {
  const mx = records.map((record) => [record.id, record.name, record.content, record.priority, record.ttl]).sort();
  return sha256(JSON.stringify({ mx, rule }));
}

type ActivationApproval = { productId: string; connectionId: string; zoneId: string; local: string; fingerprint: string; expires: number };

async function namedRuleConflict(token: string, zoneId: string, domain: string, local: string, worker: string) {
  if (!local) return undefined;
  const rules = await listRoutingRules(token, zoneId);
  const exact = rules.filter((rule) => rule.enabled && rule.matchers.some((matcher) =>
    matcher.field === 'to' && matcher.value?.toLowerCase() === `${local}@${domain}`));
  if (exact.length > 1 || exact.some((rule) => !cloudflareId(rule.id) || rule.matchers.length !== 1)) {
    throw new HttpError(409, 'Review the overlapping rules for this address in Cloudflare Email Routing before continuing.', 'cf_rule_overlap');
  }
  const [rule] = exact;
  return rule && !catchAllGoesTo(rule, worker) ? rule : undefined;
}

export async function reviewInboxActivation(env: Env, product: Product, local: string) {
  return withCloudflareOperation(env, product.id, async () => {
    const { token, zone, connectionId, worker } = await inboxTarget(env, product);
    const settings = await getEmailRouting(token, zone.id);
    const records = await foreignMx(token, zone.id, product.domain);
    const rule = settings.enabled ? await namedRuleConflict(token, zone.id, product.domain, local, worker) : undefined;
    if (!records.length && !rule) return null;
    const approval: ActivationApproval = {
      productId: product.id, connectionId, zoneId: zone.id, local,
      fingerprint: await activationFingerprint(records, rule), expires: now() + 10 * 60_000,
    };
    return { records, replacesAddressRule: !!rule, confirmation: await signToken(env.APP_SECRET, approval) };
  });
}

export async function enableInbox(env: Env, product: Product, local: string, confirmation = ''): Promise<InboxDomain> {
  return withCloudflareOperation(env, product.id, async () => {
    const { token, zone, worker, connectionId } = await inboxTarget(env, product);
    const settings = await getEmailRouting(token, zone.id);
    const records = await foreignMx(token, zone.id, product.domain);
    const rule = settings.enabled ? await namedRuleConflict(token, zone.id, product.domain, local, worker) : undefined;
    if (records.length || rule) {
      const approval = await verifyToken<ActivationApproval>(env.APP_SECRET, confirmation);
      if (!approval || approval.productId !== product.id || approval.connectionId !== connectionId || approval.zoneId !== zone.id
        || approval.local !== local || approval.expires <= now() || approval.fingerprint !== await activationFingerprint(records, rule)) {
        throw new HttpError(409, 'Review and confirm the existing mail configuration before switching to Mailroom.', 'cf_inbox_review');
      }
    }

    const existing = settings.enabled ? await getCatchAll(token, zone.id) : null;
    if (existing?.enabled && !catchAllGoesTo(existing, worker)) {
      throw new HttpError(409, 'This zone already has an enabled catch-all rule. Review it in Cloudflare Email Routing before switching to Mailroom.', 'cf_catchall_in_use');
    }
    if (records.length) await removeMx(token, zone.id, records);
    if (!settings.enabled || records.length) {
      try {
        await enableEmailRouting(token, zone, product.domain);
      } catch (error) {
        if (records.length) {
          try {
            const current = await getEmailRouting(token, zone.id);
            if (current.enabled && current.status === 'ready') {
              // A timed-out enable can still have succeeded.
            } else {
              const remaining = await foreignMx(token, zone.id, product.domain);
              const missing = records.filter((record) => !remaining.some(({ content, priority }) =>
                content === record.content && priority === record.priority));
              if (missing.length) await restoreMx(token, zone.id, missing);
              throw error;
            }
          } catch (recoveryError) {
            if (recoveryError === error) throw error;
            throw new HttpError(502, 'Cloudflare could not confirm the MX recovery. Check this zone’s DNS records before trying again.', 'cf_mx_recovery');
          }
        } else {
          throw error;
        }
      }
    }
    await env.DB.prepare('INSERT OR IGNORE INTO inbox_domains (product_id, enabled_at) VALUES (?, ?)').bind(product.id, now()).run();
    if (!existing || !catchAllGoesTo(existing, worker)) await routeCatchAllToWorker(token, zone.id, worker);
    if (rule) {
      await redirectNamedRule(token, zone.id, rule, worker);
      if (await namedRuleConflict(token, zone.id, product.domain, local, worker)) {
        throw new HttpError(502, 'Cloudflare still reports a different routing destination for this address. Check the rule and retry.', 'cf_rule_unverified');
      }
    }
    return checkInbox(env, product, token, zone.id, worker);
  });
}

async function checkInbox(env: Env, product: Product, token: string, zoneId: string, worker: string) {
  const settings = await getEmailRouting(token, zoneId);
  const configured = settings.enabled && catchAllGoesTo(await getCatchAll(token, zoneId), worker);
  await env.DB.prepare('UPDATE inbox_domains SET routing_status = ?, catch_all_ok = ?, last_error = NULL, last_checked_at = ? WHERE product_id = ?')
    .bind(settings.enabled ? settings.status : 'disabled', configured ? 1 : 0, now(), product.id).run();
  return (await getInboxDomain(env, product.id))!;
}

export async function refreshInbox(env: Env, product: Product): Promise<InboxDomain> {
  return withCloudflareOperation(env, product.id, async () => {
    const { token, zone, worker } = await inboxTarget(env, product);
    return checkInbox(env, product, token, zone.id, worker);
  });
}

export const inboxReady = (d: InboxDomain | null) => !!d && d.routing_status === 'ready' && !!d.catch_all_ok;

// =====================================================================
// Reading
// =====================================================================

export interface InboxFilter {
  status: InboxStatus;
  mailbox?: string;
  q?: string;
  unread?: boolean;
  selected?: string;
}

export async function listInbox(env: Env, productId: string, filter: InboxFilter, limit = 100) {
  let sql = 'SELECT * FROM inbound_messages WHERE product_id = ? AND status = ?';
  const args: unknown[] = [productId, filter.status];
  if (filter.unread) {
    // Keep the open row in place until the reader leaves it.
    sql += ' AND (read_at IS NULL OR id = ?)';
    args.push(filter.selected ?? null);
  }
  if (filter.mailbox) (sql += ' AND mailbox = ?'), args.push(filter.mailbox);
  if (filter.q) {
    sql += ' AND (from_email LIKE ? OR from_name LIKE ? OR subject LIKE ?)';
    const like = `%${filter.q}%`;
    args.push(like, like, like);
  }
  sql += ' ORDER BY received_at DESC LIMIT ?';
  args.push(limit);
  return (await env.DB.prepare(sql).bind(...args).all<InboundMessage>()).results;
}

/** Check folder membership and unread counts without loading message rows or addresses. */
export async function inboxSummary(env: Env, productId: string, opened?: InboundMessage) {
  const rows = (
    await env.DB.prepare(
      `SELECT status, count(*) AS total, sum(read_at IS NULL) AS unread, max(received_at) AS latest
       FROM inbound_messages WHERE product_id = ? GROUP BY status`,
    ).bind(productId).all<{ status: InboxStatus; total: number; unread: number; latest: number }>()
  ).results;
  const by = (status: InboxStatus) => {
    const row = rows.find(r => r.status === status);
    return { total: row?.total ?? 0, unread: row?.unread ?? 0 };
  };
  const counts = { inbox: by('inbox'), archived: by('archived'), spam: by('spam') };
  // Opening one unread message is an expected difference from the list already on screen.
  const version = (before: boolean) => (['inbox', 'archived', 'spam'] as const).flatMap(status => {
    const { total, unread } = counts[status];
    const justRead = before && opened?.status === status && opened.read_at == null;
    return [total, unread + (justRead ? 1 : 0), rows.find(r => r.status === status)?.latest ?? 0];
  }).join('.');
  return { counts, stamp: version(false), beforeOpen: version(true) };
}

export async function inboxCounts(env: Env, productId: string) {
  const [{ counts, stamp }, mailboxes] = await Promise.all([
    inboxSummary(env, productId),
    env.DB.prepare('SELECT mailbox, count(*) AS total FROM inbound_messages WHERE product_id = ? GROUP BY mailbox ORDER BY total DESC')
      .bind(productId).all<{ mailbox: string; total: number }>(),
  ]);
  return { ...counts, mailboxes: mailboxes.results, stamp };
}

export async function requireInboundMessage(env: Env, productId: string, id: string) {
  const m = await env.DB.prepare('SELECT * FROM inbound_messages WHERE id = ? AND product_id = ?').bind(id, productId).first<InboundMessage>();
  if (!m) throw new HttpError(404, 'Message not found', 'not_found');
  return m;
}

export const threadOf = async (env: Env, m: InboundMessage) =>
  (await env.DB.prepare('SELECT * FROM inbound_messages WHERE thread_id = ? AND product_id = ? ORDER BY received_at').bind(m.thread_id, m.product_id).all<InboundMessage>()).results;

export async function parseStored(env: Env, m: InboundMessage): Promise<Email> {
  const object = await env.INBOX.get(m.r2_key);
  if (!object) throw new HttpError(404, 'The stored message is missing', 'missing');
  return PostalMime.parse(await object.arrayBuffer(), { attachmentEncoding: 'base64' });
}

/** Attachments as listed on the message page (inline images referenced by cid: are left out). */
export const listedAttachments = (email: Email) => email.attachments.filter((a) => a.disposition !== 'inline' || !a.contentId);

export const markRead = (env: Env, m: InboundMessage) =>
  m.read_at ? Promise.resolve() : env.DB.prepare('UPDATE inbound_messages SET read_at = ? WHERE id = ?').bind(now(), m.id).run().then(() => {});

export async function setInboxStatus(env: Env, m: InboundMessage, status: InboxStatus) {
  await env.DB.prepare('UPDATE inbound_messages SET status = ? WHERE id = ?').bind(status, m.id).run();
}

export const attachmentsOf = (m: InboundMessage) => parseJson<AttachmentInfo[]>(m.attachments, []);

// =====================================================================
// Showing a message's HTML safely
// =====================================================================

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A complete document for a sandboxed iframe (no scripts, no forms, no network except images on request).
 * Inline cid: images are swapped for data: URLs; remote images stay blocked unless `remoteImages` is set,
 * which keeps tracking pixels from reporting that the mail was opened.
 */
export function mailDocument(email: Email, remoteImages: boolean): string {
  let html = email.html ?? `<pre>${escapeHtml(email.text ?? '')}</pre>`;
  for (const a of email.attachments) {
    if (!a.contentId || typeof a.content !== 'string') continue;
    const cid = a.contentId.replace(/^<|>$/g, '');
    html = html.split(`cid:${cid}`).join(`data:${a.mimeType};base64,${a.content}`);
  }
  const csp = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:${remoteImages ? ' https: http:' : ''}; form-action 'none'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">`
    + '<style>html,body{margin:0;padding:0;background:#fff;color:#111;font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}'
    + 'body{padding:16px}img{max-width:100%;height:auto}pre{white-space:pre-wrap;font:inherit;margin:0}</style>'
    + `</head><body>${html}</body></html>`;
}

/** Whether the HTML would load anything remote, to offer "Show images". */
export const hasRemoteImages = (email: Email) => !!email.html && /<img[^>]+src\s*=\s*["']?https?:|url\(\s*["']?https?:/i.test(email.html);
