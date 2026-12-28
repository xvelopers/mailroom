import type { Env, Product } from '../env';
import { HttpError, newId, now } from '../lib/util';
import { requireDeclared } from './events';
import { listTopics } from './templates';

export const activities = {
  sent: 'Sent an email', opened: 'Opened an email', clicked: 'Clicked a link',
  inactive: 'No recorded opens or clicks',
};
export interface Filters {
  locale?: string;
  attribute?: string;
  value?: string;
  event?: string;
  withoutEvent?: boolean;
  activity?: string;
  days?: number;
  topic?: string;
}

export interface Segment {
  id: string;
  name: string;
  filters: string;
}

export async function listSegments(env: Env, pid: string) {
  return (await env.DB.prepare('SELECT id,name,filters FROM audience_segments WHERE product_id=? ORDER BY name')
    .bind(pid).all<Segment>()).results;
}

export function audience(segments: Segment[], id: string) {
  if (!id) return { id: '', name: 'All contacts', filters: '{}' };
  const segment = segments.find(s => s.id === id);
  if (!segment) throw new HttpError(404, 'Segment not found.');
  return segment;
}

export async function saveSegment(env: Env, pid: string, id: string, name: string, filters: Filters) {
  if (!name || name.length > 100) throw new HttpError(400, 'Enter a segment name of up to 100 characters.');
  if (filters.days !== undefined && (!Number.isInteger(filters.days) || filters.days < 1 || filters.days > 3650)) {
    throw new HttpError(400, 'Choose a lookback period from 1 to 3,650 days.');
  }
  if (filters.activity && !Object.hasOwn(activities, filters.activity)) throw new HttpError(400, 'Choose an activity.');
  if (Boolean(filters.attribute) !== Boolean(filters.value)) throw new HttpError(400, 'Enter both an attribute and its value.');
  if (filters.withoutEvent && !filters.event) throw new HttpError(400, 'Choose the event to exclude.');
  if (filters.days && !filters.event && !filters.activity) throw new HttpError(400, 'Choose an event or activity for the lookback period.');
  if (!filters.locale && !filters.attribute && !filters.topic && !filters.event && !filters.activity) {
    throw new HttpError(400, 'Choose at least one filter.');
  }
  if (JSON.stringify(filters).length > 1500) throw new HttpError(400, 'Shorten the filters.');
  if (filters.event) await requireDeclared(env, pid, [filters.event], 'Segment');
  if (filters.topic && !(await listTopics(env, pid)).some(t => t.key === filters.topic)) {
    throw new HttpError(400, 'Choose a topic from this project.');
  }
  const segments = await listSegments(env, pid);
  if (id) audience(segments, id);
  if (segments.some(s => s.name === name && s.id !== id)) throw new HttpError(409, 'Choose another segment name.');
  const saved = id || newId('seg');
  const data = [name, JSON.stringify(filters), now(), pid, saved];
  const result = await env.DB.prepare(id
    ? 'UPDATE audience_segments SET name=?,filters=?,updated_at=? WHERE product_id=? AND id=?'
    : 'INSERT INTO audience_segments(name,filters,updated_at,product_id,id) VALUES (?,?,?,?,?)'
  ).bind(...data).run();
  if (!result.meta.changes) throw new HttpError(404, 'Segment not found.');
  return saved;
}

// Only fixed SQL fragments are interpolated. The same criteria run at preview and dispatch.
export function segmentQuery(p: Pick<Product, 'id' | 'default_locale'>, f: Filters, at = now()) {
  const conditions = ['c.product_id=?', 'c.campaign_only=0'];
  const args: (string | number)[] = [p.id];
  const since = f.days ? at - f.days * 86_400_000 : 0;
  if (f.locale) {
    conditions.push('lower(COALESCE(nullif(c.locale, \'\'), ?))=lower(?)');
    args.push(p.default_locale, f.locale);
  }
  if (f.attribute) {
    conditions.push(`EXISTS (SELECT 1 FROM json_each(c.attributes) a WHERE a.key=?
      AND CASE a.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(a.value AS TEXT) END=?)`);
    args.push(f.attribute, f.value!);
  }
  if (f.event) {
    conditions.push(`${f.withoutEvent ? 'NOT ' : ''}EXISTS (SELECT 1 FROM events e WHERE e.product_id=c.product_id
      AND e.contact_id=c.id AND e.name=? AND e.created_at>=?)`);
    args.push(f.event, since);
  }
  if (f.activity === 'sent') {
    conditions.push(`EXISTS (SELECT 1 FROM messages m WHERE m.product_id=c.product_id AND m.contact_id=c.id
      AND m.status IN ('sent','delivered') AND m.created_at>=?)`);
    args.push(since);
  } else if (f.activity) {
    const field = f.activity === 'opened' ? 'g.opened_at' : f.activity === 'clicked' ? 'g.clicked_at'
      : 'max(COALESCE(g.opened_at,-1),COALESCE(g.clicked_at,-1))';
    conditions.push(`${f.activity === 'inactive' ? 'NOT ' : ''}EXISTS (
      SELECT 1 FROM messages m JOIN message_engagement g ON g.message_id=m.id AND g.product_id=m.product_id
      WHERE m.product_id=c.product_id AND m.contact_id=c.id AND ${field}>=?)`);
    args.push(since);
  }
  if (f.topic) {
    conditions.push(`c.unsubscribed_all=0 AND ${subscribed(false)}`);
    args.push(f.topic);
  }
  return { where: conditions.join(' AND '), args };
}

// A deleted topic must not turn a previously opt-in audience into an opt-out one.
const subscribed = (explicit: boolean) => `EXISTS (
  SELECT 1 FROM topics t LEFT JOIN contact_topics ct ON ct.contact_id=c.id AND ct.topic=t.key
  WHERE t.product_id=c.product_id AND t.key=?
  AND COALESCE(ct.subscribed, ${explicit ? '0' : 'CASE WHEN c.explicit_topics_only=1 THEN 0 ELSE t.default_subscribed END'})=1)`;

export function exclusions(topic: string | null, explicit = false) {
  const consent = topic
    ? `WHEN NOT ${subscribed(explicit)} THEN 'No topic consent'`
    : "WHEN c.explicit_topics_only=1 THEN 'Topic-specific consent only'";
  return {
    sql: `CASE WHEN c.unsubscribed_all=1 THEN 'Unsubscribed'
      WHEN EXISTS (SELECT 1 FROM suppressions s WHERE s.email=c.email AND s.product_id IN ('*',c.product_id)) THEN 'Suppressed'
      ${consent} END`,
    args: topic ? [topic] : [],
  };
}

export async function previewSegment(env: Env, p: Product, filters: Filters) {
  const { where, args } = segmentQuery(p, filters);
  const from = `FROM contacts c WHERE ${where}`;
  const blocked = exclusions(filters.topic || null);
  const [totals, sample] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS total, COUNT(${blocked.sql}) AS blocked ${from}`).bind(...blocked.args, ...args),
    env.DB.prepare(`SELECT c.id,c.email,c.locale,${blocked.sql} AS reason ${from} ORDER BY c.email LIMIT 25`).bind(...blocked.args, ...args),
  ]);
  return {
    ...totals.results[0] as { total: number; blocked: number },
    sample: sample.results as { id: string; email: string; locale: string | null; reason: string | null }[],
  };
}
