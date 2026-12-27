import type { Contact, Env } from '../env';
import { HttpError, now, parseJson } from '../lib/util';

export const activityLimit = 25;

type Message = {
  kind: 'message'; id: string; at: number; stream: string; template_key: string | null;
  status: string; updated_at: number; to_email: string; inbound_id: string | null;
  subject?: string | null; error?: string | null;
};
type Inbound = { kind: 'inbound'; id: string; at: number; status: string; to_address: string; subject?: string | null };
type Event = { kind: 'event'; id: string; at: number; name: string };
type Sequence = {
  kind: 'sequence'; id: string; at: number; key: string; name: string; status: string;
  last_position: number; next_run_at: number | null; exit_reason: string | null; paused: number;
};
type Topic = {
  id: string; key: string; name: string; description: string | null;
  subscribed: number; updated_at: number | null;
};
type Suppression = { scope: 'global' | 'project'; reason: string; created_at: number };

type Audience = 'api' | 'dashboard' | 'member';

// Use the same projection in contact history and delivery logs. Inbox sends, including
// forwards and standalone drafts, all use the reply stream. Old auth subjects can contain codes.
export function messageVisibility(audience: Audience) {
  if (audience === 'member') return {
    fields: "NULL AS inbound_id, CASE WHEN m.stream = 'updates' THEN m.subject END AS subject, NULL AS error",
    joins: '',
    filter: "AND m.stream IN ('auth', 'updates')",
  };
  return {
    fields: audience === 'dashboard' ? 'i.id AS inbound_id, m.subject, m.error' : 'i.id AS inbound_id',
    joins: `LEFT JOIN inbox_replies r ON r.message_id = m.id
            LEFT JOIN inbound_messages i ON i.id = r.inbound_id AND i.product_id = m.product_id`,
    filter: '',
  };
}

/** Match by exact Mailroom ID. Only unlinked mail (such as early sign-ins) falls back to the address. */
export async function getContactTimeline(env: Env, productId: string, contactId: string, audience: Audience = 'api') {
  const { DB } = env;
  const person = await DB.prepare('SELECT * FROM contacts WHERE product_id = ? AND id = ?')
    .bind(productId, contactId).first<Contact & { created_at: number; updated_at: number }>();
  if (!person) throw new HttpError(404, 'Contact not found', 'not_found');

  const visibility = messageVisibility(audience);
  const [messages, inbound, events, sequences, topics, suppressions] = await Promise.all([
    DB.prepare(`SELECT 'message' AS kind, m.id, m.created_at AS at, m.stream, m.template_key, m.status,
                       m.updated_at, m.to_email, ${visibility.fields}
                FROM messages m ${visibility.joins}
                WHERE m.product_id = ? ${visibility.filter} AND (m.contact_id = ? OR (m.contact_id IS NULL AND m.to_email = ?))
                ORDER BY m.created_at DESC, m.id DESC LIMIT ?`)
      .bind(productId, contactId, person.email, activityLimit).all<Message>(),
    audience === 'member' ? null :
    DB.prepare(`SELECT 'inbound' AS kind, id, received_at AS at, status, to_address ${audience === 'dashboard' ? ', subject' : ''}
                FROM inbound_messages
                WHERE product_id = ? AND (contact_id = ? OR (contact_id IS NULL AND from_email = ?))
                ORDER BY received_at DESC, id DESC LIMIT ?`)
      .bind(productId, contactId, person.email, activityLimit).all<Inbound>(),
    DB.prepare(`SELECT 'event' AS kind, id, created_at AS at, name FROM events
                WHERE product_id = ? AND contact_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(productId, contactId, activityLimit).all<Event>(),
    DB.prepare(`SELECT 'sequence' AS kind, e.id, e.enrolled_at AS at, s.key, s.name, e.status,
                       e.last_position, e.next_run_at, e.exit_reason, s.status = 'paused' AS paused
                FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
                WHERE s.product_id = ? AND e.contact_id = ? ORDER BY e.enrolled_at DESC, e.id DESC LIMIT ?`)
      .bind(productId, contactId, activityLimit).all<Sequence>(),
    DB.prepare(`SELECT t.id, t.key, t.name, t.description, COALESCE(ct.subscribed, t.default_subscribed) AS subscribed, ct.updated_at
                FROM topics t LEFT JOIN contact_topics ct ON ct.contact_id = ? AND ct.topic = t.key
                WHERE t.product_id = ? ORDER BY t.name, t.key`)
      .bind(contactId, productId).all<Topic>(),
    DB.prepare(`SELECT CASE WHEN product_id = '*' THEN 'global' ELSE 'project' END AS scope, reason, created_at
                FROM suppressions WHERE product_id IN ('*', ?) AND email = ? ORDER BY created_at DESC`)
      .bind(productId, person.email).all<Suppression>(),
  ]);
  return {
    contact: {
      id: person.external_id, mailroom_id: person.id, email: person.email, locale: person.locale,
      created_at: person.created_at, updated_at: person.updated_at,
      ...(audience !== 'api' && { attributes: parseJson<Record<string, unknown>>(person.attributes, {}) }),
    },
    activity: [...messages.results, ...(inbound?.results ?? []), ...events.results, ...sequences.results].sort((a, b) => b.at - a.at),
    preferences: {
      unsubscribed_all: !!person.unsubscribed_all,
      topics: topics.results.map((topic) => ({ ...topic, subscribed: !!topic.subscribed })),
    },
    suppressions: suppressions.results,
  };
}

export type ContactTimeline = Awaited<ReturnType<typeof getContactTimeline>>;

/** Change one topic atomically. A stale page cannot reverse a later opt-out or bypass a delivery block. */
export async function updateContactTopic(env: Env, productId: string, contactId: string, topicId: string, version: string, subscribed: boolean) {
  const result = await env.DB.prepare(
    `INSERT INTO contact_topics (contact_id, topic, subscribed, updated_at)
     SELECT c.id, t.key, ?, ? FROM contacts c
     JOIN topics t ON t.product_id = c.product_id
     LEFT JOIN contact_topics ct ON ct.contact_id = c.id AND ct.topic = t.key
     WHERE c.product_id = ? AND c.id = ? AND t.id = ?
       AND COALESCE(CAST(ct.updated_at AS TEXT), 'default') = ?
       AND COALESCE(ct.subscribed, t.default_subscribed) <> ?
       AND (? = 0 OR (c.unsubscribed_all = 0 AND NOT EXISTS (
         SELECT 1 FROM suppressions WHERE email = c.email AND product_id IN ('*', c.product_id)
       )))
     ON CONFLICT(contact_id, topic) DO UPDATE SET subscribed = excluded.subscribed, updated_at = excluded.updated_at`,
  ).bind(Number(subscribed), now(), productId, contactId, topicId, version, Number(subscribed), Number(subscribed)).run();
  if (!result.meta.changes) throw new HttpError(409, 'Preference unavailable or changed. Review the current settings and try again.', 'preference_changed');
}
