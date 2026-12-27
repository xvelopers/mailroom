import { HttpError } from './util';

export interface DnsRecord {
  type: 'CNAME' | 'TXT' | 'MX';
  name: string;
  value: string;
  priority?: number;
  purpose: string;
  /** Preserve an existing record of this type, matching the version tag for TXT policies. */
  createOnlyIfMissing?: boolean;
}

export interface PushResult {
  record: DnsRecord;
  action: 'created' | 'exists' | 'skipped' | 'error';
  detail?: string;
}

export async function cf<T = unknown>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  }).catch(() => {
    throw new HttpError(502, 'Cloudflare could not be reached. Try again in a moment.', 'cf_unavailable');
  });
  const json = await res.json<{ success: boolean; result: T }>().catch(() => null);
  if ([401, 403, 404].includes(res.status)) {
    throw new HttpError(403, 'Cloudflare denied access. Reconnect in Project settings with an account that can manage this zone.', 'cf_access');
  }
  if (!res.ok || !json?.success) {
    throw new HttpError(502, 'Cloudflare could not complete the request. Check the zone’s DNS and Email Routing settings, then try again.', 'cf_error');
  }
  return json.result;
}

export interface CloudflareZone {
  id: string;
  name: string;
  account: { id: string; name: string };
}

export const cloudflareId = (id: string) => /^[a-f0-9]{32}$/i.test(id);
export const getZone = (token: string, id: string) => cf<CloudflareZone>(token, `/zones/${id}`);

export async function listProjectZones(token: string, domain: string) {
  const zones = await cf<CloudflareZone[]>(token, `/zones?name=${encodeURIComponent(domain)}&per_page=50`);
  return zones.filter((zone) => zone.name === domain && cloudflareId(zone.id) && cloudflareId(zone.account.id));
}

const normTxt = (s: string) => s.trim().replace(/"\s+"/g, '').replace(/^"|"$/g, '').trim();

export async function pushRecords(token: string, zoneId: string, records: DnsRecord[]): Promise<PushResult[]> {
  const results: PushResult[] = [];
  for (const r of records) {
    try {
      const existing = await cf<{ content: string }[]>(token, `/zones/${zoneId}/dns_records?type=${r.type}&name=${encodeURIComponent(r.name)}`);
      const same = existing.find((e) =>
        r.type === 'TXT' ? normTxt(e.content) === normTxt(r.value) : e.content.toLowerCase().replace(/\.$/, '') === r.value.toLowerCase(),
      );
      if (same) {
        results.push({ record: r, action: 'exists' });
        continue;
      }
      if (r.createOnlyIfMissing && existing.some((e) => r.type !== 'TXT' || sameTxtVersion(e.content, r.value))) {
        results.push({ record: r, action: 'skipped', detail: 'A record already exists here; left it untouched.' });
        continue;
      }
      if (r.type === 'CNAME' && existing.length) {
        results.push({ record: r, action: 'error', detail: 'A different CNAME already exists at this name.' });
        continue;
      }
      await cf(token, `/zones/${zoneId}/dns_records`, {
        method: 'POST',
        body: JSON.stringify({
          type: r.type,
          name: r.name,
          content: r.type === 'TXT' ? `"${normTxt(r.value)}"` : r.value,
          priority: r.priority,
          ttl: 1,
          proxied: false,
          comment: `mailroom: ${r.purpose}`,
        }),
      });
      results.push({ record: r, action: 'created' });
    } catch (e) {
      results.push({ record: r, action: 'error', detail: (e as Error).message });
    }
  }
  return results;
}

function sameTxtVersion(left: string, right: string) {
  const version = (value: string) => normTxt(value).split(';')[0].replace(/\s/g, '').toLowerCase();
  return version(left) === version(right);
}

// ---------- Email Routing (receiving mail at a project's own domain) ----------

export interface EmailRoutingSettings {
  enabled: boolean;
  /** ready, unconfigured, misconfigured, misconfigured/locked, unlocked */
  status: string;
}

interface CatchAllRule {
  enabled: boolean;
  actions: { type: string; value?: string[] }[];
}

export interface NamedRoutingRule extends CatchAllRule {
  id: string;
  name?: string;
  matchers: { type: string; field?: string; value?: string }[];
}

const CF_MX = /^route\d+\.mx\.cloudflare\.net\.?$/i;

export interface MxRecord {
  id: string;
  name: string;
  content: string;
  priority: number;
  ttl: number;
  comment?: string | null;
  tags?: string[];
}

/** MX records at the zone apex that aren't Email Routing's: Email Routing refuses to turn on while they exist. */
export async function foreignMx(token: string, zoneId: string, domain: string): Promise<MxRecord[]> {
  const records = await cf<MxRecord[]>(token, `/zones/${zoneId}/dns_records?type=MX&name.exact=${encodeURIComponent(domain)}&per_page=100`);
  if (records.length === 100) throw new HttpError(409, 'Review the MX records directly in Cloudflare before continuing.', 'cf_mx_limit');
  return records.filter((r) => r.name === domain && cloudflareId(r.id) && !CF_MX.test(r.content));
}

export const getEmailRouting = (token: string, zoneId: string) => cf<EmailRoutingSettings>(token, `/zones/${zoneId}/email/routing`);

/** Turns Email Routing on; Cloudflare adds its own MX, SPF and DKIM records to the zone. */
/**
 * Turn on Email Routing for `domain`. The zone's own domain uses /email/routing/enable; /email/routing/dns
 * only accepts subdomains of the zone (Cloudflare answers 2007 "must be a subdomains of …" for the apex).
 */
export const enableEmailRouting = (token: string, zone: { id: string; name: string }, domain: string) =>
  domain === zone.name
    ? cf(token, `/zones/${zone.id}/email/routing/enable`, { method: 'POST', body: '{}' })
    : cf(token, `/zones/${zone.id}/email/routing/dns`, { method: 'POST', body: JSON.stringify({ name: domain }) });

export const removeMx = (token: string, zoneId: string, records: MxRecord[]) =>
  cf(token, `/zones/${zoneId}/dns_records/batch`, { method: 'POST', body: JSON.stringify({ deletes: records.map(({ id }) => ({ id })) }) });

export const restoreMx = (token: string, zoneId: string, records: MxRecord[]) =>
  cf(token, `/zones/${zoneId}/dns_records/batch`, {
    method: 'POST',
    body: JSON.stringify({ posts: records.map(({ name, content, priority, ttl, comment, tags }) =>
      ({ type: 'MX', name, content, priority, ttl, comment: comment || undefined, tags })) }),
  });

/** Every address at the domain goes to `worker`. */
export const routeCatchAllToWorker = (token: string, zoneId: string, worker: string) =>
  cf(token, `/zones/${zoneId}/email/routing/rules/catch_all`, {
    method: 'PUT',
    body: JSON.stringify({ name: 'Mailroom inbox', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'worker', value: [worker] }] }),
  });

export const getCatchAll = (token: string, zoneId: string) =>
  cf<CatchAllRule>(token, `/zones/${zoneId}/email/routing/rules/catch_all`);

export const catchAllGoesTo = (rule: CatchAllRule, worker: string) =>
  rule.enabled && rule.actions.some((a) => a.type === 'worker' && a.value?.includes(worker));

export async function listRoutingRules(token: string, zoneId: string) {
  const rules = await cf<NamedRoutingRule[]>(
    token, `/zones/${zoneId}/email/routing/rules?per_page=1000`,
  );
  if (rules.length === 1000) throw new HttpError(409, 'Review this zone’s routing rules in Cloudflare before continuing.', 'cf_routing_limit');
  return rules;
}

export const redirectNamedRule = (token: string, zoneId: string, rule: NamedRoutingRule, worker: string) =>
  cf(token, `/zones/${zoneId}/email/routing/rules/${rule.id}`, {
    method: 'PUT',
    body: JSON.stringify({ name: rule.name || 'Mailroom inbox', enabled: true, matchers: rule.matchers, actions: [{ type: 'worker', value: [worker] }] }),
  });
