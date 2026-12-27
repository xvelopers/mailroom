import type { Env, EventType } from '../env';
import { assertKey, HttpError, newId, now, parseJson } from '../lib/util';

/**
 * Declared events: each app lists the moments it reports (user.signed_up, post.scheduled…).
 * They are the contract between the app and Mailroom: unknown events are rejected, and
 * sequences can only start or stop on declared ones.
 */

export const listEventTypes = async (env: Env, productId: string) =>
  (await env.DB.prepare('SELECT * FROM event_types WHERE product_id = ? ORDER BY name').bind(productId).all<EventType>()).results;

export const getEventType = (env: Env, productId: string, name: string) =>
  env.DB.prepare('SELECT * FROM event_types WHERE product_id = ? AND name = ?').bind(productId, name).first<EventType>();

export async function upsertEventType(
  env: Env,
  productId: string,
  name: string,
  input: { description?: string | null; properties?: Record<string, unknown> },
) {
  assertKey(name, 'event name');
  const t = now();
  await env.DB.prepare(
    `INSERT INTO event_types (id, product_id, name, description, properties, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(product_id, name) DO UPDATE SET
       description = COALESCE(excluded.description, event_types.description),
       properties = CASE WHEN excluded.properties = '{}' THEN event_types.properties ELSE excluded.properties END,
       updated_at = excluded.updated_at`,
  )
    .bind(newId('evd'), productId, name, input.description ?? null, JSON.stringify(input.properties ?? {}), t, t)
    .run();
  return serializeEventType(env, (await getEventType(env, productId, name))!);
}

/** Sequences that start or stop on this event. */
export async function sequencesUsing(env: Env, productId: string, name: string) {
  const rows = (
    await env.DB.prepare('SELECT key, name, trigger_event, exit_events FROM sequences WHERE product_id = ?')
      .bind(productId)
      .all<{ key: string; name: string; trigger_event: string; exit_events: string }>()
  ).results;
  return {
    starts: rows.filter((r) => r.trigger_event === name).map((r) => r.key),
    stops: rows.filter((r) => parseJson<string[]>(r.exit_events, []).includes(name)).map((r) => r.key),
  };
}

export async function deleteEventType(env: Env, productId: string, name: string) {
  const used = await sequencesUsing(env, productId, name);
  const automation = await env.DB.prepare(
    `SELECT key FROM sequences WHERE product_id=? AND (goal_event=? OR EXISTS
       (SELECT 1 FROM sequence_steps WHERE sequence_id=sequences.id AND wait_event=?)) LIMIT 1`,
  ).bind(productId, name, name).first<string>('key');
  if (automation) throw new HttpError(409, `Event "${name}" is a goal or wait in "${automation}". Change that sequence first.`, 'event_in_use');
  if (used.starts.length || used.stops.length) {
    throw new HttpError(
      409,
      `Event "${name}" is used by sequence(s): ${[...used.starts, ...used.stops].join(', ')}. Change those sequences first.`,
      'event_in_use',
    );
  }
  await env.DB.prepare('DELETE FROM event_types WHERE product_id = ? AND name = ?').bind(productId, name).run();
}

export async function serializeEventType(env: Env, e: EventType) {
  return {
    name: e.name,
    description: e.description,
    properties: parseJson(e.properties, {}),
    received_count: e.received_count,
    last_received_at: e.last_received_at,
    used_by: await sequencesUsing(env, e.product_id, e.name),
  };
}

/** Throws unless every name is declared for this product. */
export async function requireDeclared(env: Env, productId: string, names: string[], what: string) {
  if (!names.length) return;
  const declared = new Set((await listEventTypes(env, productId)).map((e) => e.name));
  const missing = names.filter((n) => !declared.has(n));
  if (missing.length) {
    throw new HttpError(
      400,
      `${what}: event${missing.length > 1 ? 's' : ''} ${missing.map((m) => `"${m}"`).join(', ')} not declared. Declare with PUT /v1/event-types/:name first. Declared: ${[...declared].join(', ') || 'none'}.`,
      'unknown_event',
    );
  }
}

export async function recordReceived(env: Env, productId: string, name: string) {
  await env.DB.prepare('UPDATE event_types SET received_count = received_count + 1, last_received_at = ? WHERE product_id = ? AND name = ?')
    .bind(now(), productId, name)
    .run();
}
