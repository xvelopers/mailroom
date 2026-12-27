import type { Contact, Enrollment, Env, Product, Sequence, SequenceStep } from '../env';
import { assertKey, formatDelay, HttpError, newId, now, parseDelay, parseJson } from '../lib/util';
import { upsertContact, type ContactInput } from './contacts';
import { getProductById } from './products';
import { sendEmail } from './send';
import { getTemplate } from './templates';
import { recordReceived, requireDeclared } from './events';

export interface StepInput {
  id?: string;
  /** Wait before this email, counted from the previous email (step 1: from when the user entered). */
  delay: number | string;
  template: string;
  /** Pick this email's version from a user attribute, e.g. "onboarding_state" → variant "posted". */
  variant_from?: string | null;
}

export interface SequenceInput {
  name?: string;
  description?: string | null;
  trigger_event?: string;
  exit_events?: string[];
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
        (SELECT count(*) FROM sequence_steps st WHERE st.sequence_id = s.id) AS step_count,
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
    steps: steps.map((st) => ({
      id: st.id,
      position: st.position,
      delay: formatDelay(st.delay_minutes),
      delay_minutes: st.delay_minutes,
      template: st.template_key,
      variant_from: st.variant_from,
    })),
    enrollments: await sequenceStats(env, s.id),
    updated_at: s.updated_at,
  };
}

export async function upsertSequence(env: Env, product: Product, key: string, input: SequenceInput) {
  assertKey(key, 'sequence key');
  const existing = await getSequence(env, product.id, key);
  const trigger = input.trigger_event ?? existing?.trigger_event;
  if (!trigger) throw new HttpError(400, 'trigger_event is required (e.g. "user.signed_up")', 'trigger_required');
  assertKey(trigger, 'trigger_event');
  const exits = input.exit_events ?? parseJson<string[]>(existing?.exit_events, []);
  exits.forEach((e) => assertKey(e, 'exit event'));
  const status = input.status ?? existing?.status ?? 'active';
  if (status !== 'active' && status !== 'paused') throw new HttpError(400, 'status must be active or paused', 'invalid_status');
  const entry = input.entry ?? existing?.entry ?? 'once';
  if (entry !== 'once' && entry !== 'every_time') throw new HttpError(400, 'entry must be "once" or "every_time"', 'invalid_entry');
  await requireDeclared(env, product.id, [trigger, ...exits], `Sequence "${key}"`);

  // Validate steps before writing anything.
  const steps = input.steps?.map((st, i) => {
    if (!st || !st.template) throw new HttpError(400, `Step ${i + 1}: template is required`, 'invalid_step');
    const variantFrom = st.variant_from?.trim() ? assertKey(st.variant_from.trim(), `step ${i + 1} variant_from`) : null;
    return { id: st.id, delay: parseDelay(st.delay ?? 0), template: assertKey(st.template, `step ${i + 1} template`), variantFrom };
  });
  if (steps) {
    for (const [i, st] of steps.entries()) {
      const tpl = await getTemplate(env, product.id, st.template);
      if (!tpl) throw new HttpError(400, `Step ${i + 1}: template "${st.template}" does not exist. Create it first.`, 'template_not_found');
      if (tpl.stream !== 'updates') throw new HttpError(400, `Step ${i + 1}: "${st.template}" is an auth template; sequences send updates only.`, 'invalid_step');
    }
  }

  const t = now();
  let id = existing?.id;
  if (existing) {
    await env.DB.prepare(
      'UPDATE sequences SET name=?, description=?, trigger_event=?, exit_events=?, status=?, allow_reenroll=?, entry=?, resume_completed=?, updated_at=? WHERE id=?',
    )
      .bind(
        input.name?.trim() || existing.name,
        input.description === undefined ? existing.description : input.description,
        trigger,
        JSON.stringify(exits),
        status,
        input.allow_reenroll === undefined ? existing.allow_reenroll : input.allow_reenroll ? 1 : 0,
        entry,
        input.resume_completed === undefined ? existing.resume_completed : input.resume_completed ? 1 : 0,
        t,
        existing.id,
      )
      .run();
  } else {
    id = newId('seq');
    await env.DB.prepare(
      'INSERT INTO sequences (id, product_id, key, name, description, trigger_event, exit_events, status, allow_reenroll, entry, resume_completed, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
      .bind(id, product.id, key, input.name?.trim() || key, input.description ?? null, trigger, JSON.stringify(exits), status, input.allow_reenroll ? 1 : 0, entry, input.resume_completed ? 1 : 0, t, t)
      .run();
  }
  if (steps) await replaceSteps(env, id!, steps);
  else if (input.resume_completed && !existing?.resume_completed) await rescheduleSequence(env, id!, await listSteps(env, id!));
  return serializeSequence(env, (await getSequence(env, product.id, key))!);
}

/**
 * Replace the step list. Steps passed with an existing `id` keep their identity, so people
 * already past that step stay past it, even when steps are inserted before or after it.
 */
async function replaceSteps(env: Env, sequenceId: string, steps: { id?: string; delay: number; template: string; variantFrom: string | null }[]) {
  const current = await listSteps(env, sequenceId);
  const currentIds = new Set(current.map((s) => s.id));
  const keep = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  steps.forEach((st, i) => {
    const pos = i + 1;
    if (st.id && currentIds.has(st.id)) {
      keep.add(st.id);
      stmts.push(
        env.DB.prepare('UPDATE sequence_steps SET position=?, delay_minutes=?, template_key=?, variant_from=? WHERE id=?').bind(pos, st.delay, st.template, st.variantFrom, st.id),
      );
    } else {
      stmts.push(
        env.DB.prepare('INSERT INTO sequence_steps (id, sequence_id, position, delay_minutes, template_key, variant_from, created_at) VALUES (?,?,?,?,?,?,?)').bind(
          newId('stp'), sequenceId, pos, st.delay, st.template, st.variantFrom, now(),
        ),
      );
    }
  });
  for (const s of current) if (!keep.has(s.id)) stmts.push(env.DB.prepare('DELETE FROM sequence_steps WHERE id=?').bind(s.id));
  if (stmts.length) await env.DB.batch(stmts);
  await rescheduleSequence(env, sequenceId, current);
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
      pos = survivorsBefore.length ? posById.get(survivorsBefore[survivorsBefore.length - 1].id)! : 0;
    }
    const next = steps.find((s) => s.position > pos);
    const base = e.last_sent_at ?? e.enrolled_at;
    if (!next && e.status === 'completed') continue;
    stmts.push(
      next
        ? env.DB.prepare("UPDATE enrollments SET status='active', last_position=?, next_run_at=?, updated_at=? WHERE id=?").bind(pos, base + next.delay_minutes * 60_000, now(), e.id)
        : env.DB.prepare("UPDATE enrollments SET last_position=?, status='completed', next_run_at=NULL, data='{}', updated_at=? WHERE id=?").bind(pos, now(), e.id),
    );
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

export async function deleteSequence(env: Env, productId: string, key: string) {
  await env.DB.prepare('DELETE FROM sequences WHERE product_id = ? AND key = ?').bind(productId, key).run();
}

// ---------- Enrollment ----------

export async function enroll(env: Env, seq: Sequence, contact: Contact, data: Record<string, unknown>) {
  const steps = await listSteps(env, seq.id);
  if (!steps.length) return { sequence: seq.key, enrolled: false, reason: 'no_steps' };
  const existing =
    seq.entry === 'every_time'
      ? null
      : await env.DB.prepare('SELECT * FROM enrollments WHERE sequence_id = ? AND contact_id = ? ORDER BY enrolled_at DESC LIMIT 1')
          .bind(seq.id, contact.id)
          .first<Enrollment>();
  if (existing && (existing.status === 'active' || !seq.allow_reenroll)) {
    return { sequence: seq.key, enrolled: false, reason: existing.status === 'active' ? 'already_active' : 'already_completed' };
  }
  const t = now();
  const next = t + steps[0].delay_minutes * 60_000;
  if (existing) {
    await env.DB.prepare(
      "UPDATE enrollments SET status='active', last_step_id=NULL, last_position=0, last_sent_at=NULL, enrolled_at=?, next_run_at=?, data=?, exit_reason=NULL, attempts=0, updated_at=? WHERE id=?",
    )
      .bind(t, next, JSON.stringify(data), t, existing.id)
      .run();
    return { sequence: seq.key, enrolled: true, enrollment_id: existing.id, next_run_at: next };
  }
  const id = newId('enr');
  await env.DB.prepare(
    "INSERT INTO enrollments (id, sequence_id, contact_id, status, enrolled_at, next_run_at, data, updated_at) VALUES (?,?,?,'active',?,?,?,?)",
  )
    .bind(id, seq.id, contact.id, t, next, JSON.stringify(data), t)
    .run();
  return { sequence: seq.key, enrolled: true, enrollment_id: id, next_run_at: next };
}

export async function exitEnrollment(env: Env, enrollmentId: string, reason: string) {
  await env.DB.prepare("UPDATE enrollments SET status='exited', exit_reason=?, next_run_at=NULL, data='{}', updated_at=? WHERE id=? AND status='active'")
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
  await env.DB.prepare('INSERT INTO events (id, product_id, contact_id, name, properties, created_at) VALUES (?,?,?,?,?,?)')
    .bind(newId('evt'), product.id, contact.id, input.event, JSON.stringify(props), now())
    .run();

  const exited: string[] = [];
  const active = (
    await env.DB.prepare(
      `SELECT e.id, s.key, s.exit_events FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
       WHERE e.contact_id = ? AND e.status = 'active'`,
    )
      .bind(contact.id)
      .all<{ id: string; key: string; exit_events: string }>()
  ).results;
  for (const a of active) {
    if (parseJson<string[]>(a.exit_events, []).includes(input.event)) {
      await exitEnrollment(env, a.id, `event:${input.event}`);
      exited.push(a.key);
    }
  }

  const seqs = (
    await env.DB.prepare("SELECT * FROM sequences WHERE product_id = ? AND trigger_event = ? AND status = 'active'").bind(product.id, input.event).all<Sequence>()
  ).results;
  const started = [];
  for (const s of seqs) started.push(await enroll(env, s, contact, props));
  return { contact_id: contact.id, exited, sequences: started };
}

// ---------- Scheduler ----------

/** Send every due sequence step. Called by the cron every minute (and right after events). */
export async function processDue(env: Env, limit = 50) {
  const t = now();
  const due = (
    await env.DB.prepare(
      `SELECT e.* FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
       WHERE e.status = 'active' AND e.next_run_at <= ? AND s.status = 'active'
       ORDER BY e.next_run_at LIMIT ?`,
    )
      .bind(t, limit)
      .all<Enrollment>()
  ).results;
  let sent = 0;
  for (const e of due) {
    // Claim with a lease so an overlapping run can't double-send.
    const lease = now() + 10 * 60_000;
    const claim = await env.DB.prepare('UPDATE enrollments SET next_run_at = ? WHERE id = ? AND next_run_at = ? AND status = ?')
      .bind(lease, e.id, e.next_run_at, 'active')
      .run();
    if (!claim.meta.changes) continue;
    try {
      if (await advance(env, e, lease)) sent++;
    } catch (err) {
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
       data=CASE WHEN ? THEN '{}' ELSE data END, updated_at=?
     WHERE id=? AND status='active' AND next_run_at=?`,
  ).bind(exhausted ? 'exited' : 'active', exhausted ? `failed: ${reason}` : null, exhausted ? null : t + RETRY_MS,
    exhausted ? 1 : 0, t, e.id, lease).run();
}

async function advance(env: Env, e: Enrollment, lease: number): Promise<boolean> {
  const seq = await env.DB.prepare('SELECT * FROM sequences WHERE id = ?').bind(e.sequence_id).first<Sequence>();
  const contact = await env.DB.prepare('SELECT * FROM contacts WHERE id = ?').bind(e.contact_id).first<Contact>();
  if (!seq || !contact) return false;
  const product = await getProductById(env, seq.product_id);
  if (!product) return false;
  const steps = await listSteps(env, seq.id);
  const step = steps.find((s) => s.position > e.last_position);
  if (!step) {
    await env.DB.prepare("UPDATE enrollments SET status='completed', next_run_at=NULL, data='{}', updated_at=? WHERE id=?").bind(now(), e.id).run();
    return false;
  }
  const attrs = parseJson<Record<string, unknown>>(contact.attributes, {});
  const variant = step.variant_from && attrs[step.variant_from] != null ? String(attrs[step.variant_from]) : undefined;
  const res = await sendEmail(env, product, {
    template: step.template_key,
    contact,
    variant,
    data: parseJson(e.data, {}),
    enrollmentId: e.id,
    stepId: step.id,
  });
  if (res.status === 'failed') {
    await retryStep(env, e, lease, res.reason ?? 'Email delivery failed');
    return false;
  }
  if (res.status === 'suppressed' && (res.reason === 'unsubscribed' || res.reason === 'bounce' || res.reason === 'complaint')) {
    await exitEnrollment(env, e.id, res.reason);
    return false;
  }
  const sentAt = now();
  const next = steps.find((s) => s.position > step.position);
  await env.DB.prepare(
    `UPDATE enrollments SET last_step_id=?, last_position=?, last_sent_at=?, attempts=0, status=?, next_run_at=?,
       data = CASE WHEN ? THEN data ELSE '{}' END, updated_at=? WHERE id=?`,
  )
    .bind(step.id, step.position, sentAt, next ? 'active' : 'completed', next ? sentAt + next.delay_minutes * 60_000 : null, next ? 1 : 0, sentAt, e.id)
    .run();
  return res.status === 'sent';
}
