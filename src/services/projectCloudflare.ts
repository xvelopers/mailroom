import type { Env, Product } from '../env';
import { cloudflareId, getZone, listProjectZones, type CloudflareZone } from '../lib/cloudflare';
import { b64url, HttpError, now, randomString, sha256 } from '../lib/util';

const SCOPES = 'zone.read dns.write zone-settings.write email-routing-rule.write offline_access';
const OAUTH = 'https://dash.cloudflare.com/oauth2';
const STATE_LIFETIME = 10 * 60_000;

interface Connection {
  product_id: string;
  credential_type: 'oauth' | 'legacy';
  status: 'connected' | 'select_zone' | 'reconnect' | 'disconnected';
  connection_id: string;
  encrypted_tokens: string | null;
  token_expires_at: number | null;
  account_id: string | null;
  account_name: string | null;
  zone_id: string | null;
  zone_name: string | null;
  verified_at: number | null;
}

export type CloudflareStatus = Pick<Connection,
  'credential_type' | 'status' | 'account_id' | 'account_name' | 'zone_id' | 'zone_name' | 'verified_at'>;

interface Tokens {
  access: string;
  refresh: string;
  expires: number;
}

const readConnection = (env: Env, id: string) =>
  env.DB.prepare('SELECT * FROM project_cloudflare_connections WHERE product_id = ?').bind(id).first<Connection>();

const readStatus = (env: Env, id: string) =>
  env.DB.prepare(
    'SELECT credential_type, status, account_id, account_name, zone_id, zone_name, verified_at FROM project_cloudflare_connections WHERE product_id = ?',
  ).bind(id).first<CloudflareStatus>();

/**
 * A project with no Cloudflare connection yet whose domain is a zone in Mailroom's own Cloudflare account
 * (the shared CLOUDFLARE_API_TOKEN can see it) is connected to that account automatically. Only a project
 * whose domain lives somewhere else needs "Set up Cloudflare". An existing connection, including one
 * someone disconnected on purpose, is never touched.
 */
export async function connectSharedCloudflare(env: Env, product: Product): Promise<boolean> {
  if (!env.CLOUDFLARE_API_TOKEN || !env.INBOX_ACCOUNT_ID) return false;
  if (await env.DB.prepare('SELECT 1 FROM project_cloudflare_connections WHERE product_id = ?').bind(product.id).first()) return false;
  const zones = await listProjectZones(env.CLOUDFLARE_API_TOKEN, product.domain)
    .then((visible) => visible.filter((zone) => zone.account.id === env.INBOX_ACCOUNT_ID))
    .catch(() => []);
  if (zones.length !== 1) return false;
  const [zone] = zones;
  const timestamp = now();
  const { meta } = await env.DB.prepare(
    `INSERT OR IGNORE INTO project_cloudflare_connections
       (product_id, credential_type, status, connection_id, encrypted_tokens, token_expires_at,
        account_id, account_name, zone_id, zone_name, created_at, updated_at, verified_at)
     SELECT id, 'legacy', 'connected', ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?
     FROM products WHERE id = ? AND domain = ?`,
  ).bind(randomString(32), zone.account.id, zone.account.name ?? null, zone.id, zone.name, timestamp, timestamp, timestamp, product.id, zone.name).run();
  return meta.changes > 0;
}

export async function cloudflareStatus(env: Env, product: Product) {
  const status = await readStatus(env, product.id);
  if (status || !(await connectSharedCloudflare(env, product))) return status;
  return readStatus(env, product.id);
}

export const cloudflareOAuthConfigured = (env: Env) =>
  !!(env.CLOUDFLARE_CLIENT_ID && env.CLOUDFLARE_CONNECTION_KEY);

function requireOAuth(env: Env) {
  if (!cloudflareOAuthConfigured(env)) {
    throw new HttpError(503, 'Mailroom’s Cloudflare OAuth client has not been configured. Ask your Mailroom administrator to configure it.', 'cf_not_configured');
  }
}

const bytes = (value: string) => new TextEncoder().encode(value);
const base64 = (value: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(value)));
const unbase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const aad = (productId: string, connectionId: string) => bytes(`mailroom:cloudflare:v1:${productId}:${connectionId}`);

async function encryptionKey(env: Env) {
  requireOAuth(env);
  try {
    const raw = unbase64(env.CLOUDFLARE_CONNECTION_KEY!);
    if (raw.length !== 32) throw new Error();
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } catch {
    throw new HttpError(503, 'Mailroom’s Cloudflare credential encryption key is invalid.', 'cf_encryption');
  }
}

async function encrypt(env: Env, productId: string, connectionId: string, tokens: Tokens) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(productId, connectionId) },
    await encryptionKey(env), bytes(JSON.stringify(tokens)));
  return `${base64(iv)}.${base64(encrypted)}`;
}

async function decrypt(env: Env, row: Connection): Promise<Tokens> {
  const key = await encryptionKey(env);
  try {
    const [iv, token] = row.encrypted_tokens!.split('.');
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unbase64(iv), additionalData: aad(row.product_id, row.connection_id) }, key, unbase64(token),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new HttpError(409, 'Reconnect Cloudflare in Project settings to restore this project’s credentials.', 'cf_reconnect');
  }
}

/** Serialize credential rotation, zone changes and DNS writes for one project. */
export async function withCloudflareOperation<T>(env: Env, productId: string, run: () => Promise<T>): Promise<T> {
  const id = randomString(32);
  const acquired = await env.DB.prepare(
    `INSERT INTO project_cloudflare_operations (product_id, operation_id, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(product_id) DO UPDATE SET operation_id = excluded.operation_id, expires_at = excluded.expires_at
     WHERE project_cloudflare_operations.expires_at < ? RETURNING operation_id`,
  ).bind(productId, id, now() + 10 * 60_000, now()).first<string>('operation_id');
  if (!acquired) throw new HttpError(409, 'A Cloudflare operation is already in progress for this project. Try again shortly.', 'cf_busy');
  try {
    return await run();
  } finally {
    await env.DB.prepare('DELETE FROM project_cloudflare_operations WHERE product_id = ? AND operation_id = ?')
      .bind(productId, id).run();
  }
}

function noZone(product: Product) {
  return new HttpError(403, `The connected Cloudflare account can’t access ${product.domain}. Reconnect in Project settings and authorize the account that owns this zone.`, 'cf_zone_access');
}

// Use a single registered redirect URI for all projects. The state record determines the project.
export const cloudflareCallbackUrl = (env: Env) => new URL('/cloudflare/callback', env.APP_URL).href;

async function exchange(env: Env, fields: Record<string, string>, oldRefresh?: string): Promise<Tokens> {
  requireOAuth(env);
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (env.CLOUDFLARE_CLIENT_SECRET) {
    headers.authorization = `Basic ${btoa(`${encodeURIComponent(env.CLOUDFLARE_CLIENT_ID!)}:${encodeURIComponent(env.CLOUDFLARE_CLIENT_SECRET)}`)}`;
  } else {
    fields.client_id = env.CLOUDFLARE_CLIENT_ID!;
  }
  const response = await fetch(`${OAUTH}/token`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers,
    body: new URLSearchParams(fields),
  }).catch(() => null);
  const data = await response?.json<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: string }>().catch(() => null);
  if (data?.error === 'invalid_grant') {
    throw new HttpError(409, 'Cloudflare authorization expired or was revoked. Reconnect in Project settings.', 'cf_reconnect');
  }
  const refresh = data?.refresh_token || oldRefresh;
  if (!response?.ok || !data?.access_token || !refresh || !Number.isFinite(data.expires_in) || data.expires_in! <= 0) {
    throw new HttpError(502, 'Cloudflare authorization could not be completed. Try connecting again in Project settings.', 'cf_oauth_failed');
  }
  return { access: data.access_token, refresh, expires: now() + data.expires_in! * 1000 };
}

async function accessToken(env: Env, row: Connection): Promise<string> {
  if (row.credential_type === 'legacy' && env.CLOUDFLARE_API_TOKEN) return env.CLOUDFLARE_API_TOKEN;
  if (!row.encrypted_tokens || row.status === 'disconnected') {
    throw new HttpError(409, 'Connect Cloudflare in Project settings to manage this domain.', 'cf_connect');
  }
  const tokens = await decrypt(env, row);
  if (tokens.expires > now() + 60_000) return tokens.access;
  try {
    const next = await exchange(env, { grant_type: 'refresh_token', refresh_token: tokens.refresh }, tokens.refresh);
    await env.DB.prepare(
      'UPDATE project_cloudflare_connections SET encrypted_tokens = ?, token_expires_at = ?, updated_at = ? WHERE product_id = ? AND connection_id = ?',
    ).bind(await encrypt(env, row.product_id, row.connection_id, next), next.expires, now(), row.product_id, row.connection_id).run();
    return next.access;
  } catch (error) {
    if (error instanceof HttpError && error.code === 'cf_reconnect') await markReconnect(env, row);
    throw error;
  }
}

const markReconnect = (env: Env, row: Connection) =>
  env.DB.prepare("UPDATE project_cloudflare_connections SET status = 'reconnect', updated_at = ? WHERE product_id = ? AND connection_id = ?")
    .bind(now(), row.product_id, row.connection_id).run();

export async function startCloudflareOAuth(env: Env, product: Product, sessionHash: string) {
  requireOAuth(env);
  const state = randomString(48);
  const verifier = randomString(64);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', bytes(verifier)));
  await withCloudflareOperation(env, product.id, async () => {
    await env.DB.prepare(
      `INSERT INTO project_cloudflare_oauth (product_id, state_hash, session_hash, verifier, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(product_id) DO UPDATE SET state_hash = excluded.state_hash, session_hash = excluded.session_hash,
       verifier = excluded.verifier, expires_at = excluded.expires_at`,
    ).bind(product.id, await sha256(state), sessionHash, verifier, now() + STATE_LIFETIME).run();
  });
  return `${OAUTH}/auth?${new URLSearchParams({
    client_id: env.CLOUDFLARE_CLIENT_ID!, redirect_uri: cloudflareCallbackUrl(env), response_type: 'code',
    state, scope: SCOPES, code_challenge: challenge, code_challenge_method: 'S256',
  })}`;
}

export async function cloudflareOAuthProject(env: Env, state: string, sessionHash: string) {
  if (!/^[a-zA-Z0-9]{48}$/.test(state)) return null;
  return env.DB.prepare(
    'SELECT product_id FROM project_cloudflare_oauth WHERE state_hash = ? AND session_hash = ? AND expires_at > ?',
  ).bind(await sha256(state), sessionHash, now()).first<string>('product_id');
}

export async function finishCloudflareOAuth(env: Env, product: Product, sessionHash: string, state: string, code?: string) {
  return withCloudflareOperation(env, product.id, async () => {
    const verifier = await env.DB.prepare(
      'DELETE FROM project_cloudflare_oauth WHERE product_id = ? AND state_hash = ? AND session_hash = ? AND expires_at > ? RETURNING verifier',
    ).bind(product.id, await sha256(state), sessionHash, now()).first<string>('verifier');
    if (!verifier || !code) throw new HttpError(400, 'Cloudflare authorization was cancelled or expired. Start again in Project settings.', 'cf_oauth_state');
    const tokens = await exchange(env, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: cloudflareCallbackUrl(env) });
    const zones = await listProjectZones(tokens.access, product.domain);
    if (!zones.length) throw noZone(product);
    const old = await readConnection(env, product.id);
    const saved = zones.find((zone) => zone.id === old?.zone_id && zone.account.id === old?.account_id);
    const account = saved?.account ?? (zones.every((zone) => zone.account.id === zones[0].account.id) ? zones[0].account : null);
    const id = randomString(32);
    const timestamp = now();
    await env.DB.prepare(
      `INSERT INTO project_cloudflare_connections
         (product_id, credential_type, status, connection_id, encrypted_tokens, token_expires_at,
          account_id, account_name, zone_id, zone_name, created_at, updated_at, verified_at)
       VALUES (?, 'oauth', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(product_id) DO UPDATE SET credential_type = excluded.credential_type, status = excluded.status,
         connection_id = excluded.connection_id, encrypted_tokens = excluded.encrypted_tokens, token_expires_at = excluded.token_expires_at,
         account_id = excluded.account_id, account_name = excluded.account_name, zone_id = excluded.zone_id,
         zone_name = excluded.zone_name, updated_at = excluded.updated_at, verified_at = excluded.verified_at`,
    ).bind(product.id, saved ? 'connected' : 'select_zone', id, await encrypt(env, product.id, id, tokens), tokens.expires,
      account?.id ?? null, account?.name ?? null, saved?.id ?? null, saved?.name ?? null, timestamp, timestamp,
      saved ? timestamp : null).run();
  });
}

/** Call under the project operation lock, including operations that may refresh the OAuth token. */
export async function verifiedProjectZone(env: Env, product: Product, required = true) {
  await connectSharedCloudflare(env, product);
  const row = await readConnection(env, product.id);
  if (!row || row.status === 'disconnected' || !row.zone_id || !row.account_id) {
    if (!required) return null;
    throw new HttpError(409, 'Connect Cloudflare and select this domain’s zone in Project settings.', 'cf_connect');
  }
  if (!cloudflareId(row.zone_id) || row.zone_name !== product.domain) throw noZone(product);
  const token = await accessToken(env, row);
  try {
    const zone = await getZone(token, row.zone_id);
    if (zone.id !== row.zone_id || zone.name !== product.domain || zone.account.id !== row.account_id) throw noZone(product);
    await env.DB.prepare(
      "UPDATE project_cloudflare_connections SET status = 'connected', account_name = ?, verified_at = ? WHERE product_id = ? AND connection_id = ?",
    ).bind(zone.account.name, now(), product.id, row.connection_id).run();
    return { token, zone, connectionId: row.connection_id };
  } catch (error) {
    if (error instanceof HttpError && ['cf_access', 'cf_zone_access'].includes(error.code)) {
      await markReconnect(env, row);
      throw noZone(product);
    }
    throw error;
  }
}

export async function cloudflareZoneChoices(env: Env, product: Product): Promise<CloudflareZone[]> {
  return withCloudflareOperation(env, product.id, async () => {
    const row = await readConnection(env, product.id);
    if (!row || row.status === 'disconnected' || row.status === 'reconnect') return [];
    if (row.credential_type === 'legacy') {
      const current = await verifiedProjectZone(env, product);
      return current ? [current.zone] : [];
    }
    const current = row.zone_id ? await verifiedProjectZone(env, product) : null;
    const token = current?.token ?? await accessToken(env, row);
    const zones = await listProjectZones(token, product.domain);
    if (!zones.length) {
      await markReconnect(env, row);
      throw noZone(product);
    }
    return zones;
  });
}

export async function saveCloudflareZone(env: Env, product: Product, id: string) {
  return withCloudflareOperation(env, product.id, async () => {
    const row = await readConnection(env, product.id);
    if (!row || row.status === 'disconnected' || !cloudflareId(id) || (row.credential_type === 'legacy' && row.zone_id !== id)) {
      throw noZone(product);
    }
    const token = await accessToken(env, row);
    const allowed = await listProjectZones(token, product.domain);
    const choice = allowed.find((zone) => zone.id === id);
    if (!choice) throw noZone(product);
    const zone = await getZone(token, id);
    if (zone.id !== id || zone.name !== product.domain || zone.account.id !== choice.account.id) throw noZone(product);
    const timestamp = now();
    await env.DB.prepare(
      `UPDATE project_cloudflare_connections SET status = 'connected', account_id = ?, account_name = ?, zone_id = ?,
        zone_name = ?, updated_at = ?, verified_at = ? WHERE product_id = ? AND connection_id = ?`,
    ).bind(zone.account.id, zone.account.name, zone.id, zone.name, timestamp, timestamp, product.id, row.connection_id).run();
  });
}

export async function disconnectCloudflare(env: Env, product: Product) {
  return withCloudflareOperation(env, product.id, async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM project_cloudflare_oauth WHERE product_id = ?').bind(product.id),
      env.DB.prepare(
        `UPDATE project_cloudflare_connections SET status = 'disconnected', encrypted_tokens = NULL, token_expires_at = NULL,
         account_id = NULL, account_name = NULL, zone_id = NULL, zone_name = NULL, verified_at = NULL, updated_at = ?
         WHERE product_id = ?`,
      ).bind(now(), product.id),
    ]);
  });
}
