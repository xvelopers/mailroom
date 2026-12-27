import { Alert } from '../dashboard/ui/alert';
import { Button } from '../dashboard/ui/button';
import { Card, CardTitle } from '../dashboard/ui/card';
import { Checkbox } from '../dashboard/ui/checkbox';
import { Field, FieldLabel } from '../dashboard/ui/field';
import { Hono } from 'hono';
import type { Contact, Env } from '../env';
import { documentHtml, Layout } from '../dashboard/layout';
import { contactPreferences, setTopicSubscription, setUnsubscribedAll } from '../services/contacts';
import { getProductById } from '../services/products';
import { verifyToken } from '../lib/util';

/** Unsubscribe + preferences pages linked from every updates email. No login: the link is signed. */
export const pub = new Hono<{ Bindings: Env }>();

type Tok = { c: string; t: string | null };

async function load(env: Env, token: string) {
  const tok = await verifyToken<Tok>(env.APP_SECRET, token);
  if (!tok) return null;
  const contact = await env.DB.prepare('SELECT * FROM contacts WHERE id = ?').bind(tok.c).first<Contact>();
  if (!contact) return null;
  const product = await getProductById(env, contact.product_id);
  if (!product) return null;
  return { tok, contact, product };
}

const invalid = (c: any) =>
  c.html(
    documentHtml(<Layout title="Link expired">
      <Card className="mx-auto mt-[10vh] grid max-w-md gap-2 rounded-2xl p-6 text-center sm:p-8">
        <h1 className="text-2xl font-semibold tracking-tight">This link has expired</h1>
        <p className="text-sm text-muted-foreground">Use the link in a more recent email to manage your preferences.</p>
      </Card>
    </Layout>),
    404,
  );

pub.get('/u/:token', async (c) => {
  const ctx = await load(c.env, c.req.param('token'));
  if (!ctx) return invalid(c);
  const { tok, contact, product } = ctx;
  const prefs = await contactPreferences(c.env, contact);
  const topic = tok.t ? prefs.topics.find((t) => t.key === tok.t) : null;
  const saved = c.req.query('saved');
  return c.html(documentHtml(
    <Layout title={`${product.name} email preferences`}>
      <div className="mx-auto mt-[8vh] grid max-w-lg gap-4">
        <header className="mb-2 grid gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{product.name}</h1>
          <p className="text-sm text-muted-foreground">
            Email preferences for <strong className="font-medium text-foreground">{contact.email}</strong>
          </p>
        </header>
        {saved && <Alert role="status" className="bg-muted">Your email preferences have been saved.</Alert>}
        {topic && topic.subscribed && !prefs.unsubscribed_all && (
          <Card className="p-5 sm:px-6">
            <form method="post" action={`/u/${c.req.param('token')}/topic`} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p>Stop getting <strong className="font-medium">{topic.name}</strong> emails?</p>
              <Button type="submit" variant="outline" size="lg">Unsubscribe</Button>
            </form>
          </Card>
        )}
        <Card className="p-5 sm:p-6">
          <CardTitle>What you get from {product.name}</CardTitle>
          <form method="post" action={`/u/${c.req.param('token')}/save`} className="grid gap-5">
            <Field className="gap-4">
              {prefs.topics.length === 0 && <p className="text-sm text-muted-foreground">Product updates and tips.</p>}
              {prefs.topics.map((t) => (
                <FieldLabel key={t.key} className="flex cursor-pointer items-start gap-3 [&>span:first-child]:mt-0.5">
                  <Checkbox name="topic" value={t.key} defaultChecked={t.subscribed && !prefs.unsubscribed_all} />
                  <span className="grid gap-1">
                    {t.name}
                    {t.description && <span className="font-normal text-muted-foreground">{t.description}</span>}
                  </span>
                </FieldLabel>
              ))}
            </Field>
            <Field className="border-t pt-5">
              <FieldLabel className="flex cursor-pointer items-start gap-3 [&>span:first-child]:mt-0.5">
                <Checkbox name="all" value="1" defaultChecked={prefs.unsubscribed_all} />
                <span>Unsubscribe from all {product.name} updates</span>
              </FieldLabel>
              <p className="pl-7 text-sm text-muted-foreground">You'll still get account emails like sign-in links and password resets.</p>
            </Field>
            <Button type="submit" size="lg" className="h-10 w-full">Save preferences</Button>
          </form>
        </Card>
      </div>
    </Layout>,
  ));
});

/** RFC 8058 one-click unsubscribe (mail clients POST here with List-Unsubscribe=One-Click). */
pub.post('/u/:token', async (c) => {
  const ctx = await load(c.env, c.req.param('token'));
  if (!ctx) return c.text('invalid', 404);
  if (ctx.tok.t) await setTopicSubscription(c.env, ctx.contact.id, ctx.tok.t, false);
  else await setUnsubscribedAll(c.env, ctx.contact.id, true);
  return c.text('unsubscribed');
});

pub.post('/u/:token/topic', async (c) => {
  const ctx = await load(c.env, c.req.param('token'));
  if (!ctx) return invalid(c);
  if (ctx.tok.t) await setTopicSubscription(c.env, ctx.contact.id, ctx.tok.t, false);
  else await setUnsubscribedAll(c.env, ctx.contact.id, true);
  return c.redirect(`/u/${c.req.param('token')}?saved=1`);
});

pub.post('/u/:token/save', async (c) => {
  const ctx = await load(c.env, c.req.param('token'));
  if (!ctx) return invalid(c);
  const form = await c.req.parseBody({ all: true });
  const chosen = new Set(([] as unknown[]).concat(form.topic ?? []).map(String));
  const prefs = await contactPreferences(c.env, ctx.contact);
  for (const t of prefs.topics) await setTopicSubscription(c.env, ctx.contact.id, t.key, chosen.has(t.key));
  await setUnsubscribedAll(c.env, ctx.contact.id, form.all === '1');
  return c.redirect(`/u/${c.req.param('token')}?saved=1`);
});
