import type { Contact, Env, Product, Template, TemplateVariant } from '../env';
import { HttpError, now, sha256 } from '../lib/util';
import { recheckAudience, snapshotAudience, type AudienceRow, type ExternalAudience } from './campaignAudience';
import { requireDeclared } from './events';
import { getProductById } from './products';
import { audience, exclusions, listSegments, segmentQuery, type Filters } from './segments';
import { sendEmail } from './send';
import { listVariants, requireTemplate } from './templates';

interface Content {
  template: Template;
  variants: TemplateVariant[];
  explicit?: boolean;
  source?: ExternalAudience['kind'];
  appSegment?: string;
  endpoint?: string;
}

export interface Campaign {
  id: string;
  product_id: string;
  name: string;
  segment_name: string;
  filters: string;
  template_key: string;
  content: string;
  variant_a: string;
  variant_b: string | null;
  goal: string | null;
  track: number;
  status: 'draft' | 'scheduled' | 'running' | 'completed' | 'cancelled';
  scheduled_at: number | null;
  audience_error: string | null;
  progress_batch: number;
  created_at: number;
  updated_at: number;
}

export async function listCampaigns(env: Env, pid: string, page: number) {
  return (await env.DB.prepare(`SELECT id,name,status,segment_name,scheduled_at,created_at,
    (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id=c.id AND r.status='sent') AS sent
    FROM campaigns c WHERE product_id=? ORDER BY created_at DESC,id LIMIT 26 OFFSET ?`)
    .bind(pid, page * 25).all<Pick<Campaign, 'id' | 'name' | 'status' | 'segment_name' | 'scheduled_at' | 'created_at'> & { sent: number }>()).results;
}

export async function getCampaign(env: Env, pid: string, id: string) {
  const campaign = await env.DB.prepare('SELECT * FROM campaigns WHERE id=? AND product_id=?').bind(id, pid).first<Campaign>();
  if (!campaign) throw new HttpError(404, 'Campaign not found.');
  return campaign;
}

interface Draft {
  nonce: string;
  name: string;
  segment: string;
  template: string;
  a: string;
  b: string;
  goal: string;
  track: boolean;
  explicit: boolean;
  external?: ExternalAudience;
}

export async function createCampaign(env: Env, p: Product, input: Draft) {
  if (!/^draft_[a-z0-9]{20}$/.test(input.nonce)) throw new HttpError(400, 'Reopen the campaign form before creating a draft.');
  if (!input.name || input.name.length > 100) throw new HttpError(400, 'Enter a campaign name of up to 100 characters.');
  const template = await requireTemplate(env, p.id, input.template);
  if (template.stream !== 'updates') throw new HttpError(400, 'Campaigns can only send updates.');
  if (input.goal) await requireDeclared(env, p.id, [input.goal], 'Campaign');
  const variants = (await listVariants(env, template.id)).filter(v => v.variant === input.a || v.variant === input.b);
  if (!input.a || !variants.some(v => v.variant === input.a) || (input.b && (!variants.some(v => v.variant === input.b) || input.a === input.b))) {
    throw new HttpError(400, 'Choose an existing variant and a different second variant for a split test.');
  }
  const explicit = Boolean(template.topic && input.explicit);
  const external = input.external;
  if (external && input.segment) throw new HttpError(400, 'Choose just one audience source.');
  // A retry reopens the original snapshot, even if the app audience has changed.
  const id = 'cmp_' + (await sha256(JSON.stringify([p.id, input]))).slice(0, 32);
  if (await env.DB.prepare('SELECT 1 FROM campaigns WHERE id=? AND product_id=?').bind(id, p.id).first()) return { id, created: false };
  const snapshot = external ? await snapshotAudience(env, p.id, template.topic, external) : null;
  const content = JSON.stringify({ template: { ...template, sample_data: '{}' }, variants, explicit,
    source: external?.kind, endpoint: snapshot?.endpoint, appSegment: external?.kind === 'app' ? external.segment : undefined });
  if (new TextEncoder().encode(content).length > 1_500_000) throw new HttpError(400, 'Shorten the template before scheduling.');
  const segment = snapshot ? { name: snapshot.name, filters: '{}' } : audience(await listSegments(env, p.id), input.segment);
  const t = now();
  const filter = segmentQuery(p, JSON.parse(segment.filters), t);
  const blocked = exclusions(template.topic, explicit);
  const recipients = snapshot
    ? `SELECT c.id,c.email,j.value AS data,COALESCE(j.value->>'$.excluded',${blocked.sql}) AS reason
       FROM json_each(?) j JOIN contacts c ON c.product_id=? AND c.email=(j.value->>'$.email')`
    : `SELECT c.id,c.email,NULL AS data,${blocked.sql} AS reason FROM contacts c WHERE ${filter.where}`;
  // One transaction fixes the exact audience, exclusions and assignment shown at review.
  // Random ordering within each partition balances eligible arms to within one person.
  const statements = [
    env.DB.prepare(`INSERT INTO campaigns
      (id,product_id,name,segment_name,filters,template_key,content,variant_a,variant_b,goal,track,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, p.id, input.name, segment.name, segment.filters, template.key, content, input.a, input.b || null, input.goal || null, Number(input.track), t, t),
    // A one-time identity supports opt-outs without editing an existing profile
    // or joining the saved audience. Keep personalization on this draft only.
    ...(snapshot ? [env.DB.prepare(`INSERT INTO contacts(id,product_id,email,created_at,updated_at,campaign_only)
      SELECT 'con_'||lower(hex(randomblob(10))),?,value->>'$.email',?,?,1 FROM json_each(?) WHERE true
      ON CONFLICT(product_id,email) DO NOTHING`).bind(p.id, t, t, snapshot.json)] : []),
    env.DB.prepare(`INSERT INTO campaign_recipients (campaign_id,contact_id,email,variant,status,reason,audience_data)
      SELECT ?,id,email,${input.b ? 'CASE WHEN row_number() OVER (PARTITION BY reason IS NULL ORDER BY random()) % 2=1 THEN ? ELSE ? END' : '?'},
        CASE WHEN reason IS NULL THEN 'pending' ELSE 'excluded' END,reason,data
      FROM (${recipients})`)
      .bind(id, input.a, ...(input.b ? [input.b] : []), ...blocked.args, ...(snapshot ? [snapshot.json, p.id] : filter.args)),
  ];
  try {
    await env.DB.batch(statements);
    return { id, created: true };
  } catch (error) {
    const saved = await env.DB.prepare('SELECT 1 FROM campaigns WHERE id=? AND product_id=?').bind(id, p.id).first();
    if (!saved) throw error;
    return { id, created: false };
  }
}

export async function scheduleCampaign(env: Env, pid: string, id: string, when: number) {
  const t = now();
  if (!Number.isSafeInteger(when) || when < t - 60_000 || when > 8_640_000_000_000_000) throw new HttpError(400, 'Choose a future time in UTC.');
  const result = await env.DB.prepare(`UPDATE campaigns SET status='scheduled', scheduled_at=?, updated_at=?
    WHERE id=? AND product_id=? AND status='draft'
    AND EXISTS (SELECT 1 FROM campaign_recipients WHERE campaign_id=campaigns.id AND status='pending')
    AND (variant_b IS NULL OR (SELECT COUNT(*) FROM campaign_recipients WHERE campaign_id=campaigns.id AND status='pending') >= 2)`)
    .bind(Math.max(t, when), t, id, pid).run();
  if (result.meta.changes) return true;
  const existing = await getCampaign(env, pid, id);
  if (existing.status === 'cancelled') throw new HttpError(409, 'This campaign was cancelled.');
  if (existing.status === 'draft') throw new HttpError(409, 'Schedule a draft with eligible recipients. A split test needs two recipients.');
  return false;
}

export async function cancelCampaign(env: Env, pid: string, id: string) {
  const [result] = await env.DB.batch([
    env.DB.prepare(`UPDATE campaigns SET status='cancelled',updated_at=?
      WHERE product_id=? AND id=? AND status IN ('draft','scheduled','running')`).bind(now(), pid, id),
    env.DB.prepare(`UPDATE campaign_recipients SET status='cancelled' WHERE campaign_id=? AND status='pending'
      AND EXISTS (SELECT 1 FROM campaigns WHERE product_id=? AND id=? AND status='cancelled')`).bind(id, pid, id),
  ]);
  if (!result.meta.changes && (await getCampaign(env, pid, id)).status !== 'cancelled') {
    throw new HttpError(409, 'This campaign already finished.');
  }
}

interface Recipient {
  contact_id: string;
  audience_data?: string | null;
  email: string;
  variant: string;
  status: string;
  reason: string | null;
}

export async function campaignExclusions(env: Env, c: Campaign) {
  return (await env.DB.prepare(`SELECT reason, COUNT(*) AS count FROM campaign_recipients
    WHERE campaign_id=? AND status='excluded' GROUP BY reason ORDER BY count DESC, reason`)
    .bind(c.id).all<{ reason: string; count: number }>()).results;
}

export async function campaignRecipients(env: Env, c: Campaign, page: number, view = 'all') {
  const filter = view === 'excluded' ? "AND r.status='excluded'" :
    view === 'eligible' ? "AND r.status<>'excluded'" :
    view === 'skipped' ? "AND r.status='suppressed'" : '';
  return (await env.DB.prepare(`SELECT r.contact_id,r.email,r.variant,r.status,r.reason,m.status AS delivery
    FROM campaign_recipients r LEFT JOIN messages m ON m.id=r.message_id AND m.product_id=?
    WHERE r.campaign_id=? ${filter} ORDER BY r.email LIMIT 26 OFFSET ?`)
    .bind(c.product_id, c.id, page * 25).all<Recipient & { delivery: string | null }>()).results;
}

export interface Metrics {
  variant: string;
  eligible: number;
  pending: number;
  excluded: number;
  sent: number;
  delivered: number;
  failed: number;
  suppressed: number;
  uncertain: number;
  opened: number;
  clicked: number;
  converted: number;
}

// Each goal occurrence belongs to the most recent successful campaign for that goal
// and contact over seven days. Multiple events still count as one conversion per person.
export async function campaignMetrics(env: Env, c: Campaign) {
  return (await env.DB.prepare(`SELECT r.variant, SUM(r.status<>'excluded') AS eligible,
    SUM(r.status='excluded') AS excluded, SUM(r.status IN ('sending','pending')) AS pending,
    SUM(r.status='sent') AS sent, COUNT(CASE WHEN m.status='delivered' THEN 1 END) AS delivered,
    SUM(r.status='failed' OR COALESCE(m.status IN ('bounced','complained'),0)) AS failed,
    SUM(r.status='suppressed') AS suppressed, SUM(r.status='uncertain') AS uncertain,
    COUNT(g.opened_at) AS opened, COUNT(g.clicked_at) AS clicked,
    SUM(CASE WHEN r.status='sent' AND c.goal IS NOT NULL AND EXISTS (
      SELECT 1 FROM events e WHERE e.product_id=c.product_id AND e.contact_id=r.contact_id AND e.name=c.goal
      AND e.created_at>=r.claimed_at AND e.created_at<r.claimed_at+604800000
      AND NOT EXISTS (SELECT 1 FROM campaign_recipients later JOIN campaigns other ON other.id=later.campaign_id
        WHERE later.contact_id=r.contact_id AND later.status='sent' AND other.product_id=c.product_id AND other.goal=c.goal
        AND later.claimed_at>r.claimed_at AND later.claimed_at<=e.created_at)
    ) THEN 1 ELSE 0 END) AS converted
    FROM campaigns c JOIN campaign_recipients r ON r.campaign_id=c.id
    LEFT JOIN messages m ON m.id=r.message_id AND m.product_id=c.product_id
    LEFT JOIN message_engagement g ON g.message_id=m.id AND g.product_id=c.product_id
    WHERE c.product_id=? AND c.id=? GROUP BY r.variant ORDER BY r.variant`)
    .bind(c.product_id, c.id).all<Metrics>()).results;
}

async function dispatch(env: Env, p: Product, campaign: Campaign, content: Content, filters: Filters, r: Recipient, permitted: boolean) {
  // Always claim before contacting SES. Concurrent cron invocations and cancellation
  // cannot claim a pending recipient twice, even if a network response is lost.
  const claim = await env.DB.prepare(`UPDATE campaign_recipients SET status='sending',claimed_at=?
    WHERE campaign_id=? AND contact_id=? AND status='pending'
    AND EXISTS (SELECT 1 FROM campaigns WHERE id=? AND status='running')`)
    .bind(now(), campaign.id, r.contact_id, campaign.id).run();
  if (!claim.meta.changes) return false;
  const filter = content.source ? { where: 'c.product_id=?', args: [p.id] } : segmentQuery(p, filters);
  const blocked = exclusions(content.template.topic, content.explicit);
  const contact = await env.DB.prepare(`SELECT c.* FROM contacts c WHERE c.id=? AND c.email=? AND ${filter.where}
    AND (${blocked.sql}) IS NULL AND EXISTS (SELECT 1 FROM campaigns WHERE id=? AND status='running')`)
    .bind(r.contact_id, r.email, ...filter.args, ...blocked.args, campaign.id).first<Contact>();
  let status = 'suppressed';
  let reason: string | null = 'No longer eligible';
  let message: string | null = null;
  if (contact && permitted) {
    try {
      if (r.audience_data) {
        const row: AudienceRow = JSON.parse(r.audience_data);
        contact.locale = row.locale || contact.locale;
        contact.attributes = JSON.stringify({ ...JSON.parse(contact.attributes), ...row.attributes,
          email: contact.email, id: contact.external_id });
      }
      const result = await sendEmail(env, p, {
        template: campaign.template_key, campaignContent: content, contact,
        variant: r.variant, track: Boolean(campaign.track),
      });
      status = result.status;
      message = result.id;
      reason = status === 'failed' ? 'Check delivery logs' : status === 'suppressed' ? 'No longer eligible' : null;
    } catch (e) {
      status = e instanceof HttpError ? 'failed' : 'uncertain';
      reason = status === 'failed' ? 'Could not render message' : 'Check delivery logs before resending';
    }
  }
  await env.DB.prepare(`UPDATE campaign_recipients SET status=?,reason=?,message_id=?
    WHERE campaign_id=? AND contact_id=? AND status='sending'`)
    .bind(status, reason, message, campaign.id, r.contact_id).run();
  return true;
}

export const BATCH_SIZE = 8;

/** Called by the minute cron. Rotate between due campaigns, sharing one paced SES budget. */
export async function processCampaigns(env: Env) {
  const t = now();
  // Never retry an interrupted delivery automatically. SES may have accepted it.
  await env.DB.prepare(`UPDATE campaign_recipients SET status='uncertain',reason='Check delivery logs before resending'
    WHERE status='sending' AND claimed_at<?`).bind(t - 15 * 60_000).run();
  const lease = await env.DB.prepare(`UPDATE campaign_clock SET next_at=? WHERE id=1 AND next_at<=?
    AND EXISTS (SELECT 1 FROM campaigns WHERE status IN ('scheduled','running') AND scheduled_at<=?)`)
    .bind(t + 55_000, t, t).run();
  if (!lease.meta.changes) return 0;
  const campaign = await env.DB.prepare(`UPDATE campaigns SET status='running',updated_at=? WHERE id=(
    SELECT id FROM campaigns WHERE status IN ('scheduled','running') AND scheduled_at<=?
    ORDER BY updated_at,scheduled_at,id LIMIT 1) RETURNING *`).bind(t, t).first<Campaign>();
  if (!campaign) return 0;
  const p = await getProductById(env, campaign.product_id);
  if (!p) return 0;
  const content: Content = JSON.parse(campaign.content);
  const filters: Filters = JSON.parse(campaign.filters);
  const pending = (await env.DB.prepare(`SELECT contact_id,email,variant,audience_data FROM campaign_recipients
    WHERE campaign_id=? AND status='pending' ORDER BY contact_id LIMIT ?`)
    .bind(campaign.id, BATCH_SIZE).all<Recipient>()).results;
  let eligible: Set<string> | undefined;
  if (content.source === 'app' && pending.length) {
    try {
      eligible = await recheckAudience(env, p.id, content.endpoint!, content.template.topic, pending.map(r => r.email), content.appSegment);
    } catch {
      // No claims were made. Retry the consent check on a later cron tick.
      await env.DB.prepare("UPDATE campaigns SET audience_error=? WHERE id=? AND status='running'")
        .bind('Waiting for the connected app to confirm subscriptions. Mailroom will retry automatically.', campaign.id).run();
      return 0;
    }
    if (campaign.audience_error) await env.DB.prepare('UPDATE campaigns SET audience_error=NULL WHERE id=?').bind(campaign.id).run();
  }
  let processed = 0;
  for (const recipient of pending) {
    if (processed) await new Promise(resolve => setTimeout(resolve, 1050));
    if (now() - t > 50_000 || !await dispatch(env, p, campaign, content, filters, recipient, !eligible || eligible.has(recipient.email))) break;
    processed++;
  }
  // Updating the batch counter and the final status together queues one durable
  // webhook for this batch, including when a previously interrupted claim expires.
  await env.DB.prepare(`UPDATE campaigns SET status=CASE WHEN EXISTS
    (SELECT 1 FROM campaign_recipients WHERE campaign_id=? AND status IN ('pending','sending'))
    THEN 'running' ELSE 'completed' END, updated_at=?, progress_batch=progress_batch+?
    WHERE id=? AND status='running'`).bind(campaign.id, now(), Number(processed > 0), campaign.id).run();
  return processed;
}
