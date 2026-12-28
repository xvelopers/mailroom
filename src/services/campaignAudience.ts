import type { Env } from '../env';
import { HttpError, isEmail, normalizeEmail, sha256 } from '../lib/util';
import { readContacts } from './contactCsv';
import { integration, type AudienceConnection } from './integrations';

export type ExternalAudience = { kind: 'csv'; csv: string } | { kind: 'app'; segment?: string }
  | { kind: 'direct'; recipients: AudienceRow[] };
export type AudienceRow = {
  email: string;
  locale?: string | null;
  attributes?: Record<string, unknown>;
  excluded?: string;
};

const invalid = () => new HttpError(502, 'The connected app returned an invalid audience. Check the audience endpoint.');
const oversized = () => new HttpError(400, 'Audience too large. Use up to 10,000 app recipients and fewer personalization fields.');
const encoder = new TextEncoder();

async function callApp(app: AudienceConnection, payload: object, signal: AbortSignal) {
  try {
    const response = await fetch(app.url, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + app.token, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok || !response.body) throw invalid();
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
    let text = '', size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1_048_576) {
        await reader.cancel();
        throw invalid();
      }
      text += decoder.decode(value, { stream: true });
    }
    const result = JSON.parse(text + decoder.decode());
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalid();
    return result as Record<string, unknown>;
  } catch {
    // Never echo a remote body, URL or bearer credential in dashboard errors.
    throw new HttpError(502, 'Could not load the connected audience. Check the app connection and try again.');
  }
}

export function directRecipients(value: unknown): AudienceRow[] {
  if (!Array.isArray(value) || !value.length || value.length > 10000) {
    throw new HttpError(422, 'Provide 1 to 10,000 direct recipients.', 'invalid_recipients');
  }
  const emails = new Set<string>();
  return value.map((recipient, index) => {
    const row = typeof recipient === 'string' ? { email: recipient } : recipient;
    const email = normalizeEmail(typeof row?.email === 'string' ? row.email : '');
    if (!isEmail(email) || email.length > 320 || /[<>,;\x00-\x1f\x7f]/.test(email) || emails.has(email) ||
        Object.keys(row).some(k => !['email', 'locale', 'attributes'].includes(k)) ||
        (row.locale !== undefined && (typeof row.locale !== 'string' || !/^[a-z0-9_-]{1,35}$/i.test(row.locale))) ||
        (row.attributes !== undefined && (!row.attributes || typeof row.attributes !== 'object' || Array.isArray(row.attributes)))) {
      throw new HttpError(422, 'Invalid or duplicate recipient at position ' + (index + 1), 'invalid_recipient');
    }
    emails.add(email);
    return { email, locale: row.locale, attributes: row.attributes };
  });
}

async function listApp(app: AudienceConnection, topic: string | null, segment?: string) {
  const rows: AudienceRow[] = [];
  const emails = new Set<string>();
  const cursors = new Set<string>();
  const signal = AbortSignal.timeout(20000);
  let cursor: string | null = null;
  let bytes = 0;
  do {
    const data = await callApp(app, { action: 'list', topic, segment, cursor, limit: 500 }, signal);
    // Older connectors might silently ignore a filter and return every subscriber.
    if (segment && data.segment !== segment) throw invalid();
    if (!Array.isArray(data.recipients) || data.recipients.length > 500) throw invalid();
    for (const item of data.recipients) {
      if (!item || typeof item.email !== 'string' || typeof item.subscribed !== 'boolean') throw invalid();
      const email = normalizeEmail(item.email);
      if (!isEmail(email) || email.length > 320 || /[<>,;\r\n]/.test(email) || emails.has(email)) throw invalid();
      emails.add(email);
      const { locale, attributes } = item;
      if (locale != null && (typeof locale !== 'string' || !/^[a-z0-9_-]{1,35}$/i.test(locale))) throw invalid();
      if (attributes != null && (typeof attributes !== 'object' || Array.isArray(attributes))) throw invalid();
      const row = { email, locale, attributes, excluded: item.subscribed ? undefined : 'Not subscribed in app' };
      bytes += encoder.encode(JSON.stringify(row)).length + 1;
      if (bytes > 1_800_000 || emails.size > 10000) throw oversized();
      rows.push(row);
    }
    const next = data.next_cursor;
    if (next == null) break;
    if (typeof next !== 'string' || !next || next.length > 512 || cursors.has(next) || !data.recipients.length) throw invalid();
    cursors.add(next);
    if (cursors.size >= 40) throw oversized();
    cursor = next;
  } while (cursor);
  if (!rows.length) throw new HttpError(400, 'The connected app returned no recipients.');
  return rows;
}

export async function snapshotAudience(env: Env, pid: string, topic: string | null, source: ExternalAudience) {
  const app = integration(env, pid).audience;
  let rows: AudienceRow[];
  let endpoint: string | undefined;
  if (source.kind === 'direct') {
    rows = source.recipients;
  } else if (source.kind === 'csv') {
    rows = readContacts(source.csv).map(({ email, locale, attributes, unsubscribed, explicit }) => ({
      email, locale, attributes, excluded: unsubscribed ? 'Opted out in CSV' : explicit ? 'Topic-specific consent only' : undefined,
    }));
  } else {
    if (!app) throw new HttpError(400, 'Set up the audience connection under Integrations first.');
    endpoint = await sha256(app.url);
    rows = await listApp(app, topic, source.segment);
  }
  // The snapshot is one bounded D1 parameter, never a set of client-provided SQL filters.
  const json = JSON.stringify(rows);
  if (encoder.encode(json).length > 1_850_000) throw new HttpError(400, 'Reduce the audience size or remove extra columns.');
  const name = source.kind === 'csv' ? 'One-time CSV' : source.kind === 'direct' ? 'Direct recipients'
    : 'Connected app · ' + new URL(app!.url).hostname + (source.segment ? ' · ' + source.segment : '');
  return { json, endpoint, name };
}

// Only a previously reviewed address can pass this check. Pin the destination
// to the same endpoint even when the operator rotates the bearer token.
export async function recheckAudience(env: Env, pid: string, endpoint: string, topic: string | null, emails: string[], segment?: string) {
  const app = integration(env, pid).audience;
  if (!app || await sha256(app.url) !== endpoint) throw invalid();
  const data = await callApp(app, { action: 'check', topic, segment, emails }, AbortSignal.timeout(8000));
  if (segment && data.segment !== segment) throw invalid();
  if (!Array.isArray(data.eligible) || data.eligible.some(email => typeof email !== 'string' || !emails.includes(email))) throw invalid();
  return new Set<string>(data.eligible);
}
