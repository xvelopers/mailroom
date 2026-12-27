import type { Env, Identity, Product, Stream } from '../env';
import { STREAMS } from '../env';
import {
  AwsError,
  sesSetConfigSetSuppression,
  sesEnsureConfigSet,
  sesEnsureIdentity,
  sesEnsureSnsDestination,
  sesGetAccount,
  sesGetIdentity,
  sesSetIdentityConfigSet,
  sesSetMailFrom,
  snsAllowSes,
  snsCreateTopic,
  snsSubscribeHttps,
} from '../lib/aws';
import { pushRecords, type DnsRecord, type PushResult } from '../lib/cloudflare';
import { verifiedProjectZone, withCloudflareOperation } from './projectCloudflare';
import { loginLinks } from '../lib/render';
import { assertKey, HttpError, hmac, isEmail, newId, now, parseJson, randomString, sha256 } from '../lib/util';
import { cleanDomain } from '../lib/domain';
export { cleanDomain } from '../lib/domain';

export const getProduct = (env: Env, slug: string) => env.DB.prepare('SELECT * FROM products WHERE slug = ?').bind(slug).first<Product>();
export const getProductById = (env: Env, id: string) => env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<Product>();

export async function requireProduct(env: Env, slug: string): Promise<Product> {
  const p = await getProduct(env, slug);
  if (!p) throw new HttpError(404, `Product "${slug}" not found`, 'not_found');
  return p;
}

export async function listProducts(env: Env) {
  return (await env.DB.prepare('SELECT * FROM products ORDER BY name').all<Product>()).results;
}

const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

function checkedDomain(input: string | undefined) {
  const domain = typeof input === 'string' ? cleanDomain(input) : '';
  if (!DOMAIN_RE.test(domain)) throw new HttpError(400, 'Enter a valid root domain, e.g. example.com.', 'invalid_domain');
  return domain;
}

function newIdentities(env: Env, product: Product) {
  return STREAMS.map((stream) => {
    const domain = senderDomain(product, stream);
    return env.DB.prepare(
      'INSERT INTO identities (id, product_id, stream, domain, mail_from_domain, created_at) VALUES (?,?,?,?,?,?)',
    ).bind(newId('idn'), product.id, stream, domain, `bounce.${domain}`, product.updated_at);
  });
}

/** Commit the project and both identities together. The identity constraint also covers concurrent claims. */
async function saveDomain(env: Env, product: Product, statements: D1PreparedStatement[]) {
  const conflict = () => new HttpError(409, 'Another project already uses this domain.', 'domain_in_use');
  if (await env.DB.prepare('SELECT 1 FROM products WHERE domain = ? AND id != ?').bind(product.domain, product.id).first()) {
    throw conflict();
  }
  try {
    await env.DB.batch([...statements, ...newIdentities(env, product)]);
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed: identities.domain')) throw conflict();
    throw error;
  }
}

export interface ProductInput {
  slug?: string;
  name?: string;
  domain?: string;
  default_locale?: string;
  from_name?: string;
  auth_from_local?: string;
  updates_from_local?: string;
  reply_to?: string | null;
  /** The app's page where signed-in users manage their emails. */
  preferences_url?: string | null;
  /** The app's endpoint that {{ login_url }} links point to (it checks the signature and signs the user in). */
  login_base_url?: string | null;
}

function checkUrl(u: string | null | undefined, field = 'preferences_url'): string | null {
  const v = u?.trim();
  if (!v) return null;
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw 0;
    return url.toString();
  } catch {
    throw new HttpError(400, `${field} must be a full https URL`, 'invalid_url');
  }
}

function checkLoginBase(u: string | null | undefined): string | null {
  const v = checkUrl(u, 'login_base_url');
  if (v && new URL(v).search) throw new HttpError(400, 'login_base_url must not have a query string: Mailroom adds u, to, e and s', 'invalid_url');
  return v;
}

/** Template keys whose variants use {{ login_url }}. */
export async function templatesUsingLogin(env: Env, productId: string): Promise<string[]> {
  const rows = (
    await env.DB.prepare('SELECT t.key, v.subject, v.html, v.text FROM templates t JOIN template_variants v ON v.template_id = t.id WHERE t.product_id = ?')
      .bind(productId)
      .all<{ key: string; subject: string; html: string | null; text: string | null }>()
  ).results;
  const keys = new Set<string>();
  for (const r of rows) {
    try {
      if (loginLinks(r.subject, r.html, r.text).length) keys.add(r.key);
    } catch {
      /* a template saved before stricter checks: not our concern here */
    }
  }
  return [...keys].sort();
}

export async function createProduct(env: Env, input: ProductInput): Promise<Product> {
  const slug = assertKey(input.slug, 'slug').toLowerCase();
  const domain = checkedDomain(input.domain);
  if (!input.name?.trim()) throw new HttpError(400, 'name is required', 'invalid_name');
  if (await getProduct(env, slug)) throw new HttpError(409, `Product "${slug}" already exists`, 'exists');
  // Uploaded logos use the slug, so don't reuse it until the old files are gone.
  if (await getSetting(env, cleanupKey(slug))) throw new HttpError(409, 'Files for this project are still being deleted. Try again shortly.', 'cleanup_pending');
  const t = now();
  const p: Product = {
    id: newId('prd'),
    slug,
    name: input.name.trim(),
    domain,
    default_locale: input.default_locale?.trim() || 'en',
    from_name: input.from_name?.trim() || input.name.trim(),
    auth_from_local: input.auth_from_local?.trim() || 'no-reply',
    updates_from_local: input.updates_from_local?.trim() || 'hello',
    reply_to: input.reply_to?.trim() || null,
    preferences_url: checkUrl(input.preferences_url),
    login_base_url: checkLoginBase(input.login_base_url),
    created_at: t,
    updated_at: t,
  };
  if (p.reply_to && !isEmail(p.reply_to)) throw new HttpError(400, 'reply_to must be an email', 'invalid_reply_to');
  const insert = env.DB.prepare(
    `INSERT INTO products (id, slug, name, domain, default_locale, from_name, auth_from_local, updates_from_local, reply_to, preferences_url, login_base_url, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).bind(p.id, p.slug, p.name, p.domain, p.default_locale, p.from_name, p.auth_from_local, p.updates_from_local, p.reply_to, p.preferences_url, p.login_base_url, t, t);
  await saveDomain(env, p, [insert]);
  return p;
}

export async function updateProduct(env: Env, product: Product, input: ProductInput): Promise<Product> {
  const next: Product = {
    ...product,
    domain: input.domain === undefined ? product.domain : checkedDomain(input.domain),
    updated_at: now(),
    name: input.name?.trim() || product.name,
    default_locale: input.default_locale?.trim() || product.default_locale,
    from_name: input.from_name?.trim() || product.from_name,
    auth_from_local: input.auth_from_local?.trim() || product.auth_from_local,
    updates_from_local: input.updates_from_local?.trim() || product.updates_from_local,
    reply_to: input.reply_to === undefined ? product.reply_to : input.reply_to?.trim() || null,
    preferences_url: input.preferences_url === undefined ? product.preferences_url : checkUrl(input.preferences_url),
    login_base_url: input.login_base_url === undefined ? product.login_base_url : checkLoginBase(input.login_base_url),
  };
  if (next.reply_to && !isEmail(next.reply_to)) throw new HttpError(400, 'reply_to must be an email', 'invalid_reply_to');
  if (product.login_base_url && !next.login_base_url) {
    const using = await templatesUsingLogin(env, product.id);
    if (using.length) throw new HttpError(409, `login_base_url is used by {{ login_url }} in: ${using.join(', ')}. Remove it from those templates first.`, 'in_use');
  }
  const update = env.DB.prepare(
    `UPDATE products SET name=?, default_locale=?, from_name=?, auth_from_local=?, updates_from_local=?, reply_to=?, preferences_url=?, login_base_url=?, updated_at=? WHERE id=?`,
  ).bind(next.name, next.default_locale, next.from_name, next.auth_from_local, next.updates_from_local, next.reply_to, next.preferences_url, next.login_base_url, next.updated_at, product.id);
  if (next.domain === product.domain) {
    await update.run();
  } else {
    await withCloudflareOperation(env, product.id, async () => {
      await checkCurrentDomain(env, product);
      // Fresh IDs prevent an in-flight SES refresh from verifying the replacement identities.
      // Keep local mailbox names and message history, but require a new routing setup.
      await saveDomain(env, next, [
        update,
        env.DB.prepare('UPDATE products SET domain = ? WHERE id = ?').bind(next.domain, product.id),
        env.DB.prepare('DELETE FROM identities WHERE product_id = ?').bind(product.id),
        env.DB.prepare('DELETE FROM project_cloudflare_oauth WHERE product_id = ?').bind(product.id),
        env.DB.prepare('DELETE FROM project_cloudflare_connections WHERE product_id = ?').bind(product.id),
        env.DB.prepare('DELETE FROM project_inbox_relays WHERE product_id = ?').bind(product.id),
        env.DB.prepare('DELETE FROM inbox_domains WHERE product_id = ?').bind(product.id),
      ]);
    });
  }
  return next;
}

async function checkCurrentDomain(env: Env, product: Product) {
  if ((await getProductById(env, product.id))?.domain !== product.domain) {
    throw new HttpError(409, 'The project domain changed. Refresh and try again.', 'domain_changed');
  }
}

const CLEANUP_PREFIX = 'project-cleanup:';
const cleanupKey = (slug: string) => CLEANUP_PREFIX + slug;

export async function deleteProduct(env: Env, product: Product) {
  const key = cleanupKey(product.slug);
  await withCloudflareOperation(env, product.id, async () => {
    await checkCurrentDomain(env, product);
    // All project tables cascade except suppressions. Keep global bounces and platform keys.
    await env.DB.batch([
      env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').bind(key, product.id),
      env.DB.prepare('DELETE FROM suppressions WHERE product_id = ?').bind(product.id),
      env.DB.prepare('DELETE FROM products WHERE id = ?').bind(product.id),
    ]);
  });
  try {
    await removeProjectFiles(env, key, product.id);
    return { cleanupPending: false };
  } catch (error) {
    console.error('Project file cleanup will retry', product.id, error);
    return { cleanupPending: true };
  }
}

async function removeProjectFiles(env: Env, key: string, id: string) {
  const slug = key.slice(CLEANUP_PREFIX.length);
  for (const [bucket, prefix] of [[env.INBOX, `${id}/`], [env.BRAND_ASSETS, `projects/${slug}/sender-logos/`]] as const) {
    // Restart at the first page after each delete so retries need no cursor.
    while (true) {
      const page = await bucket.list({ prefix, limit: 1000 });
      if (!page.objects.length) break;
      if (await getSetting(env, key) !== id) return;
      await bucket.delete(page.objects.map((object) => object.key));
      if (!page.truncated) break;
    }
  }
  await env.DB.prepare('DELETE FROM settings WHERE key = ? AND value = ?').bind(key, id).run();
}

/** R2 is outside D1's transaction. Resume interrupted deletes on the existing minute tick. */
export async function retryProjectCleanup(env: Env) {
  const job = await env.DB.prepare('SELECT key, value FROM settings WHERE key GLOB ? ORDER BY random() LIMIT 1')
    .bind(CLEANUP_PREFIX + '*')
    .first<{ key: string; value: string }>();
  if (job) await removeProjectFiles(env, job.key, job.value);
}

export async function listIdentities(env: Env, productId: string) {
  return (await env.DB.prepare('SELECT * FROM identities WHERE product_id = ? ORDER BY stream').bind(productId).all<Identity>()).results;
}

/** Sender for a stream; a template can override the name and the part before the @. */
export function fromAddress(p: Product, stream: Stream, override?: { from_name?: string | null; from_local?: string | null }) {
  const local = override?.from_local || (stream === 'auth' ? p.auth_from_local : p.updates_from_local);
  const name = (override?.from_name || p.from_name).replace(/["<>]/g, '');
  const email = `${local}@${senderDomain(p, stream)}`;
  return { email, header: `${name} <${email}>` };
}

export const senderDomain = (product: Product, stream: Stream) => `${stream}.${product.domain}`;

function recordsFor(env: Env, identity: Identity, rootDomain: string, tokens: string[]): DnsRecord[] {
  const recs: DnsRecord[] = tokens.map((t) => ({
    type: 'CNAME',
    name: `${t}._domainkey.${identity.domain}`,
    value: `${t}.dkim.amazonses.com`,
    purpose: `DKIM for ${identity.domain}`,
  }));
  recs.push(
    {
      type: 'MX',
      name: identity.mail_from_domain,
      value: `feedback-smtp.${env.AWS_REGION}.amazonses.com`,
      priority: 10,
      purpose: `Bounce handling (MAIL FROM) for ${identity.domain}`,
    },
    {
      type: 'TXT',
      name: identity.mail_from_domain,
      value: 'v=spf1 include:amazonses.com ~all',
      purpose: `SPF for ${identity.mail_from_domain}`,
    },
    {
      type: 'TXT',
      name: `_dmarc.${rootDomain}`,
      value: 'v=DMARC1; p=none;',
      purpose: `DMARC for ${rootDomain} (only added if you have none)`,
      createOnlyIfMissing: true,
    },
  );
  return recs;
}

/** Create (or re-read) both SES identities for a product and store the DNS records they need. */
export async function provisionDomain(env: Env, product: Product) {
  const identities = await listIdentities(env, product.id);
  if (identities.some((identity) => identity.domain !== senderDomain(product, identity.stream))) {
    throw new HttpError(409, 'The project domain changed. Refresh and try again.', 'domain_changed');
  }
  for (const idn of identities) {
    try {
      const ses = await sesEnsureIdentity(env, idn.domain);
      if (ses.MailFromAttributes?.MailFromDomain !== idn.mail_from_domain) await sesSetMailFrom(env, idn.domain, idn.mail_from_domain);
      if (env.SES_CONFIGURATION_SET && ses.ConfigurationSetName !== env.SES_CONFIGURATION_SET) {
        await sesSetIdentityConfigSet(env, idn.domain, env.SES_CONFIGURATION_SET).catch(() => {});
      }
      const records = recordsFor(env, idn, product.domain, ses.DkimAttributes?.Tokens || []);
      await env.DB.prepare('UPDATE identities SET dns_records=?, last_error=NULL WHERE id=?').bind(JSON.stringify(records), idn.id).run();
    } catch (e) {
      await env.DB.prepare('UPDATE identities SET last_error=? WHERE id=?').bind((e as Error).message, idn.id).run();
      throw e;
    }
  }
  return refreshDomainStatus(env, product);
}

export async function refreshDomainStatus(env: Env, product: Product) {
  const identities = await listIdentities(env, product.id);
  for (const idn of identities) {
    try {
      const s = await sesGetIdentity(env, idn.domain);
      await env.DB.prepare('UPDATE identities SET verified=?, dkim_status=?, mail_from_status=?, last_checked_at=?, last_error=NULL WHERE id=?')
        .bind(
          s.VerifiedForSendingStatus ? 1 : 0,
          s.DkimAttributes?.Status || null,
          s.MailFromAttributes?.MailFromDomainStatus || null,
          now(),
          idn.id,
        )
        .run();
    } catch (e) {
      const msg = e instanceof AwsError && e.status === 404 ? 'Not created in SES yet' : (e as Error).message;
      await env.DB.prepare('UPDATE identities SET verified=0, last_checked_at=?, last_error=? WHERE id=?').bind(now(), msg, idn.id).run();
    }
  }
  return listIdentities(env, product.id);
}

/**
 * Everything after adding a product, in one go: create both SES identities, then write the DNS records
 * into Cloudflare if the domain's zone is in this account. zone = null means the records must be added
 * by hand at the domain's DNS provider (the product page and setup links show them).
 */
export async function setUpDomain(env: Env, product: Product): Promise<{ zone: string | null; results: PushResult[]; error?: string }> {
  try {
    await provisionDomain(env, product);
  } catch (e) {
    return { zone: null, results: [], error: `SES: ${(e as Error).message}` };
  }
  let out: { zone: string | null; results: PushResult[]; error?: string };
  try {
    out = await pushDnsToCloudflare(env, product);
  } catch (e) {
    out = { zone: null, results: [], error: `Cloudflare: ${(e as Error).message}` };
  }
  await refreshDomainStatus(env, product).catch(() => {});
  return out;
}

export async function pushDnsToCloudflare(env: Env, product: Product): Promise<{ zone: string | null; results: PushResult[] }> {
  const identities = await listIdentities(env, product.id);
  const seen = new Set<string>();
  const records: DnsRecord[] = [];
  for (const idn of identities) {
    for (const r of parseJson<DnsRecord[]>(idn.dns_records, [])) {
      const k = `${r.type}|${r.name}|${r.value}`;
      if (!seen.has(k)) seen.add(k), records.push(r);
    }
  }
  if (!records.length) throw new HttpError(400, 'No DNS records yet. Provision the domain in SES first.', 'not_provisioned');
  return withCloudflareOperation(env, product.id, async () => {
    const connection = await verifiedProjectZone(env, product, false);
    if (!connection) return { zone: null, results: [] };
    const { token, zone } = connection;
    const results = await pushRecords(token, zone.id, records.filter((record) => record.name.endsWith(`.${zone.name}`)));
    await env.DB.prepare('UPDATE identities SET dns_pushed_at=? WHERE product_id=?').bind(now(), product.id).run();
    return { zone: zone.name, results };
  });
}

/** Domains whose identity isn't verified yet: re-check a few per cron tick. */
export async function refreshPendingIdentities(env: Env) {
  const rows = (
    await env.DB.prepare(
      `SELECT DISTINCT p.* FROM products p JOIN identities i ON i.product_id = p.id
       WHERE i.verified = 0 AND i.dns_records != '[]' AND (i.last_checked_at IS NULL OR i.last_checked_at < ?) LIMIT 5`,
    )
      .bind(now() - 5 * 60_000)
      .all<Product>()
  ).results;
  for (const p of rows) await refreshDomainStatus(env, p).catch(() => {});
}

// ---------- API keys ----------

export type KeyScope = 'full' | 'send' | 'read' | 'test';

export async function createApiKey(env: Env, productId: string | null, name: string, scope: KeyScope = 'full') {
  if (!['full','send','read','test'].includes(scope) || (!productId && scope !== 'full')) throw new HttpError(400,'Invalid key scope');
  const secret = `mr_${!productId ? 'admin' : scope === 'test' ? 'test' : 'live'}_${randomString(32)}`;
  const id = newId('key');
  await env.DB.prepare('INSERT INTO api_keys (id, product_id, name, prefix, key_hash, created_at, scope) VALUES (?,?,?,?,?,?,?)')
    .bind(id, productId, name || 'API key', secret.slice(0, 14), await sha256(secret), now(), scope)
    .run();
  return { id, key: secret, scope };
}

export async function listApiKeys(env: Env, productId: string | null) {
  const q = productId
    ? env.DB.prepare('SELECT id, name, scope, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE product_id = ? ORDER BY created_at DESC').bind(productId)
    : env.DB.prepare('SELECT id, name, scope, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE product_id IS NULL ORDER BY created_at DESC');
  return (await q.all<{ id: string; name: string; scope: KeyScope; prefix: string; created_at: number; last_used_at: number | null; revoked_at: number | null }>()).results;
}

export const revokeApiKey = (env: Env, id: string) => env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').bind(now(), id).run();

// ---------- One-time AWS setup: configuration set + SNS feedback loop ----------

export const getSetting = (env: Env, key: string) =>
  env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<string>('value');
export const setSetting = (env: Env, key: string, value: string) =>
  env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();

export const webhookPath = async (env: Env) => `/webhooks/ses/${(await hmac(env.APP_SECRET, 'ses-webhook')).slice(0, 32)}`;

export async function setupAws(env: Env) {
  const steps: string[] = [];
  await sesEnsureConfigSet(env, env.SES_CONFIGURATION_SET);
  steps.push(`SES configuration set "${env.SES_CONFIGURATION_SET}" ready`);
  await sesSetConfigSetSuppression(env, env.SES_CONFIGURATION_SET);
  steps.push('Hard bounces suppressed for Mailroom sends (account-wide settings untouched)');
  const topicArn = await snsCreateTopic(env, 'mailroom-ses-events');
  await snsAllowSes(env, topicArn);
  steps.push(`SNS topic ${topicArn} ready`);
  await sesEnsureSnsDestination(env, env.SES_CONFIGURATION_SET, topicArn);
  steps.push('SES events (delivery, bounce, complaint, ...) publish to SNS');
  const endpoint = `${env.APP_URL.replace(/\/$/, '')}${await webhookPath(env)}`;
  if (endpoint.startsWith('https://')) {
    await snsSubscribeHttps(env, topicArn, endpoint);
    steps.push(`SNS → ${env.APP_URL}/webhooks/ses/… subscribed (confirmation is automatic)`);
  } else {
    steps.push('Skipped SNS webhook subscription: APP_URL is not https (local dev)');
  }
  await setSetting(env, 'sns_topic_arn', topicArn);
  await setSetting(env, 'setup_at', String(now()));
  return steps;
}

export async function awsStatus(env: Env) {
  try {
    const acct = await sesGetAccount(env);
    return { ok: true as const, ...acct, setupAt: await getSetting(env, 'setup_at'), subscribedAt: await getSetting(env, 'sns_confirmed_at') };
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  }
}
