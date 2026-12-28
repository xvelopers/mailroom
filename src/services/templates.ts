import type { Env, Product, Stream, Template, TemplateVariant } from '../env';
import { checkSyntax, extractVariables, render, TemplateSyntaxError, type Data, type RenderOptions } from '../lib/render';
import { assertLoginReady } from './login';
import { createWithKey } from './resource-key';
import { assertKey, HttpError, newId, now, parseJson } from '../lib/util';

export interface VariantInput {
  locale?: string;
  variant?: string;
  subject?: string;
  html?: string | null;
  text?: string | null;
}

export interface TemplateInput {
  name?: string;
  stream?: Stream;
  topic?: string | null;
  description?: string | null;
  sample_data?: Data;
  /** Sender overrides; empty = the product's settings. */
  from_name?: string | null;
  /** Part before the @, e.g. "hello" → hello@updates.<domain>. */
  from_local?: string | null;
  reply_to?: string | null;
  /** The template's full set of variants: ones not listed are removed (unless replace_variants is false). */
  variants?: VariantInput[];
  /** Default true when variants are given. false = only add/update the listed ones and keep the rest. */
  replace_variants?: boolean;
}

export const getTemplate = (env: Env, productId: string, key: string) =>
  env.DB.prepare('SELECT * FROM templates WHERE product_id = ? AND key = ?').bind(productId, key).first<Template>();

export async function requireTemplate(env: Env, productId: string, key: string) {
  const t = await getTemplate(env, productId, key);
  if (!t) throw new HttpError(404, `Template "${key}" not found`, 'template_not_found');
  return t;
}

export const listVariants = async (env: Env, templateId: string) =>
  (await env.DB.prepare('SELECT * FROM template_variants WHERE template_id = ? ORDER BY locale, variant').bind(templateId).all<TemplateVariant>()).results;

export async function listTemplates(env: Env, productId: string) {
  const rows = (
    await env.DB.prepare(
      `SELECT t.*, (SELECT group_concat(locale || CASE WHEN variant != 'default' THEN ':' || variant ELSE '' END, ', ')
         FROM template_variants v WHERE v.template_id = t.id) AS variant_list
       FROM templates t WHERE product_id = ? ORDER BY stream, key`,
    )
      .bind(productId)
      .all<Template & { variant_list: string | null }>()
  ).results;
  return rows;
}

export async function serializeTemplate(env: Env, t: Template) {
  const variants = await listVariants(env, t.id);
  return {
    key: t.key,
    name: t.name,
    stream: t.stream,
    topic: t.topic,
    description: t.description,
    sample_data: parseJson(t.sample_data, {}),
    from_name: t.from_name,
    from_local: t.from_local,
    reply_to: t.reply_to,
    variables: extractVariables(...variants.flatMap((v) => [v.subject, v.html, v.text])),
    variants: variants.map((v) => ({ locale: v.locale, variant: v.variant, subject: v.subject, html: v.html, text: v.text, updated_at: v.updated_at })),
    updated_at: t.updated_at,
  };
}

function normalizeLocale(l: unknown, fallback: string): string {
  const s = typeof l === 'string' && l.trim() ? l.trim() : fallback;
  if (!/^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,8})*$/.test(s)) throw new HttpError(400, `Invalid locale "${s}"`, 'invalid_locale');
  return s.replace('_', '-');
}

export async function upsertTemplate(env: Env, product: Product, key: string, input: TemplateInput, options: { createOnly?: boolean; newTopicName?: string } = {}) {
  assertKey(key, 'template key');
  const replace = !!input.variants && input.replace_variants !== false;
  if (replace && !input.variants!.length) throw new HttpError(400, 'variants is empty: a template needs at least one. Pass replace_variants: false to keep the existing ones.', 'template_empty');
  // Validate every variant before writing anything, so a bad one leaves the template untouched.
  const keep = new Set((input.variants || []).map((v) => { const r = checkVariant(product, v); return `${r.locale}/${r.variant}`; }));
  for (const v of input.variants || []) await assertLoginReady(env, product, [v.subject, v.html, v.text], `Variant ${v.locale || product.default_locale}/${v.variant || 'default'}`);
  const existing = options.createOnly ? null : await getTemplate(env, product.id, key);
  const stream = input.stream ?? existing?.stream ?? 'updates';
  if (stream !== 'auth' && stream !== 'updates') throw new HttpError(400, 'stream must be "auth" or "updates"', 'invalid_stream');
  const topic = input.topic === undefined ? existing?.topic ?? null : input.topic || null;
  if (topic) assertKey(topic, 'topic');
  const pick = <K extends 'from_name' | 'from_local' | 'reply_to'>(k: K) =>
    input[k] === undefined ? existing?.[k] ?? null : (input[k] as string | null)?.trim() || null;
  const sender = { from_name: pick('from_name'), from_local: pick('from_local'), reply_to: pick('reply_to') };
  if (sender.from_local && !/^[a-z0-9][a-z0-9._+-]{0,63}$/i.test(sender.from_local)) throw new HttpError(400, 'from_local must be the part before the @, e.g. "hello"', 'invalid_sender');
  if (sender.reply_to && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender.reply_to)) throw new HttpError(400, 'reply_to must be an email', 'invalid_sender');
  const t = now();
  const id = existing?.id ?? newId('tpl');
  const writeTemplate = (topicKey: string | null) => existing
    ? env.DB.prepare('UPDATE templates SET name=?, stream=?, topic=?, description=?, sample_data=?, from_name=?, from_local=?, reply_to=?, updated_at=? WHERE id=?')
      .bind(
        input.name?.trim() || existing.name,
        stream,
        topicKey,
        input.description === undefined ? existing.description : input.description,
        input.sample_data ? JSON.stringify(input.sample_data) : existing.sample_data,
        sender.from_name,
        sender.from_local,
        sender.reply_to,
        t,
        existing.id,
      )
    : env.DB.prepare(
      'INSERT INTO templates (id, product_id, key, name, stream, topic, description, sample_data, from_name, from_local, reply_to, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
      .bind(id, product.id, key, input.name?.trim() || key, stream, topicKey, input.description ?? null, JSON.stringify(input.sample_data ?? {}), sender.from_name, sender.from_local, sender.reply_to, t, t);
  if (stream === 'updates' && options.newTopicName !== undefined) {
    const name = options.newTopicName.trim();
    // A competing template insert must roll back its topic before retrying.
    await createWithKey(env, { kind: 'topic', productId: product.id }, name, '', candidate =>
      env.DB.batch([topicInsert(env, product.id, candidate, name, null, true), writeTemplate(candidate)]));
  } else {
    await writeTemplate(stream === 'auth' ? null : topic).run();
    if (topic && stream === 'updates') await ensureTopic(env, product.id, topic);
  }
  const removed: string[] = [];
  if (input.variants) {
    for (const v of input.variants) await upsertVariant(env, product, id!, v);
    if (replace) {
      for (const old of await listVariants(env, id!)) {
        const k = `${old.locale}/${old.variant}`;
        if (keep.has(k)) continue;
        await env.DB.prepare('DELETE FROM template_variants WHERE id = ?').bind(old.id).run();
        removed.push(k);
      }
    }
  }
  return { ...(await serializeTemplate(env, (await getTemplate(env, product.id, key))!)), removed_variants: removed };
}

function checkVariant(product: Product, v: VariantInput) {
  const locale = normalizeLocale(v.locale, product.default_locale);
  const variant = v.variant?.trim() ? assertKey(v.variant.trim(), 'variant') : 'default';
  if (!v.subject?.trim()) throw new HttpError(400, `Variant ${locale}/${variant}: subject is required`, 'invalid_variant');
  if (!v.html?.trim() && !v.text?.trim()) throw new HttpError(400, `Variant ${locale}/${variant}: provide html, text or both`, 'invalid_variant');
  for (const [part, src] of [['subject', v.subject], ['html', v.html], ['text', v.text]] as const) {
    try {
      checkSyntax(src);
    } catch (e) {
      if (e instanceof TemplateSyntaxError) throw new HttpError(400, `Variant ${locale}/${variant} ${part}: ${e.message}`, 'template_syntax');
      throw e;
    }
  }
  return { locale, variant };
}

export async function upsertVariant(env: Env, product: Product, templateId: string, v: VariantInput) {
  const { locale, variant } = checkVariant(product, v);
  await assertLoginReady(env, product, [v.subject, v.html, v.text], `Variant ${locale}/${variant}`);
  await env.DB.prepare(
    `INSERT INTO template_variants (id, template_id, locale, variant, subject, html, text, updated_at) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(template_id, locale, variant) DO UPDATE SET subject=excluded.subject, html=excluded.html, text=excluded.text, updated_at=excluded.updated_at`,
  )
    .bind(newId('var'), templateId, locale, variant, v.subject!.trim(), v.html?.trim() || null, v.text?.trim() || null, now())
    .run();
  await env.DB.prepare('UPDATE templates SET updated_at = ? WHERE id = ?').bind(now(), templateId).run();
}

export async function deleteVariant(env: Env, templateId: string, locale: string, variant: string) {
  const n = await env.DB.prepare('SELECT count(*) n FROM template_variants WHERE template_id = ?').bind(templateId).first<number>('n');
  if ((n ?? 0) <= 1) throw new HttpError(409, "A template needs at least one variant. Delete the template instead.", 'last_variant');
  await env.DB.prepare('DELETE FROM template_variants WHERE template_id = ? AND locale = ? AND variant = ?').bind(templateId, locale, variant).run();
}

export async function deleteTemplate(env: Env, productId: string, key: string) {
  const used = (
    await env.DB.prepare(
      `SELECT s.key FROM sequences s WHERE s.product_id = ? AND (s.trigger_event IN ('@opened:' || ?, '@clicked:' || ?)
        OR EXISTS (SELECT 1 FROM sequence_steps st WHERE st.sequence_id = s.id AND st.template_key = ?))`,
    )
      .bind(productId, key, key, key)
      .all<{ key: string }>()
  ).results;
  if (used.length) {
    throw new HttpError(409, `Template "${key}" is used by these flows: ${used.map((u) => u.key).join(', ')}. Remove it from those first.`, 'template_in_use');
  }
  await env.DB.prepare('DELETE FROM templates WHERE product_id = ? AND key = ?').bind(productId, key).run();
}

/**
 * Choose the best variant. The version (variant) matters more than the language:
 * locale+version → language+version → default language+version → any language+version →
 * locale default → language default → default language default → anything.
 */
export function pickVariant(variants: TemplateVariant[], locale: string | null | undefined, variant: string | null | undefined, defaultLocale: string) {
  const want = (locale || defaultLocale).replace('_', '-').toLowerCase();
  const lang = want.split('-')[0];
  const v = variant || 'default';
  const L = (x: TemplateVariant) => x.locale.toLowerCase();
  const tries: ((x: TemplateVariant) => boolean)[] = [
    (x) => L(x) === want && x.variant === v,
    (x) => L(x) === lang && x.variant === v,
    (x) => L(x).split('-')[0] === lang && x.variant === v,
    // The right version in the default language beats the wrong version in theirs.
    (x) => L(x) === defaultLocale.toLowerCase() && x.variant === v,
    (x) => x.variant === v,
    (x) => L(x) === want && x.variant === 'default',
    (x) => L(x) === lang && x.variant === 'default',
    (x) => L(x).split('-')[0] === lang && x.variant === 'default',
    (x) => L(x) === defaultLocale.toLowerCase() && x.variant === 'default',
    () => true,
  ];
  for (const t of tries) {
    const hit = variants.find(t);
    if (hit) return hit;
  }
  return null;
}

export function renderVariant(v: Pick<TemplateVariant, 'subject' | 'html' | 'text'>, data: Data, opts: RenderOptions = {}) {
  try {
    return renderUnchecked(v, data, opts);
  } catch (e) {
    if (e instanceof TemplateSyntaxError) throw new HttpError(400, `Template error: ${e.message}`, 'template_syntax');
    throw e;
  }
}

function renderUnchecked(v: Pick<TemplateVariant, 'subject' | 'html' | 'text'>, data: Data, opts: RenderOptions) {
  return {
    subject: render(v.subject, data, 'text', opts).replace(/\s+/g, ' ').trim(),
    html: v.html ? render(v.html, data, 'html', opts) : null,
    text: v.text ? render(v.text, data, 'text', opts) : null,
  };
}

// ---------- Topics ----------

export interface Topic {
  id: string;
  product_id: string;
  key: string;
  name: string;
  description: string | null;
  default_subscribed: number;
}

export const listTopics = async (env: Env, productId: string) =>
  (await env.DB.prepare('SELECT * FROM topics WHERE product_id = ? ORDER BY name').bind(productId).all<Topic>()).results;

export async function ensureTopic(env: Env, productId: string, key: string) {
  await env.DB.prepare('INSERT OR IGNORE INTO topics (id, product_id, key, name, created_at) VALUES (?,?,?,?,?)')
    .bind(newId('top'), productId, key, key.replace(/[-_.]/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), now())
    .run();
}

export async function createTopic(env: Env, productId: string, key: string, name: string, description: string | null, subscribed: boolean) {
  await topicInsert(env, productId, key, name, description, subscribed).run();
}

function topicInsert(env: Env, productId: string, key: string, name: string, description: string | null, subscribed: boolean) {
  assertKey(key, 'topic key');
  return env.DB.prepare('INSERT INTO topics (id, product_id, key, name, description, default_subscribed, created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(newId('top'), productId, key, name.trim() || key, description, Number(subscribed), now());
}

export async function upsertTopic(env: Env, productId: string, key: string, input: { name?: string; description?: string | null; default_subscribed?: boolean }) {
  assertKey(key, 'topic key');
  await ensureTopic(env, productId, key);
  const cur = await env.DB.prepare('SELECT * FROM topics WHERE product_id = ? AND key = ?').bind(productId, key).first<Topic>();
  await env.DB.prepare('UPDATE topics SET name=?, description=?, default_subscribed=? WHERE id=?')
    .bind(
      input.name?.trim() || cur!.name,
      input.description === undefined ? cur!.description : input.description,
      input.default_subscribed === undefined ? cur!.default_subscribed : input.default_subscribed ? 1 : 0,
      cur!.id,
    )
    .run();
  return env.DB.prepare('SELECT key, name, description, default_subscribed FROM topics WHERE id = ?').bind(cur!.id).first();
}
