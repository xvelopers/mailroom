/**
 * A setup link grants dashboard access to one project, including its inbox and API keys.
 * Share it privately with a trusted collaborator.
 * - the token is 32 random bytes (256 bits); only its SHA-256 is stored;
 * - it works once, within 15 minutes (same as emailed login links);
 * - the session it starts is a normal one (30 days). sessions.product_id records which product's
 *   link started it, so it's allowed without being in ALLOWED_EMAILS.
 */
import type { Env, Product } from '../env';
import { b64url, now, sha256 } from '../lib/util';

const LINK_MS = 15 * 60_000;

export async function createSetupLink(env: Env, product: Product) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const t = now();
  await env.DB.prepare('INSERT INTO setup_links (token_hash, product_id, created_at, expires_at) VALUES (?,?,?,?)')
    .bind(await sha256(token), product.id, t, t + LINK_MS)
    .run();
  await env.DB.prepare('DELETE FROM setup_links WHERE expires_at < ?').bind(t).run();
  return {
    url: `${env.APP_URL.replace(/\/$/, '')}/g/${token}`,
    expires_at: t + LINK_MS,
    note: `Grants dashboard access to ${product.name} only. Works once, within 15 minutes.`,
  };
}

/** Uses the link up (single use) and returns the product it opens. Null if unknown, used or expired. */
export async function useSetupLink(env: Env, token: string): Promise<string | null> {
  const row = await env.DB.prepare('DELETE FROM setup_links WHERE token_hash = ? RETURNING product_id, expires_at')
    .bind(await sha256(token))
    .first<{ product_id: string; expires_at: number }>();
  return row && row.expires_at > now() ? row.product_id : null;
}

/** For the GET page: is the link still good (without using it). */
export async function peekSetupLink(env: Env, token: string) {
  return env.DB.prepare('SELECT p.name, l.expires_at FROM setup_links l JOIN products p ON p.id = l.product_id WHERE l.token_hash = ? AND l.expires_at > ?')
    .bind(await sha256(token), now())
    .first<{ name: string; expires_at: number }>();
}
