import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env, Product } from '../env';
import { HttpError, isEmail, newId, normalizeEmail, now, randomString, sha256 } from '../lib/util';
import { features, engage, deliver } from '../services/delivery';
import { stripeEvent } from '../services/integrations';
import { fromAddress, requireProduct } from '../services/products';
import { setTopicSubscription, upsertContact } from '../services/contacts';
import { documentHtml } from '../dashboard/layout';
import { Button } from '../dashboard/ui/button';
import { Input } from '../dashboard/ui/input';

export const extensions = new Hono<{ Bindings: Env }>();

extensions.get('/engage/:token', (c) => engage(c.env, c.req.param('token')));
extensions.post('/billing/:slug/stripe', bodyLimit({ maxSize: 512 * 1024 }), async (c) => {
  const product = await requireProduct(c.env, c.req.param('slug'));
  return c.json(await stripeEvent(c.env, product, await c.req.text(), c.req.header('stripe-signature') || ''));
});

async function rateLimit(env: Env, p: Product, key: string, limit: number, seconds: number) {
  const period = seconds * 1000;
  const bucket = await sha256(key + ':' + Math.floor(now() / period));
  const result = await env.DB.prepare(
    `INSERT INTO widget_limits(product_id,bucket,expires) VALUES(?,?,?)
    ON CONFLICT(product_id,bucket) DO UPDATE SET calls=calls+1 WHERE calls<?`,
  )
    .bind(p.id, bucket, now() + period, limit)
    .run();
  if (!result.meta.changes) throw new HttpError(429, 'Please try again later');
}

extensions.use('/embed/*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Content-Type-Options', 'nosniff');
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.env.APP_URL).origin) return c.text('Bad origin', 403);
  await next();
});

extensions.get('/embed/:slug/:kind', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const opts = await features(c.env, p.id);
  const kind = c.req.param('kind');
  if (!opts?.widget_origin || !(kind === 'signup' ? opts.signup_topic : kind === 'chat' && opts.chat))
    return c.notFound();
  c.header(
    'Content-Security-Policy',
    "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' " + opts.widget_origin,
  );
  const chat = kind === 'chat';
  const topic =
    !chat &&
    (await c.env.DB.prepare('SELECT name FROM topics WHERE product_id=? AND key=?')
      .bind(p.id, opts.signup_topic)
      .first<string>('name'));
  if (!chat && !topic) return c.notFound();
  return c.html(
    documentHtml(
      <html lang="en">
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>{p.name}</title>
          <link rel="stylesheet" href="/assets/dashboard.css" />
        </head>
        <body>
          <main className="flex h-dvh flex-col gap-3 p-4">
            <strong>{chat ? 'Chat with ' + p.name : 'Subscribe to ' + topic}</strong>
            {chat && (
              <div role="log" id="thread" className="min-h-0 flex-1 space-y-3 overflow-auto text-sm wrap-anywhere" />
            )}
            <form className="grid gap-2" method="post">
              {chat ? (
                <>
                  <Input name="name" aria-label="Name" placeholder="Your name" maxLength={70} />
                  <Input name="message" aria-label="Message" placeholder="Write a message" maxLength={1500} required />
                </>
              ) : (
                <Input
                  name="email"
                  type="email"
                  aria-label="Email"
                  placeholder="Email address"
                  required
                  maxLength={254}
                />
              )}
              <Button type="submit">{chat ? 'Send' : 'Email me a confirmation link'}</Button>
            </form>
            <p className="text-sm text-muted-foreground" role="status" />
          </main>
          <script defer src="/assets/mailroom-widget.js" />
        </body>
      </html>,
    ),
  );
});

extensions.post('/embed/:slug/signup', bodyLimit({ maxSize: 2048 }), async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const topic = (await features(c.env, p.id))?.signup_topic;
  if (
    !topic ||
    !(await c.env.DB.prepare('SELECT 1 FROM topics WHERE product_id=? AND key=?').bind(p.id, topic).first())
  )
    return c.notFound();
  const email = normalizeEmail(String((await c.req.parseBody()).email || ''));
  if (!isEmail(email) || email.length > 254 || /[\r\n]/.test(email)) return c.text('Invalid address', 400);
  const ip = c.req.header('CF-Connecting-IP') || 'local';
  await rateLimit(c.env, p, 'signup:' + ip, 6, 600);
  const accepted = () => c.json({ ok: true });
  if (
    await c.env.DB.prepare("SELECT 1 FROM suppressions WHERE product_id IN ('*',?) AND email=?")
      .bind(p.id, email)
      .first()
  )
    return accepted();
  const token = randomString(48);
  const claim = await c.env.DB.prepare(
    `INSERT INTO signups VALUES(?,?,?,?,?,?)
    ON CONFLICT(product_id,topic,email) DO UPDATE SET token_hash=excluded.token_hash,expires=excluded.expires
    WHERE expires<?`,
  )
    .bind(newId('opt'), p.id, topic, email, await sha256(token), now() + 3600000, now() + 3000000)
    .run();
  if (claim.meta.changes) {
    await deliver(c.env, p, {
      from: fromAddress(p, 'updates').header,
      to: email,
      subject: 'Confirm your subscription',
      text:
        'Confirm your subscription to ' +
        topic +
        ' at ' +
        p.name +
        ' within one hour.\n\n' +
        new URL('/embed/confirm/' + token + '/subscription', c.env.APP_URL).href +
        '\n\nIf you did not request this, ignore this message.',
      retries: 0,
    });
  }
  return accepted();
});

extensions.get('/embed/confirm/:token/subscription', async (c) => {
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; frame-ancestors 'none'; form-action 'self'; style-src 'self'",
  );
  return c.html(
    documentHtml(
      <html lang="en">
        <head>
          <title>Confirm subscription</title>
          <link rel="stylesheet" href="/assets/dashboard.css" />
        </head>
        <body>
          <form method="post" className="space-y-4 p-6">
            <h1>Confirm your subscription</h1>
            <Button type="submit">Subscribe</Button>
          </form>
        </body>
      </html>,
    ),
  );
});
extensions.post('/embed/confirm/:token/subscription', async (c) => {
  const pending = await c.env.DB.prepare(
    `DELETE FROM signups WHERE token_hash=? AND expires>? AND EXISTS (
    SELECT 1 FROM topics t JOIN project_features f ON f.product_id=t.product_id AND f.signup_topic=t.key
    WHERE t.product_id=signups.product_id AND t.key=signups.topic) RETURNING product_id,email,topic`,
  )
    .bind(await sha256(c.req.param('token')), now())
    .first<{ product_id: string; email: string; topic: string }>();
  if (!pending) return c.text('This confirmation link has expired or was already used.', 410);
  const contact = await upsertContact(
    c.env,
    pending.product_id,
    { email: pending.email },
    { explicitTopicsOnCreate: true },
  );
  await setTopicSubscription(c.env, contact.id, pending.topic, true);
  return c.text(
    contact.unsubscribed_all ? 'Topic saved. Your global unsubscribe is still active.' : 'Subscription confirmed.',
  );
});

export async function chatEntries(env: Env, thread: string, after: number) {
  return (
    await env.DB.prepare(
      'SELECT id,agent IS NOT NULL AS staff,body,created_at FROM chat_entries WHERE thread_id=? AND id>? ORDER BY id LIMIT 100',
    )
      .bind(thread, after)
      .all()
  ).results;
}

extensions.post('/embed/:slug/chat', bodyLimit({ maxSize: 8192 }), async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  if (!(await features(c.env, p.id))?.chat) return c.notFound();
  const input = await c.req.parseBody();
  const body = String(input.message || '').trim();
  const ip = c.req.header('CF-Connecting-IP') || 'local';
  if (body.length > 1500) return c.text('Message too long', 400);
  let id = String(input.thread || ''),
    token = String(input.token || '');
  const after = Math.max(0, Number(input.after) || 0);
  await rateLimit(c.env, p, 'chat:' + ip, 90, 60);
  if (!id) {
    if (!body) return c.text('Write a message first', 400);
    await rateLimit(c.env, p, 'chat-start:' + ip, 5, 600);
    id = newId('chat');
    token = randomString(48);
    await c.env.DB.prepare(
      'INSERT INTO chat_threads(id,product_id,token_hash,display_name,updated_at) VALUES(?,?,?,?,?)',
    )
      .bind(
        id,
        p.id,
        await sha256(token),
        String(input.name || 'Visitor')
          .trim()
          .slice(0, 70) || 'Visitor',
        now(),
      )
      .run();
  } else {
    const thread = await c.env.DB.prepare(
      'SELECT closed FROM chat_threads WHERE product_id=? AND id=? AND token_hash=?',
    )
      .bind(p.id, id, await sha256(token))
      .first<{ closed: number }>();
    if (!thread) return c.notFound();
    if (thread.closed) return c.json({ closed: true, messages: await chatEntries(c.env, id, after) });
  }
  if (body)
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO chat_entries(thread_id,body,created_at) VALUES(?,?,?)').bind(id, body, now()),
      c.env.DB.prepare('UPDATE chat_threads SET updated_at=? WHERE id=?').bind(now(), id),
    ]);
  return c.json({ thread: id, token, messages: await chatEntries(c.env, id, after) });
});
