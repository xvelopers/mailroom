import type { Env, Product } from '../env';
import { readTrigger } from '../lib/flow-trigger';
import { HttpError, isEmail, newId, normalizeEmail, now } from '../lib/util';
import { segmentQuery, type Filters } from './segments';

const invalid = (message: string): never => { throw new HttpError(400, message, 'invalid_trigger'); };

export async function validateSource(env: Env, p: Product, raw: string, activating: boolean) {
  let source;
  try { source = readTrigger(raw); } catch { return invalid('Choose a valid flow trigger.'); }
  const { kind, target, time } = source;
  if (kind === 'created' || kind === 'updated' || kind === 'manual') {
    if (raw !== '@' + kind) invalid('Invalid trigger options.');
    return;
  }
  if (!target || raw !== '@' + kind + ':' + target + (kind === 'date' ? ':' + time : '')) invalid('Select a trigger source.');
  if (kind === 'topic' || kind === 'opened' || kind === 'clicked') {
    const sql = kind === 'topic' ? 'SELECT 1 FROM topics WHERE product_id=? AND key=?'
      : "SELECT 1 FROM templates WHERE product_id=? AND key=? AND stream='updates'";
    if (!await env.DB.prepare(sql).bind(p.id, target).first()) invalid('Select a source in this project.');
    return;
  }
  if (kind === 'date' && (!Number.isSafeInteger(time) || time <= 0 || time > 8640000000000000 || (activating && time <= now()))) {
    invalid('Choose a future date and time in UTC.');
  }
  const row = await env.DB.prepare('SELECT filters FROM audience_segments WHERE product_id=? AND id=?')
    .bind(p.id, target).first<{ filters: string }>();
  if (!row) return invalid('Choose an existing segment in this project.');
  return { kind, target, time, filters: JSON.parse(row.filters) as Filters };
}

// Install a membership baseline in the same transaction that activates the flow.
export function resetScan(env: Env, product: Product, id: string, at: number,
  source: Awaited<ReturnType<typeof validateSource>>) {
  const statements = [env.DB.prepare('DELETE FROM flow_scans WHERE sequence_id=?').bind(id)];
  if (!source) return statements;
  statements.push(env.DB.prepare('INSERT INTO flow_scans(sequence_id,segment_id,scheduled_at) VALUES (?,?,?)')
    .bind(id, source.target, source.kind === 'date' ? source.time : null));
  if (source.kind !== 'date') {
    const { where, args } = segmentQuery(product, source.filters, at);
    statements.push(env.DB.prepare('INSERT INTO flow_members SELECT ?,c.id FROM contacts c WHERE ' + where).bind(id, ...args));
  }
  return statements;
}

export async function checkFlowSegments(env: Env, at = now()) {
  const scans = await env.DB.prepare(`SELECT s.id,s.product_id,s.trigger_event,p.default_locale,a.filters,a.updated_at,a.id segment_id
    FROM flow_scans f JOIN sequences s ON s.id=f.sequence_id JOIN products p ON p.id=s.product_id
    JOIN audience_segments a ON a.id=f.segment_id AND a.product_id=p.id
    WHERE s.status='active' AND f.finished=0 AND (f.scheduled_at IS NULL OR f.scheduled_at<=?)
    ORDER BY f.checked_at,s.id LIMIT 12`).bind(at).all<{
      id: string; product_id: string; trigger_event: string; default_locale: string; filters: string; updated_at: number; segment_id: string;
    }>();
  for (const row of scans.results) {
    const { id, trigger_event } = row;
    const { where, args } = segmentQuery({ id: row.product_id, default_locale: row.default_locale }, JSON.parse(row.filters), at);
    const { kind } = readTrigger(trigger_event);
    // Guard every write against stale scans and replays of a completed schedule.
    const guard = `EXISTS (SELECT 1 FROM flow_scans f JOIN sequences s ON s.id=f.sequence_id
      JOIN audience_segments a ON a.id=f.segment_id WHERE f.sequence_id=? AND s.trigger_event=?
      AND s.status='active' AND f.finished=0 AND a.updated_at=? AND s.updated_at<=?)`;
    const params = [id, trigger_event, row.updated_at, at];
    const membership = 'EXISTS (SELECT 1 FROM flow_members fm WHERE fm.sequence_id=? AND fm.contact_id=c.id)';
    const candidate = kind === 'date' ? where : kind === 'join' ? where + ' AND NOT ' + membership
      : 'c.product_id=? AND NOT (' + where + ') AND ' + membership;
    const bindings = [...(kind === 'leave' ? [row.product_id] : []), ...args, ...(kind === 'date' ? [] : [id])];
    const batch = [env.DB.prepare(`INSERT INTO flow_entries(sequence_id,contact_id,at)
      SELECT ?,c.id,? FROM contacts c WHERE ${candidate} AND ${guard}`).bind(id, at, ...bindings, ...params)];
    if (kind !== 'date') {
      batch.push(env.DB.prepare(`DELETE FROM flow_members WHERE sequence_id=? AND ${guard}
        AND contact_id NOT IN (SELECT c.id FROM contacts c WHERE ${where})`).bind(id, ...params, ...args));
      batch.push(env.DB.prepare(`INSERT OR IGNORE INTO flow_members SELECT ?,c.id FROM contacts c
        WHERE ${where} AND ${guard}`).bind(id, ...args, ...params));
    }
    batch.push(env.DB.prepare(`UPDATE flow_scans SET checked_at=?,finished=? WHERE sequence_id=? AND ${guard}`)
      .bind(at, Number(kind === 'date'), id, ...params));
    await env.DB.batch(batch);
  }
}

export async function enrollManually(env: Env, productId: string, id: string, address: string) {
  const email = normalizeEmail(address);
  if (!isEmail(email)) invalid('Enter an existing contact’s email.');
  const run = newId('enr');
  const [, result] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO flow_entries(sequence_id,contact_id,at,run_id)
      SELECT s.id,c.id,?,? FROM sequences s JOIN contacts c ON c.product_id=s.product_id
      WHERE s.product_id=? AND s.id=? AND s.trigger_event='@manual' AND s.status='active' AND c.email=?`)
      .bind(now(), run, productId, id, email),
    env.DB.prepare('SELECT 1 FROM enrollments WHERE id=?').bind(run),
  ]);
  if (!result.results.length) invalid('No enrollment. Check the address, subscription, flow status and repeat settings.');
}
