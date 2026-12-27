import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env } from '../env';
import { sha256 } from '../lib/util';
import { receiveEmail } from '../services/inbox';
import { prepareForwards, recordForwards } from '../services/inboxForwarding';
import { notifyInbox } from '../services/inboxPush';

export const inboxRelay = new Hono<{ Bindings: Env }>();

const authenticate: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const projectId = c.req.param('projectId');
  const secret = c.req.header('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!secret) return c.text('Unauthorized', 401);
  const relay = await c.env.DB.prepare('SELECT 1 FROM project_inbox_relays WHERE product_id = ? AND secret_hash = ?')
    .bind(projectId, await sha256(secret)).first();
  if (!relay) return c.text('Unauthorized', 401);
  await next();
};

inboxRelay.post('/:projectId/forward-results', authenticate, bodyLimit({ maxSize: 4096 }), async (c) => {
  const report = await c.req.json().catch(() => null);
  if (typeof report?.id !== 'string' || !Array.isArray(report.results) || !report.results.length || report.results.length > 5
    || !report.results.every((r: any) => typeof r?.destination === 'string' && typeof r.ok === 'boolean')) {
    return c.text('Invalid forwarding result', 400);
  }
  await recordForwards(c.env, c.req.param('projectId'), report.id, report.results);
  return c.body(null, 204);
});

inboxRelay.post('/:projectId', authenticate, bodyLimit({ maxSize: 25 * 1024 * 1024 }), async (c) => {
  const projectId = c.req.param('projectId');
  const to = c.req.header('x-mailroom-to');
  const from = c.req.header('x-mailroom-from');
  const raw = c.req.raw.body;
  if (!to || from === undefined || !raw) return c.text('Missing email envelope or body', 400);
  let rejected = false;
  const receipt = await receiveEmail(c.env, { to, from, raw, setReject: () => { rejected = true; } }, projectId);
  if (rejected) return c.text('Address does not exist', 422);
  if (!receipt) return c.body(null, 204);
  if (c.env.INBOX_PUSH_KEYS) {
    const notification = notifyInbox(c.env, receipt);
    try { c.executionCtx.waitUntil(notification); }
    catch { await notification; } // Direct invocations may omit the execution context.
  }
  // Old relays accept 204 and store mail normally. Only upgraded relays receive addresses.
  const version = c.req.header('x-mailroom-forwarding');
  const mode = version === '1' ? 'pending' : version === 'blocked' ? 'skipped' : 'relay_upgrade';
  try {
    const destinations = await prepareForwards(c.env, receipt, from, mode);
    if (destinations.length) return c.json({ id: receipt.id, destinations }, 200, { 'Cache-Control': 'no-store' });
  } catch {
    console.error('Inbox relay forwarding unavailable');
  }
  return c.body(null, 204);
});
