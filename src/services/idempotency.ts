import type { Env } from '../env';
import { decrypt, encrypt, hmac, HttpError, now, timingSafeEqual } from '../lib/util';

const RETENTION_MS = 24 * 60 * 60_000;
const PENDING_MS = 5 * 60_000;

interface Receipt {
  request_hash: string;
  response_enc: string | null;
  status: number | null;
  expires_at: number;
}

// Ignore JSON object key order, including nested attributes. Array order still matters.
function canonicalBody(body: unknown) {
  return JSON.stringify(body, (_, value) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new HttpError(400, 'Invalid JSON number', 'invalid_json');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
}

/** Run after authentication and product resolution. Only the winning request may cause side effects. */
export async function idempotentRequest(
  env: Env, productId: string, operation: 'send' | 'events', key: string | undefined, body: unknown,
  run: () => Promise<Response>,
  namespace?: 'test-send' | 'emails' | 'test-emails' | 'test-events' | 'campaigns',
): Promise<Response> {
  if (key === undefined) return run();
  if (!/^[\x21-\x7e]{1,255}$/.test(key) || key.includes(',')) {
    throw new HttpError(400, 'Idempotency-Key must be 1–255 visible ASCII characters without spaces or commas.', 'invalid_idempotency_key');
  }

  // A plain payload hash would allow guessing short verification codes from a database dump.
  const keyHash = await hmac(env.APP_SECRET, `mailroom:key:${productId}:${namespace ?? operation}:${key}`);
  const requestHash = await hmac(env.APP_SECRET, `mailroom:request:${keyHash}:${canonicalBody(body)}`);
  const responseKey = await hmac(env.APP_SECRET, `mailroom:receipt:${requestHash}`);
  const scope = [productId, operation, keyHash];
  const t = now();
  const expires = t + RETENTION_MS;
  const claimed = await env.DB.prepare(
    `INSERT INTO idempotency_keys (product_id, operation, key_hash, request_hash, expires_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(product_id, operation, key_hash) DO UPDATE SET
       request_hash = excluded.request_hash, response_enc = NULL, status = NULL, expires_at = excluded.expires_at
     WHERE idempotency_keys.expires_at <= ? RETURNING key_hash`,
  ).bind(...scope, requestHash, expires, t).first();

  if (!claimed) {
    const receipt = await env.DB.prepare(
      'SELECT request_hash, response_enc, status, expires_at FROM idempotency_keys WHERE product_id=? AND operation=? AND key_hash=?',
    ).bind(...scope).first<Receipt>();
    if (receipt && !timingSafeEqual(requestHash, receipt.request_hash)) {
      throw new HttpError(409, 'This Idempotency-Key was already used with a different request.', 'idempotency_conflict');
    }
    if (receipt?.response_enc && receipt.status) {
      return new Response(await decrypt(responseKey, receipt.response_enc), {
        status: receipt.status, headers: { 'Content-Type': 'application/json', 'Idempotency-Replayed': 'true' },
      });
    }
    // A Worker may stop after SES accepts mail but before D1 records the result. Never resend blindly.
    if (!receipt || t >= receipt.expires_at - RETENTION_MS + PENDING_MS) {
      throw new HttpError(409, 'Original outcome unknown. Check the project logs before sending again.', 'idempotency_unknown');
    }
    return Response.json({ error: { code: 'idempotency_in_progress', message: 'Request in progress. Retry with the same key.' } },
      { status: 409, headers: { 'Retry-After': '2' } });
  }

  let response: Response;
  try {
    response = await run();
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    response = Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
  }
  const encrypted = await encrypt(responseKey, await response.clone().text());
  await env.DB.prepare(
    `UPDATE idempotency_keys SET response_enc=?, status=?
     WHERE product_id=? AND operation=? AND key_hash=? AND expires_at=? AND response_enc IS NULL`,
  ).bind(encrypted, response.status, ...scope, expires).run();
  return response;
}

export async function cleanupIdempotency(env: Env) {
  await env.DB.prepare('DELETE FROM idempotency_keys WHERE expires_at <= ?').bind(now()).run();
}
