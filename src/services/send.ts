import type { Contact, Env, Product, Stream, Template, TemplateVariant } from '../env';
import { deliver, prepareEngagement } from './delivery';
import { AwsError, sesSend } from '../lib/aws';
import { htmlToText } from '../lib/render';
import { HttpError, isEmail, newId, normalizeEmail, now, parseJson, signToken } from '../lib/util';
import { isSubscribed, upsertContact, type ContactInput } from './contacts';
import { loginRenderOptions } from './login';
import { fromAddress } from './products';
import { listVariants, pickVariant, renderVariant, requireTemplate } from './templates';

export interface SendInput {
  track?: boolean;
  campaignContent?: { template: Template; variants: TemplateVariant[] };
  simulate?: boolean;
  template: string;
  /** Recipient email. Optional if `user` has an email or is a known contact. */
  to?: string;
  /** Your app's user. Creates/updates the contact. Required for the updates stream unless `to` is given. */
  user?: ContactInput;
  locale?: string;
  variant?: string;
  data?: Record<string, unknown>;
  /** Internal: already-resolved contact (sequences). */
  contact?: Contact;
  enrollmentId?: string;
  stepId?: string;
  /** Dashboard test send: {{ login_url }} gets a fake signature so the test can't sign anyone in. */
  test?: boolean;
}

export interface SendResult {
  id: string;
  status: 'sent' | 'suppressed' | 'failed' | 'simulated';
  reason?: string;
  ses_message_id?: string;
  to: string;
  template: string;
  locale?: string;
  variant?: string;
}

export const unsubscribeUrl = async (env: Env, contactId: string, topic: string | null) =>
  `${env.APP_URL.replace(/\/$/, '')}/u/${await signToken(env.APP_SECRET, { c: contactId, t: topic })}`;

/** Hard bounces block every stream. Complaints/manual blocks stop updates only, never auth emails. */
async function isSuppressed(env: Env, productId: string, email: string, stream: Stream) {
  const sql =
    stream === 'auth'
      ? "SELECT reason FROM suppressions WHERE email = ? AND (product_id = '*' OR product_id = ?) AND reason = 'bounce' LIMIT 1"
      : "SELECT reason FROM suppressions WHERE email = ? AND (product_id = '*' OR product_id = ?) LIMIT 1";
  return env.DB.prepare(sql).bind(email, productId).first<string>('reason');
}

export async function sendEmail(env: Env, product: Product, input: SendInput): Promise<SendResult> {
  const template = input.campaignContent?.template ?? await requireTemplate(env, product.id, input.template);
  if (template.product_id !== product.id) throw new HttpError(403, 'Wrong project');
  const stream: Stream = template.stream;
  // A sequence references a mutable key. Check the exact template being sent,
  // even when it belonged to the updates stream at enrollment time.
  if ((input.enrollmentId || input.campaignContent) && stream !== 'updates') {
    throw new HttpError(409, `Template "${template.key}" must be in the updates stream.`, 'updates_required');
  }

  let contact = input.contact ?? null;
  if (input.test) {
    // A dashboard test is a real send, but it must never add a new address to
    // a campaign audience. Match existing preferences by the exact recipient.
    const email = normalizeEmail(input.to || input.user?.email || '');
    contact = await env.DB.prepare('SELECT * FROM contacts WHERE product_id=? AND email=?')
      .bind(product.id, email).first<Contact>();
  } else if (!input.simulate) {
    if (!contact && input.user) contact = await upsertContact(env, product.id, { ...input.user, email: input.user.email ?? input.to });
    if (!contact && stream === 'updates') {
      if (!isEmail(input.to)) throw new HttpError(400, 'Provide `user` or a valid `to` email', 'recipient_required');
      contact = await upsertContact(env, product.id, { email: input.to });
    }
  }
  const to = normalizeEmail(input.to || contact?.email || input.user?.email || '');
  if (!isEmail(to)) throw new HttpError(400, 'Provide `to` or `user.email`', 'recipient_required');

  const variants = input.campaignContent?.variants ?? await listVariants(env, template.id);
  const locale = input.locale || contact?.locale || product.default_locale;
  const chosen = pickVariant(variants, locale, input.variant, product.default_locale);
  if (!chosen) throw new HttpError(400, `Template "${template.key}" has no content yet`, 'template_empty');

  const from = fromAddress(product, stream, template);
  const msgId = newId('msg');
  const t = now();
  const log = (status: string, extra: { subject?: string; error?: string; ses?: string } = {}) =>
    env.DB.prepare(
      `INSERT INTO messages (id, product_id, contact_id, stream, template_key, locale, variant, to_email, from_email, subject, status, ses_message_id, error, enrollment_id, step_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status, ses_message_id=excluded.ses_message_id, error=excluded.error, updated_at=excluded.updated_at`,
    )
      // Auth subjects can contain a sign-in code. Keep the template key, never the rendered subject.
      .bind(msgId, product.id, contact?.id ?? null, stream, template.key, chosen.locale, chosen.variant, to, from.email, stream === 'auth' ? null : extra.subject ?? null, status,
        extra.ses ?? null, extra.error ?? null, input.enrollmentId ?? null, input.stepId ?? null, t, now())
      .run();
  const base = { id: msgId, to, template: template.key, locale: chosen.locale, variant: chosen.variant };

  const suppressed = input.simulate ? null : await isSuppressed(env, product.id, to, stream);
  if (suppressed) {
    await log('suppressed', { error: `suppressed: ${suppressed}` });
    return { ...base, status: 'suppressed', reason: suppressed };
  }
  // Unknown test addresses still need permission under the topic default.
  const subscribed = stream === 'auth' || input.simulate || (contact
    ? await isSubscribed(env, contact, template.topic)
    : !template.topic || await env.DB.prepare('SELECT default_subscribed FROM topics WHERE product_id=? AND key=?')
      .bind(product.id, template.topic).first<number>('default_subscribed') === 1);
  if (!subscribed) {
    await log('suppressed', { error: 'unsubscribed' });
    return { ...base, status: 'suppressed', reason: 'unsubscribed' };
  }

  // Header one-click (RFC 8058) always hits Mailroom; the visible link goes to the app's page if it has one.
  const unsub = stream === 'updates' && contact ? await unsubscribeUrl(env, contact.id, template.topic) : null;
  const prefs = stream === 'updates' ? product.preferences_url || unsub : null;
  const data = {
    user: contact ? { id: contact.external_id, email: contact.email, ...parseJson(contact.attributes, {}) } : { email: to },
    product: { name: product.name, domain: product.domain },
    email: to,
    unsubscribe_url: unsub ?? '',
    preferences_url: prefs ?? '',
    ...(input.data || {}),
  };
  const login = await loginRenderOptions(env, product, [chosen.subject, chosen.html, chosen.text], contact?.external_id, input.test || input.simulate ? 'fake' : 'real');
  const rendered = renderVariant(chosen, data, login);
  const text = rendered.text || (rendered.html ? htmlToText(rendered.html) : '');
  if (input.simulate) {
    await log('simulated', {});
    return { ...base, status: 'simulated' };
  }

  const headers: Record<string, string> = {};
  if (unsub) {
    headers['List-Unsubscribe'] = `<${unsub}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  try {
    const html = stream === 'updates' && !input.test && rendered.html
      ? await prepareEngagement(env, product, msgId, rendered.html, input.track, [unsub, prefs])
      : rendered.html;
    const ses = await deliver(env, product, {
      from: from.header,
      to,
      replyTo: template.reply_to || product.reply_to,
      subject: rendered.subject,
      html,
      retries: input.campaignContent ? 0 : undefined,
      text,
      headers,
      tags: { mr_product: product.slug, mr_stream: stream, mr_template: template.key, mr_message: msgId },
    });
    await log('sent', { subject: rendered.subject, ses });
    return { ...base, status: 'sent', ses_message_id: ses };
  } catch (e) {
    const error = e instanceof AwsError ? e.message : (e as Error).message;
    await log('failed', { subject: rendered.subject, error });
    return { ...base, status: 'failed', reason: error };
  }
}

/** Plain email without a template (dashboard login links, test sends). */
export async function sendRaw(env: Env, from: string, to: string, subject: string, html: string, text: string) {
  return sesSend(env, { from, to, subject, html, text });
}
