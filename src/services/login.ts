/**
 * Signed sign-in links for templates: {{ login_url "/path" }} renders
 *   <login_base_url>?u=<user id>&to=<path>&e=<unix expiry>&s=<signature>
 * where s = base64url(HMAC-SHA256(secret, `${u}|${to}|${e}`)) and the HMAC key is the secret's UTF-8 bytes.
 * u is the app's own user id (the contact's user.id), so the app can sign that user in without a lookup.
 * Previews and test sends get a fake signature, so they never sign anyone in.
 */
import type { Env, Product } from '../env';
import { loginLinks, type LoginLink, type RenderOptions } from '../lib/render';
import { b64url, decrypt, encrypt, hmac, HttpError, now } from '../lib/util';

export const FAKE_SIGNATURE = 'preview-not-a-real-signature';
const FAKE_BASE = 'https://login-url-not-set.invalid/';

export async function loginSecretInfo(env: Env, productId: string) {
  const row = await env.DB.prepare('SELECT created_at FROM product_secrets WHERE product_id = ?').bind(productId).first<{ created_at: number }>();
  return { set: !!row, created_at: row?.created_at ?? null };
}

async function getLoginSecret(env: Env, productId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT login_secret_enc FROM product_secrets WHERE product_id = ?').bind(productId).first<string>('login_secret_enc');
  return row ? decrypt(env.APP_SECRET, row) : null;
}

/** Creates or replaces the signing secret. Returned once; Mailroom keeps only an encrypted copy. */
export async function rotateLoginSecret(env: Env, product: Product) {
  const secret = `mrsig_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const t = now();
  await env.DB.prepare(
    'INSERT INTO product_secrets (product_id, login_secret_enc, created_at) VALUES (?,?,?) ON CONFLICT(product_id) DO UPDATE SET login_secret_enc=excluded.login_secret_enc, created_at=excluded.created_at',
  )
    .bind(product.id, await encrypt(env.APP_SECRET, secret), t)
    .run();
  return {
    secret,
    created_at: t,
    note: 'Shown once. Store it in the app (e.g. MAILROOM_LOGIN_SECRET) and verify s = base64url(HMAC-SHA256(secret, `${u}|${to}|${e}`)). Links already sent with the previous secret stop verifying once the app switches.',
  };
}

export const signLogin = (secret: string, u: string, to: string, e: number) => hmac(secret, `${u}|${to}|${e}`);

function buildUrl(base: string, u: string, to: string, e: number, s: string) {
  const url = new URL(base);
  url.searchParams.set('u', u);
  url.searchParams.set('to', to);
  url.searchParams.set('e', String(e));
  url.searchParams.set('s', s);
  return url.toString();
}

const expiry = (days: number) => Math.floor(now() / 1000 + days * 86400);
const linkKey = (l: LoginLink) => `${l.days}|${l.path}`;

/** Templates that use login_url can only be saved once the product can sign links. */
export async function assertLoginReady(env: Env, product: Product, parts: (string | null | undefined)[], where: string) {
  if (!loginLinks(...parts).length) return;
  const missing = [
    !product.login_base_url && 'a login base URL (login_base_url)',
    !(await loginSecretInfo(env, product.id)).set && 'a signing secret',
  ].filter(Boolean);
  if (missing.length)
    throw new HttpError(400, `${where} uses {{ login_url }}, but the product has no ${missing.join(' or ')} yet. Set login_base_url (PATCH /v1/product) and create the secret (POST /v1/product/login-secret) first.`, 'login_not_configured');
}

/**
 * RenderOptions for one recipient. Real mode signs with the product's secret and needs the app's user id;
 * fake mode (previews, test sends) fills in a fake signature so the link can't sign anyone in.
 */
export async function loginRenderOptions(
  env: Env,
  product: Product,
  parts: (string | null | undefined)[],
  userId: string | null | undefined,
  mode: 'real' | 'fake',
): Promise<RenderOptions> {
  const links = loginLinks(...parts);
  if (!links.length) return {};
  const urls = new Map<string, string>();
  if (mode === 'fake') {
    const u = userId || 'preview-user';
    for (const l of links) urls.set(linkKey(l), buildUrl(product.login_base_url || FAKE_BASE, u, l.path, expiry(l.days), FAKE_SIGNATURE));
  } else {
    const secret = await getLoginSecret(env, product.id);
    if (!product.login_base_url || !secret)
      throw new HttpError(400, 'This template uses {{ login_url }} but the product has no login base URL or signing secret.', 'login_not_configured');
    if (!userId) throw new HttpError(400, '{{ login_url }} needs the recipient\'s user id: pass `user: { id, email }`.', 'login_user_required');
    for (const l of links) {
      const e = expiry(l.days);
      urls.set(linkKey(l), buildUrl(product.login_base_url, userId, l.path, e, await signLogin(secret, userId, l.path, e)));
    }
  }
  return { loginUrl: (l) => urls.get(linkKey(l))! };
}
