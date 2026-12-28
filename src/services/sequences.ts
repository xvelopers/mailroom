import type { Contact, Enrollment, Env, Product, Sequence, SequenceStep } from '../env';
import { assertKey, HttpError, newId, now, parseJson } from '../lib/util';
import { flattenSteps, matchesCondition, nextStep, stepTree, type Progress, type StepInput } from '../lib/automation';
import { upsertContact, type ContactInput } from './contacts';
import { getProductById } from './products';
import { sendEmail } from './send';
import { getTemplate } from './templates';
import { resetScan, validateSource } from './flow-triggers';
import { recordReceived, requireDeclared } from './events';

export type { StepInput } from '../lib/automation';

export interface SequenceInput {
  name?: string;
  description?: string | null;
  trigger_event?: string;
  exit_events?: string[];
  goal_event?: string | null;
  status?: 'active' | 'paused';
  allow_reenroll?: boolean;
  /** once (default): one run per person. every_time: each event starts its own run. */
  entry?: 'once' | 'every_time';
  /** Emails added to the end later also reach people who already finished. */
  resume_completed?: boolean;
  steps?: StepInput[];
}

const MAX_ATTEMPTS = 5;
const RETRY_MS = 15 * 60_000;
const GOAL_DAYS = 30;
const GOAL_WINDOW = GOAL_DAYS * 86_400_000;

export const getSequence = (env: Env, productId: string, key: string) =>
  env.DB.prepare('SELECT * FROM sequences WHERE product_id = ? AND key = ?').bind(productId, key).first<Sequence>();

export async function requireSequence(env: Env, productId: string, key: string) {
  const s = await getSequence(env, productId, key);
  if (!s) throw new HttpError(404, `Sequence "${key}" not found`, 'sequence_not_found');
  return s;
}

export const listSteps = async (env: Env, sequenceId: string) =>
  (await env.DB.prepare('SELECT * FROM sequence_steps WHERE sequence_id = ? ORDER BY position').bind(sequenceId).all<SequenceStep>()).results;

export async function listSequences(env: Env, productId: string) {
  return (
    await env.DB.prepare(
      `SELECT s.*,
        (SELECT count(*) FROM sequence_steps st WHERE st.sequence_id = s.id AND st.template_key != '') AS step_count,
        (SELECT count(*) FROM enrollments e WHERE e.sequence_id = s.id AND e.status = 'active') AS active_count
       FROM sequences s WHERE product_id = ? ORDER BY name`,
    )
      .bind(productId)
      .all<Sequence & { step_count: number; active_count: number }>()
  ).results;
}

export async function sequenceStats(env: Env, sequenceId: string) {
  const rows = (await env.DB.prepare('SELECT status, count(*) AS n FROM enrollments WHERE sequence_id = ? GROUP BY status').bind(sequenceId).all<{ status: string; n: number }>()).results;
  const stats: Record<string, number> = { active: 0, completed: 0, exited: 0 };
  for (const r of rows) stats[r.status] = r.n;
  return stats;
}

export async function sequenceGoal(env: Env, seq: Sequence) {
  if (!seq.goal_event) return null;
  const { enrolled, converted } = (await env.DB.prepare(
    'SELECT count(*) enrolled, count(converted_at) converted FROM enrollments WHERE sequence_id=? AND goal_event=?',
  ).bind(seq.id, seq.goal_event).first<{ enrolled: number; converted: number }>())!;
  return { event: seq.goal_event, window_days: GOAL_DAYS, enrolled, converted, rate: enrolled ? converted / enrolled : null };
}

export async function serializeSequence(env: Env, s: Sequence) {
  const steps = await listSteps(env, s.id);
  return {
    key: s.key,
    name: s.name,
    description: s.description,
    trigger_event: s.trigger_event,
    exit_events: parseJson<string[]>(s.exit_events, []),
    status: s.status,
    entry: s.entry,
    allow_reenroll: !!s.allow_reenroll,
    resume_completed: !!s.resume_completed,
    goal_event: s.goal_event ?? null,
    goal: await sequenceGoal(env, s),
    steps: stepTree(steps),
    enrollments: await sequenceStats(env, s.id),
    updated_at: s.updated_at,
  };
}

export async function upsertSequence(env: Env, product: Product, key: string, input: SequenceInput, mode: 'create' | 'upsert' = 'upsert') {
  assertKey(key, 'sequence key');
  const existing = mode === 'create' ? null : await getSequence(env, product.id, key);
  const trigger = input.trigger_event ?? existing?.trigger_event;
  if (typeof trigger !== 'string' || !trigger) throw new HttpError(400, 'trigger_event is required (e.g. "user.signed_up")', 'trigger_required');
  const builtIn = trigger.startsWith('@');
  if (!builtIn) assertKey(trigger, 'trigger_event');
  const exits = input.exit_events ?? parseJson<string[]>(existing?.exit_events, []);
  if (!Array.isArray(exits)) throw new HttpError(400, 'Exit events must be a list.', 'invalid_sequence');
  exits.forEach((e) => assertKey(e, 'exit event'));
  const goal = input.goal_event === undefined ? existing?.goal_event ?? null : input.goal_event;
  if (goal !== null) assertKey(goal, 'goal event');
  const status = input.status ?? existing?.status ?? 'active';
  if (status !== 'active' && status !== 'paused') throw new HttpError(400, 'status must be active or paused', 'invalid_status');
  const entry = input.entry ?? existing?.entry ?? 'once';
  if (entry !== 'once' && entry !== 'every_time') throw new HttpError(400, 'entry must be "once" or "every_time"', 'invalid_entry');
  const id = existing?.id ?? newId('seq');
  const current = existing ? await listSteps(env, id) : [];
  const steps = input.steps === undefined ? undefined : flattenSteps(id, input.steps, current);
  const waits = (steps ?? current).flatMap((step) => step.wait_event ? [step.wait_event] : []);
  if (waits.some((name) => exits.includes(name))) {
    throw new HttpError(400, 'A wait event cannot also stop the sequence.', 'invalid_step');
  }
  const reset = existing?.trigger_event !== trigger || status !== existing?.status;
  const source = builtIn && (status === 'active' || !existing || existing.trigger_event !== trigger)
    ? await validateSource(env, product, trigger, reset && status === 'active') : undefined;
  if (builtIn && status === 'active' && !(steps ?? current).some(step => step.template_key)) {
    throw new HttpError(400, 'Add an email before activating this flow.');
  }
  await requireDeclared(env, product.id, [...(builtIn ? [] : [trigger]), ...exits, ...waits, ...(goal ? [goal] : [])], `Sequence "${key}"`);
  if (steps) {
    for (const template of new Set(steps.map((step) => step.template_key).filter(Boolean))) {
      const tpl = await getTemplate(env, product.id, template);
      if (!tpl) throw new HttpError(400, `Template "${template}" does not exist. Create it first.`, 'template_not_found');
      if (tpl.stream !== 'updates') throw new HttpError(400, `"${template}" is an auth template. Sequences send updates only.`, 'invalid_step');
    }
    const busy = existing && await env.DB.prepare('SELECT 1 FROM enrollments WHERE sequence_id=? AND lease_until>? LIMIT 1')
      .bind(id, now()).first();
    if (busy) throw new HttpError(409, 'This sequence is sending right now. Save your changes again in a moment.', 'sequence_busy');
  }

  const t = now();
  const values = [
    input.name?.trim() || existing?.name || key,
    input.description === undefined ? existing?.description ?? null : input.description,
    trigger, JSON.stringify(exits), status, Number(input.allow_reenroll ?? existing?.allow_reenroll ?? false),
    entry, Number(input.resume_completed ?? existing?.resume_completed ?? false), goal, t,
  ];
  const statements = [existing
    ? env.DB.prepare('UPDATE sequences SET name=?, description=?, trigger_event=?, exit_events=?, status=?, allow_reenroll=?, entry=?, resume_completed=?, goal_event=?, updated_at=? WHERE id=?')
        .bind(...values, id)
    : env.DB.prepare(`INSERT INTO sequences (name, description, trigger_event, exit_events, status, allow_reenroll, entry, resume_completed, goal_event, updated_at, id, product_id, key, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...values, id, product.id, key, t)];
  if (steps) {
    const keep = new Set(steps.map((s) => s.id));
    for (const st of steps) {
      statements.push(env.DB.prepare(
        `INSERT INTO sequence_steps (id, sequence_id, position, delay_minutes, template_key, variant_from, parent_step_id, branch, condition, wait_event, timeout_minutes, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET position=excluded.position, delay_minutes=excluded.delay_minutes,
           template_key=excluded.template_key, variant_from=excluded.variant_from, parent_step_id=excluded.parent_step_id,
           branch=excluded.branch, condition=excluded.condition, wait_event=excluded.wait_event, timeout_minutes=excluded.timeout_minutes
         WHERE sequence_steps.sequence_id=excluded.sequence_id`,
      ).bind(st.id, id, st.position, st.delay_minutes, st.template_key, st.variant_from, st.parent_step_id ?? null,
        st.branch ?? null, st.condition ?? null, st.wait_event ?? null, st.timeout_minutes ?? null, t));
    }
    for (const prior of current) if (!keep.has(prior.id)) {
      statements.push(env.DB.prepare('DELETE FROM sequence_steps WHERE id=? AND sequence_id=?').bind(prior.id, id));
    }
  }
  if (reset && (builtIn || existing?.trigger_event.startsWith('@'))) {
    statements.push(...resetScan(env, product, id, t, status === 'active' ? source : undefined));
  }
  await env.DB.batch(statements);
  if (existing && (steps || (input.resume_completed && !existing.resume_completed))) {
    await rescheduleSequence(env, id, current);
  }
  return serializeSequence(env, (await getSequence(env, product.id, key))!);
}

function progressFor(e: Enrollment, steps: SequenceStep[]) {
  const progress = parseJson<Progress>(e.progress, {});
  // Pre-migration linear runs have only a position. Remember that prefix once.
  if (!Object.keys(progress).length) {
    for (const step of steps) if (step.position <= e.last_position) progress[step.id] = 'sent';
  }
  return progress;
}

/** After an edit: re-map everyone's progress to the new step order and recompute their next send time. */
async function rescheduleSequence(env: Env, sequenceId: string, before: SequenceStep[]) {
  const steps = await listSteps(env, sequenceId);
  const posById = new Map(steps.map((s) => [s.id, s.position]));
  const oldPosById = new Map(before.map((s) => [s.id, s.position]));
  const seq = await env.DB.prepare('SELECT resume_completed FROM sequences WHERE id = ?').bind(sequenceId).first<number>('resume_completed');
  // With resume_completed, people who finished come back for emails added after their last one.
  const sql = seq
    ? "SELECT * FROM enrollments WHERE sequence_id = ? AND (status = 'active' OR (status = 'completed' AND exit_reason IS NULL))"
    : "SELECT * FROM enrollments WHERE sequence_id = ? AND status = 'active'";
  const active = (await env.DB.prepare(sql).bind(sequenceId).all<Enrollment>()).results;
  const stmts: D1PreparedStatement[] = [];
  for (const e of active) {
    let pos = e.last_step_id && posById.has(e.last_step_id) ? posById.get(e.last_step_id)! : e.last_position;
    // Last step was deleted: continue with the first surviving step that came after it.
    if (e.last_step_id && !posById.has(e.last_step_id)) {
      const oldPos = oldPosById.get(e.last_step_id) ?? e.last_position;
      const survivorsBefore = before.filter((s) => s.position <= oldPos && posById.has(s.id));
      pos = survivorsBefore.length ? posById.get(survivorsBefore[survivorsBefore.length - 1].id)! :
        before.some((step) => posById.has(step.id)) ? 0 : Math.min(oldPos, steps.length);
    }
    const progress = progressFor(e, before);
    const previous = nextStep(before, e.last_position, progress);
    const next = nextStep(steps, pos, progress);
    const base = e.advanced_at ?? e.last_sent_at ?? e.enrolled_at;
    if (!next && e.status === 'completed') continue;
    const same = next && previous?.id === next.id;
    const waiting = same && e.waiting_event && next?.wait_event === e.waiting_event &&
      previous?.timeout_minutes === next.timeout_minutes && previous.delay_minutes === next.delay_minutes;
    const due = next && (waiting || (same && e.attempts)) ? e.next_run_at : next ? base + next.delay_minutes * 60_000 : null;
    stmts.push(env.DB.prepare(
      `UPDATE enrollments SET status=?, last_position=?, progress=?, next_run_at=?, waiting_event=?, attempts=?,
       data=CASE WHEN ? THEN data ELSE '{}' END, updated_at=?
       WHERE id=? AND status=? AND next_run_at IS ? AND coalesce(lease_until,0) <= ?`,
    ).bind(next ? 'active' : 'completed', pos, JSON.stringify(progress), due, waiting ? e.waiting_event! : null,
      same ? e.attempts : 0, next ? 1 : 0, now(), e.id, e.status, e.next_run_at, now()));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

export async function deleteSequence(env: Env, productId: string, key: string) {
  await env.DB.prepare('DELETE FROM sequences WHERE product_id = ? AND key = ?').bind(productId, key).run();
}

// ---------- Enrollment ----------

export async function enroll(env: Env, seq: Sequence, contact: Contact, data: Record<string, unknown>, eventCursor = 0) {
  const steps = await listSteps(env, seq.id);
  if (!steps.length) return { sequence: seq.key, enrolled: false, reason: 'no_steps' };
  const existing =
    seq.entry === 'every_time'
      ? null
      : await env.DB.prepare('SELECT * FROM enrollments WHERE sequence_id = ? AND contact_id = ? ORDER BY enrolled_at DESC, rowid DESC LIMIT 1')
          .bind(seq.id, contact.id)
          .first<Enrollment>();
  if (existing && (existing.status === 'active' || !seq.allow_reenroll)) {
    return { sequence: seq.key, enrolled: false, reason: existing.status === 'active' ? 'already_active' : 'already_completed' };
  }
  const t = now();
  const next = t + steps[0].delay_minutes * 60_000;
  // Re-entry gets a fresh row so earlier goal and branch outcomes are retained.
  const id = newId('enr');
  await env.DB.prepare(
    "INSERT INTO enrollments (id, sequence_id, contact_id, status, enrolled_at, next_run_at, data, updated_at, goal_event, event_cursor) VALUES (?,?,?,'active',?,?,?,?,?,?)",
  )
    .bind(id, seq.id, contact.id, t, next, JSON.stringify(data), t, seq.goal_event ?? null, eventCursor)
    .run();
  return { sequence: seq.key, enrolled: true, enrollment_id: id, next_run_at: next };
}

export async function exitEnrollment(env: Env, enrollmentId: string, reason: string) {
  await env.DB.prepare("UPDATE enrollments SET status='exited', exit_reason=?, next_run_at=NULL, lease_until=NULL, waiting_event=NULL, data='{}', updated_at=? WHERE id=? AND status='active'")
    .bind(reason, now(), enrollmentId)
    .run();
}

export interface EventInput {
  event: string;
  user: ContactInput;
  properties?: Record<string, unknown>;
}

/** An event from a product: record it, stop sequences that exit on it, start sequences it triggers. */
export async function trackEvent(env: Env, product: Product, input: EventInput) {
  assertKey(input.event, 'event');
  if (!input.user || input.user.id == null || input.user.id === '') {
    throw new HttpError(400, '`user.id` is required on every event: { user: { id, email, locale, attributes } }', 'user_required');
  }
  await requireDeclared(env, product.id, [input.event], 'POST /v1/events');
  const contact = await upsertContact(env, product.id, input.user);
  await recordReceived(env, product.id, input.event);
  const props = input.properties || {};
  const at = now();
  const [recorded] = await env.DB.batch([
    env.DB.prepare('INSERT INTO events (id, product_id, contact_id, name, properties, created_at) VALUES (?,?,?,?,?,?)')
      .bind(newId('evt'), product.id, contact.id, input.event, JSON.stringify(props), at),
    env.DB.prepare(`UPDATE enrollments SET converted_at=? WHERE contact_id=? AND goal_event=? AND converted_at IS NULL
      AND enrolled_at BETWEEN ? AND ? AND sequence_id IN (SELECT id FROM sequences WHERE product_id=?)`)
      .bind(at, contact.id, input.event, at - GOAL_WINDOW, at, product.id),
  ]);

  const exited: string[] = [];
  const resumed: string[] = [];
  const active = (
    await env.DB.prepare(
      `SELECT e.id, s.key, s.exit_events, e.waiting_event FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
       WHERE e.contact_id = ? AND s.product_id=? AND e.status = 'active'`,
    )
      .bind(contact.id, product.id)
      .all<{ id: string; key: string; exit_events: string; waiting_event: string | null }>()
  ).results;
  for (const a of active) {
    if (parseJson<string[]>(a.exit_events, []).includes(input.event)) {
      await exitEnrollment(env, a.id, `event:${input.event}`);
      exited.push(a.key);
    } else if (a.waiting_event === input.event) {
      const wake = await env.DB.prepare(`UPDATE enrollments SET next_run_at=?, waiting_event=NULL
        WHERE id=? AND waiting_event=? AND status='active' AND next_run_at>?`)
        .bind(at, a.id, input.event, at).run();
      if (wake.meta.changes) resumed.push(a.key);
    }
  }

  const seqs = (
    await env.DB.prepare("SELECT * FROM sequences WHERE product_id = ? AND trigger_event = ? AND status = 'active'").bind(product.id, input.event).all<Sequence>()
  ).results;
  const started = [];
  for (const s of seqs) started.push(await enroll(env, s, contact, props, recorded.meta.last_row_id));
  return { contact_id: contact.id, exited, resumed, sequences: started };
}

// ---------- Scheduler ----------

/** Send every due sequence step. Called by the cron every minute (and right after events). */
export async function processDue(env: Env, limit = 50) {
  const t = now();
  const due = (
    await env.DB.prepare(
      `SELECT e.* FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
       WHERE e.status = 'active' AND e.next_run_at <= ? AND coalesce(e.lease_until,0) <= ? AND s.status = 'active'
       ORDER BY e.next_run_at LIMIT ?`,
    )
      .bind(t, t, limit)
      .all<Enrollment>()
  ).results;
  let sent = 0;
  for (const e of due) {
    // Claim with a lease so an overlapping run can't double-send.
    const lease = now() + 10 * 60_000;
    const claim = await env.DB.prepare(`UPDATE enrollments SET lease_until=?, waiting_event=NULL
      WHERE id=? AND next_run_at=? AND last_step_id IS ? AND status='active' AND coalesce(lease_until,0)<=?`)
      .bind(lease, e.id, e.next_run_at, e.last_step_id, t)
      .run();
    if (!claim.meta.changes) continue;
    try {
      if (await advance(env, e, lease)) sent++;
    } catch (err) {
      if (err instanceof HttpError && err.code === 'updates_required') {
        await exitEnrollment(env, e.id, err.message);
        continue;
      }
      console.error('sequence step failed', e.id, err);
      await retryStep(env, e, lease, err instanceof HttpError ? err.message : 'Unexpected sequence step error');
    }
  }
  return { due: due.length, sent };
}

// Both provider failures and thrown errors consume the same retry budget. A stale
// worker must not requeue an enrollment that exited or was rescheduled meanwhile.
async function retryStep(env: Env, e: Enrollment, lease: number, reason: string) {
  const exhausted = e.attempts + 1 >= MAX_ATTEMPTS;
  const t = now();
  await env.DB.prepare(
    `UPDATE enrollments SET attempts=attempts+1, status=?, exit_reason=?, next_run_at=?,
       data=CASE WHEN ? THEN '{}' ELSE data END, updated_at=?, lease_until=NULL
     WHERE id=? AND status='active' AND lease_until=?`,
  ).bind(exhausted ? 'exited' : 'active', exhausted ? `failed: ${reason}` : null, exhausted ? null : t + RETRY_MS,
    exhausted ? 1 : 0, t, e.id, lease).run();
}

async function advance(env: Env, e: Enrollment, lease: number): Promise<boolean> {
  const seq = await env.DB.prepare('SELECT * FROM sequences WHERE id = ?').bind(e.sequence_id).first<Sequence>();
  const contact = await env.DB.prepare('SELECT * FROM contacts WHERE id = ?').bind(e.contact_id).first<Contact>();
  if (!seq || !contact) return false;
  if (seq.status !== 'active') {
    await env.DB.prepare('UPDATE enrollments SET lease_until=NULL WHERE id=? AND lease_until=?').bind(e.id, lease).run();
    return false;
  }
  const steps = await listSteps(env, seq.id);
  const attrs = parseJson<Record<string, unknown>>(contact.attributes, {});
  const data = parseJson<Record<string, unknown>>(e.data, {});
  const progress = progressFor(e, steps);
  let cursor = e.event_cursor ?? 0;
  let advanced = e.advanced_at ?? e.last_sent_at ?? e.enrolled_at;
  let step = nextStep(steps, e.last_position, progress);
  if (!step) {
    await env.DB.prepare("UPDATE enrollments SET status='completed', next_run_at=NULL, lease_until=NULL, data='{}', updated_at=? WHERE id=? AND lease_until=?")
      .bind(now(), e.id, lease).run();
    return false;
  }

  // Follow immediate decisions in this pass. Commit each choice before sending,
  // so a provider retry cannot change branches when contact attributes change.
  let sent = false;
  while (step) {
    const start = advanced + step.delay_minutes * 60_000;
    const t = now();
    if (step.condition) {
      progress[step.id] = matchesCondition(JSON.parse(step.condition), attrs, data) ? 'then' : 'else';
      advanced = start;
    } else if (step.wait_event) {
      const deadline = start + step.timeout_minutes! * 60_000;
      const match = `SELECT rowid, created_at FROM events WHERE product_id=? AND contact_id=? AND name=?
        AND rowid>? AND created_at>=? AND created_at<?`;
      const args = [seq.product_id, contact.id, step.wait_event, cursor, start, deadline];
      const occurred = await env.DB.prepare(match + ' ORDER BY created_at, rowid LIMIT 1')
        .bind(...args).first<{ rowid: number; created_at: number }>();
      if (!occurred && t < deadline) {
        // Check a second time in the registration write. An event received
        // between the read and the write must not leave the run asleep.
        await env.DB.prepare(`UPDATE enrollments SET waiting_event=?, lease_until=NULL,
          next_run_at=CASE WHEN EXISTS (${match}) THEN ? ELSE ? END, updated_at=?
          WHERE id=? AND status='active' AND lease_until=?`)
          .bind(step.wait_event, ...args, t, deadline, t, e.id, lease).run();
        return sent;
      }
      progress[step.id] = occurred ? 'then' : 'else';
      if (occurred) cursor = occurred.rowid;
      advanced = occurred?.created_at ?? deadline;
    } else {
      const product = await getProductById(env, seq.product_id);
      if (!product) return false;
      const variant = step.variant_from && attrs[step.variant_from] != null ? String(attrs[step.variant_from]) : undefined;
      const res = await sendEmail(env, product, {
        template: step.template_key, contact, variant, data, enrollmentId: e.id, stepId: step.id,
      });
      if (res.status === 'failed') {
        await retryStep(env, e, lease, res.reason ?? 'Email delivery failed');
        return false;
      }
      if (res.status === 'suppressed' && (res.reason === 'unsubscribed' || res.reason === 'bounce' || res.reason === 'complaint')) {
        await exitEnrollment(env, e.id, res.reason);
        return false;
      }
      sent = res.status === 'sent';
      progress[step.id] = 'sent';
      advanced = now();
    }
    const next = nextStep(steps, step.position, progress);
    const due = next ? advanced + next.delay_minutes * 60_000 : null;
    // Keep at most one email per run per scheduler pass, as for linear sequences.
    const follow = next && due !== null && due <= now() && (!next.template_key || (!sent && !step.template_key));
    const saved = await env.DB.prepare(
      `UPDATE enrollments SET last_step_id=?, last_position=?, advanced_at=?, progress=?, event_cursor=?,
         last_sent_at=CASE WHEN ? THEN ? ELSE last_sent_at END, attempts=0, status=?, next_run_at=?,
         data=CASE WHEN ? THEN data ELSE '{}' END, updated_at=?, lease_until=?
       WHERE id=? AND status='active' AND lease_until=?`,
    ).bind(step.id, step.position, advanced, JSON.stringify(progress), cursor, step.template_key ? 1 : 0, advanced,
      next ? 'active' : 'completed', due, next ? 1 : 0, now(), follow ? lease : null, e.id, lease).run();
    if (!saved.meta.changes || !follow) break;
    step = next;
  }
  return sent;
}
