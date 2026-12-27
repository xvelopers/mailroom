import type { Env, Stream } from '../env';

const DAY = 86_400_000;
export type Period = 7 | 30;
export const activityPeriod = (value: string | undefined): Period => value === '30' ? 30 : 7;

export async function getActivity(env: Env, period: Period, productId?: string) {
  const updatedAt = Date.now();
  const today = Math.floor(updatedAt / DAY);
  const since = (today - period + 1) * DAY;
  const filter = productId ? 'WHERE m.product_id = ? AND m.created_at >= ?' : 'WHERE m.created_at >= ?';
  const bindings = productId ? [productId, since] : [since];
  const [counts, recent] = await Promise.all([
    env.DB.prepare(`
      SELECT CAST(m.created_at / ${DAY} AS INTEGER) AS day, m.stream, m.status, count(*) AS count
      FROM messages m ${filter} GROUP BY day, m.stream, m.status
    `).bind(...bindings).all<{ day: number; stream: Stream | 'reply'; status: string; count: number }>(),
    env.DB.prepare(`
      SELECT m.id, m.subject, m.template_key, m.to_email, m.stream, m.status, m.created_at,
             p.slug AS product_slug, p.name AS product_name
      FROM messages m JOIN products p ON p.id = m.product_id ${filter}
      ORDER BY m.created_at DESC, m.id DESC LIMIT 6
    `).bind(...bindings).all<{
      id: string; subject: string | null; template_key: string | null; to_email: string;
      stream: Stream | 'reply'; status: string; created_at: number; product_slug: string; product_name: string;
    }>(),
  ]);
  const days = Array.from({ length: period }, (_, i) => ({ date: since + i * DAY, auth: 0, updates: 0, reply: 0 }));
  const totals = { sent: 0, delivered: 0, bounced: 0, complained: 0 };
  for (const { day, count, status, stream } of counts.results) {
    if (['sent', 'delivered', 'bounced', 'complained', 'delayed'].includes(status)) {
      totals.sent += count;
      const slot = days[day - since / DAY];
      if (slot) slot[stream] += count;
    }
    if (status === 'delivered' || status === 'bounced' || status === 'complained') totals[status] += count;
  }
  const resolved = totals.delivered + totals.bounced + totals.complained;
  return { updatedAt, period, days, ...totals, deliveryRate: resolved ? totals.delivered / resolved : null, recent: recent.results };
}

export type ActivityData = Awaited<ReturnType<typeof getActivity>>;
