import type { Env, Product } from '../env';
import { parseJson } from '../lib/util';
import { listEventTypes } from './events';
import { loginSecretInfo } from './login';
import { fromAddress, listIdentities, templatesUsingLogin } from './products';
import { listSequences } from './sequences';
import { listTemplates } from './templates';

type Item = { ok: boolean; check: string; detail?: string; fix?: string };

/**
 * Is this product ready, and what's left? Built for coding agents (MCP get_status) and the
 * dashboard: every failing item says how to fix it.
 */
export async function productChecklist(env: Env, p: Product) {
  const [ids, templates, sequences, events, loginUsers, loginSecret, missing, gaps] = await Promise.all([
    listIdentities(env, p.id),
    listTemplates(env, p.id),
    listSequences(env, p.id),
    listEventTypes(env, p.id),
    templatesUsingLogin(env, p.id),
    loginSecretInfo(env, p.id),
    env.DB.prepare(`SELECT key FROM templates t WHERE product_id = ? AND NOT EXISTS
      (SELECT 1 FROM template_variants v WHERE v.template_id = t.id AND v.locale = ? COLLATE NOCASE)
      ORDER BY key`).bind(p.id, p.default_locale).all<{ key: string }>(),
    env.DB.prepare(`SELECT s.key, st.position, st.template_key, st.variant_from
      FROM sequences s JOIN sequence_steps st ON st.sequence_id = s.id
      WHERE s.product_id = ? AND st.variant_from IS NOT NULL AND st.variant_from != '' AND NOT EXISTS
      (SELECT 1 FROM templates t JOIN template_variants v ON v.template_id = t.id
       WHERE t.product_id = s.product_id AND t.key = st.template_key AND v.variant = 'default')
      ORDER BY s.key, st.position`).bind(p.id).all<{ key: string; position: number; template_key: string; variant_from: string }>(),
  ]);
  const items: Item[] = [];
  const unverified = ids.filter((i) => !i.verified).map((i) => i.domain);
  items.push({
    ok: ids.length === 2 && unverified.length === 0,
    check: 'Sending domains verified',
    detail: unverified.length ? `Not verified: ${unverified.join(', ')}` : ids.map((i) => i.domain).join(', '),
    fix: 'Someone with access to the domain adds the DNS records shown on the product page (Mailroom adds them itself when the domain is in its Cloudflare account). The Mailroom owner can send them a setup link. A product key can\'t do this.',
  });
  items.push({
    ok: !!p.preferences_url,
    check: 'Preferences URL set',
    detail: p.preferences_url || 'Not set: the "manage emails" link in updates emails falls back to Mailroom\'s plain English page.',
    fix: 'Build a signed-in page in the app (GET/PATCH /v1/contacts/:userId…), then PATCH /v1/product { preferences_url } or set it in the dashboard.',
  });
  // Only shown once the product uses sign-in links (or started setting them up).
  if (loginUsers.length || p.login_base_url || loginSecret.set) {
    const missing = [!p.login_base_url && 'login base URL', !loginSecret.set && 'signing secret'].filter(Boolean);
    items.push({
      ok: missing.length === 0,
      check: 'Sign-in links ready ({{ login_url }})',
      detail: missing.length
        ? `Missing: ${missing.join(', ')}`
        : `${p.login_base_url} · secret set${loginUsers.length ? ` · used in ${loginUsers.join(', ')}` : ''}`,
      fix: 'PATCH /v1/product { login_base_url }, then POST /v1/product/login-secret and store the secret in the app; the app endpoint verifies the signature (see the guide).',
    });
  }
  const auth = templates.filter((t) => t.stream === 'auth');
  items.push({
    ok: auth.length > 0,
    check: 'Auth templates exist',
    detail: auth.length ? auth.map((t) => t.key).join(', ') : 'None (needed for sign-in links, codes, resets).',
    fix: 'PUT /v1/templates/:key with stream "auth".',
  });
  items.push({
    ok: events.length > 0,
    check: 'Events declared',
    detail: events.length ? events.map((e) => e.name).join(', ') : 'None declared, so POST /v1/events rejects everything.',
    fix: 'PUT /v1/event-types/:name { description } for each moment the app reports.',
  });

  // Content problems.
  const missingDefault = missing.results.map((t) => t.key);
  items.push({
    ok: missingDefault.length === 0,
    check: `Every template has a ${p.default_locale} (default language) variant`,
    detail: missingDefault.length ? `Missing in: ${missingDefault.join(', ')}` : undefined,
    fix: `PUT /v1/templates/:key/variants/${p.default_locale}/:variant?`,
  });
  const emptySeq = sequences.filter((s) => s.status === 'active' && s.step_count === 0).map((s) => s.key);
  const variantGaps = gaps.results.map((st) =>
    `${st.key} step ${st.position} (${st.template_key}) has no "default" variant to fall back on when ${st.variant_from} doesn't match`);
  items.push({ ok: emptySeq.length === 0, check: 'Active sequences have emails', detail: emptySeq.length ? emptySeq.join(', ') : undefined, fix: 'PUT /v1/sequences/:key with steps, or pause it.' });
  if (variantGaps.length) items.push({ ok: false, check: 'Versioned steps have a fallback', detail: variantGaps.join('; '), fix: 'Add a variant named "default" to those templates.' });

  const unused = events.filter((e) => !sequences.some((s) => s.trigger_event === e.name || parseJson<string[]>(s.exit_events, []).includes(e.name)));
  const never = events.filter((e) => !e.received_count);
  const recent = (
    await env.DB.prepare("SELECT status, count(*) n FROM messages WHERE product_id = ? AND created_at > ? GROUP BY status")
      .bind(p.id, Date.now() - 86_400_000)
      .all<{ status: string; n: number }>()
  ).results;
  const lastFailures = (
    await env.DB.prepare("SELECT template_key, to_email, error, created_at FROM messages WHERE product_id = ? AND status IN ('failed','bounced','complained') ORDER BY created_at DESC LIMIT 5")
      .bind(p.id)
      .all()
  ).results;

  return {
    product: {
      slug: p.slug,
      name: p.name,
      domain: p.domain,
      default_locale: p.default_locale,
      preferences_url: p.preferences_url,
      login_base_url: p.login_base_url,
      senders: {
        auth: fromAddress(p, 'auth').header,
        updates: fromAddress(p, 'updates').header,
        reply_to: p.reply_to,
        note: 'Templates can override the name, the part before the @, and reply-to.',
      },
      sending_domains: ids.map((i) => ({ domain: i.domain, stream: i.stream, verified: !!i.verified })),
    },
    ready: items.every((i) => i.ok),
    checklist: items,
    events: events.map((e) => ({
      name: e.name,
      description: e.description,
      received: e.received_count,
      last_received_at: e.last_received_at,
      starts: sequences.filter((s) => s.trigger_event === e.name).map((s) => s.key),
      stops: sequences.filter((s) => parseJson<string[]>(s.exit_events, []).includes(e.name)).map((s) => s.key),
    })),
    notes: [
      ...(unused.length ? [`Declared but not used by any sequence (fine if the event only updates attributes): ${unused.map((e) => e.name).join(', ')}`] : []),
      ...(never.length ? [`Declared but never received yet: ${never.map((e) => e.name).join(', ')}`] : []),
    ],
    templates: templates.map((t) => ({ key: t.key, stream: t.stream, topic: t.topic, variants: t.variant_list })),
    sequences: sequences.map((s) => ({ key: s.key, status: s.status, trigger_event: s.trigger_event, entry: s.entry, steps: s.step_count, active: s.active_count })),
    last_24h: Object.fromEntries(recent.map((r) => [r.status, r.n])),
    recent_failures: lastFailures,
  };
}
