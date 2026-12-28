import type { Contact, Env, Product } from '../env';
import { HttpError, isEmail, newId, normalizeEmail, now } from '../lib/util';
import { segmentQuery, type Filters } from './segments';

export const MAX_CSV = 1_048_576;
const columns = ['email', 'external_id', 'locale', 'attributes', 'unsubscribed_all', 'suppressed', 'explicit_topics_only'];
const formula = /^[\s\u0000-\u001f]*[=+\-@]/;

function csvRows(csv: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  const malformed = () => new HttpError(400, `Check the quotes in record ${rows.length + 1}.`);
  for (let i = 0; i <= csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch === undefined) throw malformed();
      if (ch !== '"') cell += ch;
      else if (csv[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',' || ch === '\r' || ch === '\n' || ch === undefined) {
      row.push(cell);
      if (row.length > 100) throw new HttpError(400, 'Use up to 100 columns.');
      cell = '';
      closed = false;
      if (ch === ',') continue;
      if (ch === '\r' && csv[i + 1] === '\n') i++;
      if (row.some(v => v.trim())) rows.push(row);
      if (rows.length > 1001) throw new HttpError(400, 'Import up to 1,000 contacts per file.');
      row = [];
    } else if (ch === '"' && !cell && !closed) quoted = true;
    else if (ch === '"' || closed) throw malformed();
    else cell += ch;
  }
  return rows;
}

export function readContacts(csv: string) {
  if (new TextEncoder().encode(csv).length > MAX_CSV || csv.includes('\0')) {
    throw new HttpError(400, 'Upload a UTF-8 CSV file of up to 1 MiB.');
  }
  const [header, ...rows] = csvRows(csv.replace(/^\uFEFF/, ''));
  const keys = header?.map(s => s.trim());
  if (!keys?.includes('email') || keys.some(k => !k || k.length > 100) || new Set(keys).size !== keys.length || !rows.length) {
    throw new HttpError(400, 'Use unique column names including email, then add at least one contact.');
  }
  const emails = new Set<string>();
  const ids = new Set<string>();
  return rows.map((row, i) => {
    const invalid = (msg: string) => new HttpError(400, `Record ${i + 2} · ${msg}`);
    if (row.length !== keys.length) throw invalid('Column count differs from the header.');
    const values: Record<string, string> = Object.create(null);
    keys.forEach((key, j) => {
      const value = row[j].trim();
      values[key] = value.startsWith("'") && formula.test(value.slice(1)) ? value.slice(1) : value;
    });
    const email = normalizeEmail(values.email);
    if (!isEmail(email) || email.length > 320 || /[<>,;\r\n]/.test(email) || emails.has(email)) throw invalid('Invalid or duplicate email.');
    emails.add(email);
    const external = values.external_id || null;
    if (external && (external.length > 255 || ids.has(external))) throw invalid('Invalid or duplicate external ID.');
    if (external) ids.add(external);
    if (values.locale && !/^[a-z0-9_-]{1,35}$/i.test(values.locale)) throw invalid('Invalid locale.');
    let attributes: Record<string, unknown>;
    try {
      attributes = JSON.parse(values.attributes || '{}');
      if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) throw new Error();
    } catch { throw invalid('Attributes must be a JSON object.'); }
    for (const key of keys) {
      if (columns.includes(key) || !values[key]) continue;
      if (Object.hasOwn(attributes, key)) throw invalid('Duplicate attribute.');
      Object.defineProperty(attributes, key, { value: values[key], enumerable: true });
    }
    const flags = [values.unsubscribed_all || '0', values.suppressed || '0', values.explicit_topics_only || '0'];
    if (flags.some(flag => !/^(?:0|1|false|true)$/i.test(flag))) throw invalid('Use 1 or 0 for subscription flags.');
    return { id: newId('con'), email, external, locale: values.locale || null, attributes,
      explicit: Number(/^(?:1|true)$/i.test(flags[2])),
      unsubscribed: Number(flags.slice(0, 2).some(flag => /^(?:1|true)$/i.test(flag))) };
  });
}

export async function importContacts(env: Env, pid: string, csv: string, allowExternalIds: boolean) {
  const entries = readContacts(csv);
  // An external ID can become a signed sign-in link. Only project managers
  // can supply application identities, even when importing a brand new email.
  if (!allowExternalIds && entries.some(e => e.external)) {
    throw new HttpError(403, 'Only project managers can import external IDs. Remove that column to import as an editor.');
  }
  const t = now();
  // One transaction for the entire file. Never move an external ID to another
  // address or replace an existing ID. A collision rolls back all earlier rows.
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < entries.length; i += 100) {
    statements.push(env.DB.prepare(`INSERT INTO contacts
      (id,product_id,email,external_id,locale,attributes,unsubscribed_all,explicit_topics_only,created_at,updated_at)
      SELECT value->>'$.id', ?, value->>'$.email', value->>'$.external', value->>'$.locale',
        value->'$.attributes', value->>'$.unsubscribed', value->>'$.explicit', ?, ? FROM json_each(?) WHERE true
      ON CONFLICT(product_id,email) DO UPDATE SET
        campaign_only=0,
        email=CASE WHEN contacts.external_id IS NOT NULL AND excluded.external_id IS NOT NULL
          AND contacts.external_id<>excluded.external_id THEN NULL ELSE contacts.email END,
        external_id=COALESCE(contacts.external_id,excluded.external_id),
        locale=COALESCE(excluded.locale,contacts.locale),
        attributes=json_patch(contacts.attributes,excluded.attributes),
        unsubscribed_all=max(contacts.unsubscribed_all,excluded.unsubscribed_all),
        explicit_topics_only=max(contacts.explicit_topics_only,excluded.explicit_topics_only),
        updated_at=excluded.updated_at`).bind(pid, t, t, JSON.stringify(entries.slice(i, i + 100))));
  }
  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (error instanceof Error && /constraint/i.test(error.message)) {
      throw new HttpError(409, 'External ID and email disagree with an existing contact. No changes were made.');
    }
    throw error;
  }
  return entries.length;
}

function encodeRow(cells: (string | number | null)[]) {
  // Neutralize formulas even for attackers who control the first non-space character.
  return cells.map(v => {
    const s = String(v ?? '');
    return '"' + (formula.test(s) || /^[\t\r\n]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  }).join(',') + '\r\n';
}

export function exportContacts(env: Env, p: Product, filters: Filters) {
  const { where, args } = segmentQuery(p, filters);
  const encoder = new TextEncoder();
  let after = '';
  return new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(encoder.encode(encodeRow(columns))); },
    async pull(controller) {
      const { results } = await env.DB.prepare(`SELECT c.*, EXISTS(
        SELECT 1 FROM suppressions s WHERE s.email=c.email AND s.product_id IN ('*',c.product_id)
        ) AS suppressed FROM contacts c WHERE ${where} AND c.email>? ORDER BY c.email LIMIT 250`)
        .bind(...args, after).all<Contact & { suppressed: number }>();
      for (const c of results) {
        controller.enqueue(encoder.encode(encodeRow([c.email,c.external_id,c.locale,c.attributes,c.unsubscribed_all,c.suppressed,c.explicit_topics_only ?? 0])));
        after = c.email;
      }
      if (results.length < 250) controller.close();
    },
  });
}
