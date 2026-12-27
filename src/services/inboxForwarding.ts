import type { Env, Product } from '../env';
import { HttpError, normalizeEmail, now } from '../lib/util';

type Receipt = { productId: string; mailbox: string; id: string };
type Result = { destination: string; ok: boolean };
type Forward = {
  mailbox: string;
  destination: string;
  last_status: 'pending' | 'forwarded' | 'failed' | 'skipped' | 'relay_upgrade' | null;
  last_at: number | null;
};
const MAX_FORWARDS = 5;

export async function listForwards(env: Env, productId: string) {
  return (await env.DB.prepare(
    'SELECT mailbox, destination, last_status, last_at FROM inbox_forwards WHERE product_id=? ORDER BY mailbox, destination',
  ).bind(productId).all<Forward>()).results;
}

export async function addForward(env: Env, product: Product, mailbox: string, destination: string) {
  const address = normalizeEmail(destination);
  const [local, domain, ...extra] = address.split('@');
  if (address.length > 254 || extra.length || !domain?.includes('.') || local.length > 64
    || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) || /^\.|\.\.|\.$/.test(local)
    || !domain.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new HttpError(400, 'Enter one valid destination email address.', 'invalid_destination');
  }
  const box = mailbox.trim().toLowerCase();
  const active = await env.DB.prepare(
    `SELECT 1 FROM mailboxes m JOIN inbox_domains d ON d.product_id=m.product_id
     JOIN products p ON p.id=m.product_id WHERE m.product_id=? AND m.local_part=? AND p.domain=?`,
  ).bind(product.id, box, product.domain).first();
  if (!active) throw new HttpError(404, 'Enable the inbox and choose an existing mailbox.', 'mailbox_not_found');
  if (await env.DB.prepare('SELECT 1 FROM products WHERE domain=? COLLATE NOCASE').bind(domain).first()) {
    throw new HttpError(400, 'Choose a destination outside the domains managed by this Mailroom installation.', 'forward_loop');
  }
  // Enforce the limit in the write itself, even when two administrators save concurrently.
  const added = await env.DB.prepare(
    `INSERT OR IGNORE INTO inbox_forwards (product_id, mailbox, destination)
     SELECT ?, ?, ? WHERE (SELECT count(*) FROM inbox_forwards WHERE product_id=? AND mailbox=?) < ?
     RETURNING destination`,
  ).bind(product.id, box, address, product.id, box, MAX_FORWARDS).first();
  if (!added) {
    const duplicate = await env.DB.prepare(
      'SELECT 1 FROM inbox_forwards WHERE product_id=? AND mailbox=? AND destination=?',
    ).bind(product.id, box, address).first();
    if (duplicate) throw new HttpError(409, 'This forwarding address already exists.', 'forward_exists');
    throw new HttpError(409, 'A mailbox can forward to up to five addresses.', 'forward_limit');
  }
}

export async function removeForward(env: Env, productId: string, mailbox: string, destination: string) {
  await env.DB.prepare('DELETE FROM inbox_forwards WHERE product_id=? AND mailbox=? AND destination=?')
    .bind(productId, mailbox.trim().toLowerCase(), normalizeEmail(destination)).run();
}

/** Recheck local domains on every delivery, including projects added after this rule. */
export async function prepareForwards(
  env: Env, receipt: Receipt, from: string, status: 'pending' | 'skipped' | 'relay_upgrade',
) {
  const rows = await env.DB.prepare(
    `UPDATE inbox_forwards SET last_message_id=?, last_at=?, last_status=CASE
       WHEN destination=? OR destination=(SELECT from_email FROM inbound_messages WHERE id=?)
         OR EXISTS (SELECT 1 FROM products WHERE domain=substr(inbox_forwards.destination, instr(inbox_forwards.destination, '@')+1) COLLATE NOCASE)
       THEN 'skipped' ELSE ? END
     WHERE product_id=? AND mailbox=?
     RETURNING destination, last_status`,
  ).bind(receipt.id, now(), normalizeEmail(from), receipt.id, status, receipt.productId, receipt.mailbox)
    .all<Pick<Forward, 'destination' | 'last_status'>>();
  return rows.results.filter((row) => row.last_status === 'pending').map((row) => row.destination);
}

/** A delayed result can only finish its own pending attempt, never a later delivery or a newly added rule. */
export async function recordForwards(env: Env, productId: string, id: string, results: Result[]) {
  if (!results.length) return;
  await env.DB.batch(results.map(({ destination, ok }) => env.DB.prepare(
    `UPDATE inbox_forwards SET last_status=?, last_at=?
     WHERE product_id=? AND last_message_id=? AND destination=? AND last_status='pending'`,
  ).bind(ok ? 'forwarded' : 'failed', now(), productId, id, destination)));
}

export async function forwardStored(env: Env, receipt: Receipt, message: ForwardableEmailMessage) {
  const blocked = message.canBeForwarded === false || message.headers?.has('X-Mailroom-Forwarded');
  const destinations = await prepareForwards(env, receipt, message.from, blocked ? 'skipped' : 'pending');
  const results = await Promise.all(destinations.map(async (destination) => {
    try {
      // Cloudflare only accepts destinations verified in the receiving account.
      await message.forward(destination, new Headers({ 'X-Mailroom-Forwarded': '1' }));
      return { destination, ok: true };
    } catch {
      return { destination, ok: false };
    }
  }));
  await recordForwards(env, receipt.productId, receipt.id, results);
}
