import type { Contact, Env } from '../env';
import { HttpError, isEmail, newId, normalizeEmail, now, parseJson } from '../lib/util';
import { listTopics } from './templates';

export interface ContactInput {
  id?: string | number | null; // your app's user id
  email?: string;
  locale?: string | null;
  attributes?: Record<string, unknown>;
}

/** Find by external id, else by email; create if missing; keep email/locale/attributes fresh. */
export async function upsertContact(env: Env, productId: string, input: ContactInput, options: { explicitTopicsOnCreate?: boolean } = {}): Promise<Contact> {
  const externalId = input.id == null || input.id === '' ? null : String(input.id);
  const email = input.email ? normalizeEmail(input.email) : null;
  if (email && !isEmail(email)) throw new HttpError(400, `Invalid email "${input.email}"`, 'invalid_email');
  let c: Contact | null = null;
  if (externalId) c = await env.DB.prepare('SELECT * FROM contacts WHERE product_id = ? AND external_id = ?').bind(productId, externalId).first<Contact>();
  if (!c && email) c = await env.DB.prepare('SELECT * FROM contacts WHERE product_id = ? AND email = ?').bind(productId, email).first<Contact>();
  const t = now();
  if (!c) {
    if (!email) throw new HttpError(400, 'Unknown user: email is required the first time', 'email_required');
    c = {
      id: newId('con'),
      product_id: productId,
      external_id: externalId,
      email,
      locale: input.locale || null,
      attributes: JSON.stringify(input.attributes || {}),
      unsubscribed_all: 0,
      explicit_topics_only: options.explicitTopicsOnCreate ? 1 : 0,
    };
    await env.DB.prepare('INSERT INTO contacts (id, product_id, external_id, email, locale, attributes, explicit_topics_only, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(c.id, productId, externalId, email, c.locale, c.attributes, c.explicit_topics_only, t, t)
      .run();
    return c;
  }
  const attrs = input.attributes ? JSON.stringify({ ...parseJson(c.attributes, {}), ...input.attributes }) : c.attributes;
  const next = {
    ...c,
    campaign_only: 0,
    explicit_topics_only: c.campaign_only && options.explicitTopicsOnCreate ? 1 : c.explicit_topics_only ?? 0,
    external_id: externalId ?? c.external_id,
    email: email ?? c.email,
    locale: input.locale === undefined ? c.locale : input.locale,
    attributes: attrs,
  };
  if (c.campaign_only || next.email !== c.email || next.external_id !== c.external_id || next.locale !== c.locale || next.attributes !== c.attributes) {
    await env.DB.prepare('UPDATE contacts SET external_id=?, email=?, locale=?, attributes=?, campaign_only=0, explicit_topics_only=max(explicit_topics_only,?), updated_at=? WHERE id=?')
      .bind(next.external_id, next.email, next.locale, next.attributes, next.explicit_topics_only, t, c.id)
      .run();
  }
  return next;
}

export async function findContact(env: Env, productId: string, idOrEmail: string) {
  return env.DB.prepare('SELECT * FROM contacts WHERE product_id = ? AND (external_id = ? OR email = ? OR id = ?)')
    .bind(productId, idOrEmail, normalizeEmail(idOrEmail), idOrEmail)
    .first<Contact>();
}

export async function isSubscribed(env: Env, contact: Contact, topic: string | null): Promise<boolean> {
  if (contact.unsubscribed_all) return false;
  if (!topic) return !contact.explicit_topics_only;
  const row = await env.DB.prepare('SELECT subscribed FROM contact_topics WHERE contact_id = ? AND topic = ?').bind(contact.id, topic).first<number>('subscribed');
  if (row != null) return row === 1;
  if (contact.explicit_topics_only) return false;
  const def = await env.DB.prepare('SELECT default_subscribed FROM topics WHERE product_id = ? AND key = ?')
    .bind(contact.product_id, topic)
    .first<number>('default_subscribed');
  return def == null ? true : def === 1;
}

export async function setTopicSubscription(env: Env, contactId: string, topic: string, subscribed: boolean) {
  await env.DB.prepare(
    `INSERT INTO contact_topics (contact_id, topic, subscribed, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(contact_id, topic) DO UPDATE SET subscribed = excluded.subscribed, updated_at = excluded.updated_at`,
  )
    .bind(contactId, topic, subscribed ? 1 : 0, now())
    .run();
}

export async function setUnsubscribedAll(env: Env, contactId: string, unsub: boolean) {
  await env.DB.prepare('UPDATE contacts SET unsubscribed_all = ?, updated_at = ? WHERE id = ?').bind(unsub ? 1 : 0, now(), contactId).run();
}

export async function contactPreferences(env: Env, contact: Contact) {
  const topics = await listTopics(env, contact.product_id);
  const out = [];
  for (const t of topics) out.push({ key: t.key, name: t.name, description: t.description, subscribed: await isSubscribed(env, { ...contact, unsubscribed_all: 0 }, t.key) });
  return { unsubscribed_all: !!contact.unsubscribed_all, topics: out };
}

export async function serializeContact(env: Env, c: Contact) {
  return {
    id: c.external_id,
    mailroom_id: c.id,
    email: c.email,
    locale: c.locale,
    attributes: parseJson(c.attributes, {}),
    preferences: await contactPreferences(env, c),
  };
}
