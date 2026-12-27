import type { Hono } from 'hono';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { NativeSelect } from './ui/native-select';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Field, FieldLabel } from './ui/field';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { DetailBlock } from './detail-layout';
import { DetailPage, productNav, requirePageProject, form, go, str, type DashEnv } from './routes';
import { features } from '../services/delivery';
import { integration, billingEvents } from '../services/integrations';
import { requireProduct } from '../services/products';
import { isAllowedEmail } from '../services/dashboardAuth';
import { isEmail, normalizeEmail, now } from '../lib/util';
import { ago } from './feedback';

export function registerPlatform(dash: Hono<DashEnv>) {
  dash.get('/p/:slug/reports', async (c) => {
    const p = await requirePageProject(c, c.req.param('slug'));
    const days = c.req.query('days') === '7' ? 7 : 30;
    const since = now() - days * 86400000;
    const data = (
      await c.env.DB.prepare(
        `SELECT coalesce(template_key,'Direct') AS label,stream,
      count(*) AS total,sum(m.status='delivered') delivered,sum(m.status='failed') failed,
      sum(m.status='bounced') bounced,sum(m.status='complained') complained,
      count(e.opened_at) opened,count(e.clicked_at) clicked
      FROM messages m LEFT JOIN message_engagement e ON m.id=e.message_id AND e.product_id=m.product_id
      WHERE m.product_id=? AND m.created_at>=? AND m.status NOT IN ('simulated','suppressed','queued')
      GROUP BY stream,template_key ORDER BY total DESC`,
      )
        .bind(p.id, since)
        .all<{
          label: string;
          stream: string;
          total: number;
          delivered: number;
          opened: number;
          clicked: number;
          bounced: number;
          failed: number;
          complained: number;
        }>()
    ).results;
    const metrics = ['total', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'failed'] as const;
    return DetailPage(c, productNav(p, 'reports'), {
      title: 'Email reports',
      metadata: <span>Last {days} days</span>,
      actions: (
        <>
          {[7, 30].map((d) => (
            <a
              href={c.req.path + '?days=' + d}
              key={d}
              className={buttonVariants({ size: 'sm', variant: d === days ? 'secondary' : 'ghost' })}
            >
              {d} days
            </a>
          ))}
        </>
      ),
      children: (
        <>
          <div className="grid grid-cols-2 divide-x border-b md:grid-cols-4 xl:grid-cols-7">
            {metrics.map((key) => (
              <div key={key} className="space-y-2 px-5 py-5">
                <p className="text-xs text-muted-foreground capitalize">{key}</p>
                <strong className="text-2xl tabular-nums">
                  {data.reduce((sum, row) => sum + row[key], 0).toLocaleString('en-US')}
                </strong>
              </div>
            ))}
          </div>
          <DetailBlock title="Performance by template">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Template</TableHead>
                  <TableHead>Stream</TableHead>
                  {metrics.map((k) => (
                    <TableHead key={k} className="text-right capitalize">
                      {k}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((r) => (
                  <TableRow key={r.stream + r.label}>
                    <TableCell>{r.label}</TableCell>
                    <TableCell>
                      <Badge>{r.stream}</Badge>
                    </TableCell>
                    {metrics.map((k) => (
                      <TableCell key={k} className="text-right tabular-nums">
                        {r[k]}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!data.length && (
              <p className="py-6 text-sm text-muted-foreground">No eligible deliveries in this period.</p>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">
              Total excludes tests marked as simulated, suppressed addresses and queued messages. Delivered counts
              confirmed delivery statuses. Opens and clicks count distinct messages when tracking is enabled. Mail
              privacy tools and automated scanners can affect these counts.
            </p>
          </DetailBlock>
          <DetailBlock title="Goals and conversions">
            <p className="text-sm text-muted-foreground">
              Select a campaign or sequence for its goal and conversion window.
            </p>
            <div className="flex gap-2">
              {(c.get('role') === 'viewer' ? ['campaigns'] : ['campaigns', 'sequences']).map((k) => (
                <a
                  key={k}
                  className={buttonVariants({ variant: 'outline', size: 'sm', className: 'capitalize' })}
                  href={'/p/' + p.slug + '/' + k}
                >
                  {k}
                </a>
              ))}
            </div>
          </DetailBlock>
        </>
      ),
    });
  });
  dash.get('/p/:slug/chat', async (c) => {
    const p = await requirePageProject(c, c.req.param('slug'));
    const threads = (
      await c.env.DB.prepare(
        `SELECT id,display_name,closed,updated_at FROM chat_threads WHERE product_id=?
      ORDER BY closed,updated_at DESC LIMIT 100`,
      )
        .bind(p.id)
        .all<{ id: string; display_name: string; closed: number; updated_at: number }>()
    ).results;
    const activeId = c.req.query('id');
    const current = activeId ? threads.find((t) => t.id === activeId) : threads[0];
    if (activeId && !current) return go(c, c.req.path, { err: 'That conversation is no longer in the recent list.' });
    const entries = current
      ? (
          await c.env.DB.prepare('SELECT * FROM chat_entries WHERE thread_id=? ORDER BY id DESC LIMIT 100')
            .bind(current.id)
            .all<{ id: number; agent: string | null; body: string; created_at: number }>()
        ).results.reverse()
      : [];
    const enabled = (await features(c.env, p.id))?.chat;
    return DetailPage(c, productNav(p, 'chat'), {
      title: 'Live chat',
      metadata: <Badge>{enabled ? 'Enabled' : 'Disabled'}</Badge>,
      actions: c.get('role') ? null : (
        <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={'/p/' + p.slug + '/integrations'}>
          Widget settings
        </a>
      ),
      sidebarLabel: 'Conversations',
      sidebar: (
        <DetailBlock title="Conversations">
          {threads.map((t) => (
            <a
              key={t.id}
              href={c.req.path + '?id=' + t.id}
              aria-current={current?.id === t.id ? 'page' : undefined}
              className="flex items-center justify-between gap-2 border-b p-2 text-sm hover:bg-muted aria-[current=page]:bg-accent"
            >
              <span className="truncate">{t.display_name}</span>
              <small>{t.closed ? 'Closed' : ago(t.updated_at)}</small>
            </a>
          ))}
          {!threads.length && <p className="text-sm text-muted-foreground">Waiting for the first visitor.</p>}
        </DetailBlock>
      ),
      children: (
        <div
          data-chat-revision={threads.map((t) => t.id + t.updated_at).join('.')}
          data-chat-url={c.req.path + '/changes'}
        >
          {current ? (
            <DetailBlock title={current.display_name}>
              <div className="max-h-[50dvh] space-y-5 overflow-auto py-4" role="log">
                {entries.map((e) => (
                  <div key={e.id} className="space-y-1">
                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                      <strong>{e.agent || 'Visitor'}</strong> {ago(e.created_at)}
                    </p>
                    <p className="text-sm whitespace-pre-wrap wrap-anywhere">{e.body}</p>
                  </div>
                ))}
              </div>
              {!current.closed && (
                <form method="post" className="space-y-3">
                  <input type="hidden" name="thread" value={current.id} />
                  <Textarea
                    name="body"
                    aria-label="Reply"
                    placeholder="Reply to this visitor"
                    required
                    maxLength={1500}
                  />
                  <div className="flex gap-3">
                    <Button type="submit">Send reply</Button>
                    <Button type="submit" variant="outline" name="close" value="1" formNoValidate>
                      Close chat
                    </Button>
                  </div>
                </form>
              )}
            </DetailBlock>
          ) : (
            <DetailBlock title="No conversations yet">
              <p className="text-sm text-muted-foreground">
                Add the live chat widget to your website from Integrations to receive messages here.
              </p>
            </DetailBlock>
          )}
        </div>
      ),
    });
  });
  dash.get('/p/:slug/chat/changes', async (c) => {
    const p = await requireProduct(c.env, c.req.param('slug'));
    const list = await c.env.DB.prepare(
      'SELECT id,updated_at FROM chat_threads WHERE product_id=? ORDER BY closed,updated_at DESC LIMIT 100',
    )
      .bind(p.id)
      .all<{ id: string; updated_at: number }>();
    return c.json({ revision: list.results.map((t) => t.id + t.updated_at).join('.') });
  });
  dash.post('/p/:slug/chat', async (c) => {
    const p = await requireProduct(c.env, c.req.param('slug')),
      d = await form(c),
      id = str(d.thread),
      body = str(d.body).trim();
    if (!d.close && (!body || body.length > 1500)) return c.text('Enter a message up to 1500 characters', 400);
    const db = c.env.DB;
    if (
      !(await db.prepare('SELECT 1 FROM chat_threads WHERE product_id=? AND id=? AND closed=0').bind(p.id, id).first())
    )
      return c.notFound();
    await db.batch([
      ...(d.close
        ? []
        : [
            db
              .prepare('INSERT INTO chat_entries(thread_id,agent,body,created_at) VALUES(?,?,?,?)')
              .bind(id, c.get('email'), body, now()),
          ]),
      db
        .prepare('UPDATE chat_threads SET updated_at=?,closed=? WHERE id=? AND product_id=?')
        .bind(now(), d.close ? 1 : 0, id, p.id),
    ]);
    return c.redirect(c.req.path + '?id=' + encodeURIComponent(id), 303);
  });

  dash.get('/p/:slug/integrations', async (c) => {
    const p = await requirePageProject(c, c.req.param('slug'));
    const [opts, topics, hooks, billing] = await Promise.all([
      features(c.env, p.id),
      c.env.DB.prepare('SELECT key,name FROM topics WHERE product_id=? ORDER BY name')
        .bind(p.id)
        .all<{ key: string; name: string }>(),
      c.env.DB.prepare('SELECT * FROM outbound_hooks WHERE product_id=? ORDER BY created_at DESC LIMIT 25')
        .bind(p.id)
        .all<{
          id: string;
          message_id: string;
          status: string;
          result: string;
          attempts: number;
          due_at: number | null;
        }>(),
      c.env.DB.prepare('SELECT * FROM stripe_events WHERE product_id=? ORDER BY created_at DESC LIMIT 10')
        .bind(p.id)
        .all<{ event_id: string; name: string; status: string; created_at: number }>(),
    ]);
    const configured = integration(c.env, p.id);
    const embed = (kind: string) =>
      '<iframe title="' +
      (kind === 'chat' ? 'Chat with support' : 'Newsletter') +
      '" src="' +
      c.env.APP_URL.replace(/\/$/, '') +
      '/embed/' +
      p.slug +
      '/' +
      kind +
      '" width="100%" height="' +
      (kind === 'chat' ? '460' : '240') +
      '" style="border:0"></iframe>';
    return DetailPage(c, productNav(p, 'integrations'), {
      title: 'Integrations',
      metadata: <span>{p.domain}</span>,
      sidebarLabel: 'Installation',
      sidebar: (
        <>
          <DetailBlock title="Connection details">
            <p className="text-sm">
              Use project ID <code className="break-all">{p.id}</code> in the MAILROOM_INTEGRATIONS Worker secret.
            </p>
            <p className="text-sm">Stripe endpoint</p>
            <code className="block break-all text-xs">
              {c.env.APP_URL}/billing/{p.slug}/stripe
            </code>
            <p className="text-xs text-muted-foreground">
              Declare events in Events before enabling billing. Include the app user ID in Stripe metadata as
              mailroom_user_id.
            </p>
            {billingEvents.map((name) => (
              <code key={name} className="block break-all text-xs">
                stripe.{name}
              </code>
            ))}
          </DetailBlock>
          <DetailBlock title="Embed on your site">
            {opts?.signup_topic && (
              <Textarea aria-label="Signup embed code" readOnly rows={5} value={embed('signup')} />
            )}
            {!!opts?.chat && <Textarea aria-label="Chat embed code" readOnly rows={5} value={embed('chat')} />}
            {!opts?.signup_topic && !opts?.chat && (
              <p className="text-sm text-muted-foreground">
                Save a website origin and enable a widget to get your embed code.
              </p>
            )}
          </DetailBlock>
        </>
      ),
      children: (
        <>
          <form method="post" className="detail-stack">
            <DetailBlock title="Email delivery">
              <Field>
                <FieldLabel htmlFor="provider">Product emails and campaigns</FieldLabel>
                <NativeSelect name="provider" id="provider" defaultValue={opts?.delivery || 'ses'}>
                  <option value="ses">Amazon SES</option>
                  <option disabled={!c.env.RESEND_API_KEY} value="resend">
                    Resend{!c.env.RESEND_API_KEY && ' · key required'}
                  </option>
                </NativeSelect>
              </Field>
              <p className="text-xs text-muted-foreground">
                Verify sender identities with your chosen provider. Inbox replies and dashboard sign-in still use Amazon
                SES.
              </p>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="tracking" defaultChecked={!!opts?.tracking} /> Measure opens and clicks on
                updates
              </label>
              <p className="text-xs text-muted-foreground">
                Off by default. Tracks links on your domain without query strings. Authentication mail is excluded.
                Enable only with appropriate consent.
              </p>
            </DetailBlock>
            <DetailBlock title="Events">
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <input type="checkbox" name="webhook" defaultChecked={!!opts?.webhook} disabled={!configured.url} />
                Send signed delivery webhooks{' '}
                <Badge>{configured.url ? new URL(configured.url).hostname : 'Setup required'}</Badge>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="stripe" defaultChecked={!!opts?.stripe} disabled={!configured.stripe} />
                Listen for Stripe events <Badge>{configured.stripe ? 'Configured' : 'Setup required'}</Badge>
              </label>
            </DetailBlock>
            <DetailBlock title="Website widgets">
              <Field>
                <FieldLabel htmlFor="site">Allowed website origin</FieldLabel>
                <Input
                  type="url"
                  name="site"
                  id="site"
                  placeholder={'https://' + p.domain}
                  defaultValue={opts?.widget_origin ?? ''}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="signup_topic">Double opt-in signup form</FieldLabel>
                <NativeSelect id="signup_topic" name="topic" defaultValue={opts?.signup_topic ?? ''}>
                  <option value="">Disabled</option>
                  {topics.results.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="chat" defaultChecked={!!opts?.chat} /> Enable live chat
              </label>
              <Button type="submit">Save integrations</Button>
            </DetailBlock>
          </form>
          <DetailBlock title="Webhook deliveries">
            {!hooks.results.length && <p className="text-sm text-muted-foreground">No webhook attempts yet.</p>}
            {hooks.results.map((h) => (
              <form
                method="post"
                action={c.req.path + '/retry'}
                key={h.id}
                className="flex flex-wrap items-center gap-3 border-b py-2 text-sm"
              >
                <input type="hidden" name="id" value={h.id} />
                <code className="flex-1 text-xs">{h.message_id}</code>
                <Badge>{h.status}</Badge>
                <span>
                  {h.result || 'Queued'} · {h.attempts} attempts
                </span>
                {h.result !== 'delivered' && h.attempts >= 6 && (
                  <Button type="submit" variant="outline" size="sm">
                    Retry webhook
                  </Button>
                )}
              </form>
            ))}
          </DetailBlock>
          <DetailBlock title="Stripe events">
            {!billing.results.length && (
              <p className="text-sm text-muted-foreground">No billing events received yet.</p>
            )}
            {billing.results.map((e) => (
              <div key={e.event_id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>{e.name}</span>
                <code>{e.event_id}</code>
                <Badge>{e.status}</Badge>
                {ago(e.created_at)}
              </div>
            ))}
          </DetailBlock>
        </>
      ),
    });
  });
  dash.post('/p/:slug/integrations', async (c) => {
    const p = await requireProduct(c.env, c.req.param('slug'));
    const d = await form(c),
      topic = str(d.topic),
      site = str(d.site).trim();
    const config = integration(c.env, p.id);
    if (
      (site || topic || d.chat) &&
      (!URL.canParse(site) || new URL(site).protocol !== 'https:' || new URL(site).origin !== site.replace(/\/$/, ''))
    )
      return go(c, c.req.path, { err: 'Enter the HTTPS origin without a path.' });
    if (
      topic &&
      !(await c.env.DB.prepare('SELECT 1 FROM topics WHERE product_id=? AND key=?').bind(p.id, topic).first())
    )
      return go(c, c.req.path, { err: 'Select an existing topic.' });
    if (d.provider === 'resend' && !c.env.RESEND_API_KEY)
      return go(c, c.req.path, { err: 'Configure a Resend API key first.' });
    await c.env.DB.prepare(
      `INSERT INTO project_features(product_id,tracking,delivery,webhook,stripe,signup_topic,widget_origin,chat)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET tracking=excluded.tracking,delivery=excluded.delivery,
      webhook=excluded.webhook,stripe=excluded.stripe,signup_topic=excluded.signup_topic,widget_origin=excluded.widget_origin,chat=excluded.chat`,
    )
      .bind(
        p.id,
        d.tracking ? 1 : 0,
        d.provider === 'resend' ? 'resend' : 'ses',
        config.url && d.webhook ? 1 : 0,
        config.stripe && d.stripe ? 1 : 0,
        topic || null,
        site ? new URL(site).origin : null,
        d.chat ? 1 : 0,
      )
      .run();
    return go(c, c.req.path, { ok: 'Integrations saved' });
  });
  dash.post('/p/:slug/integrations/retry', async (c) => {
    const p = await requireProduct(c.env, c.req.param('slug'));
    await c.env.DB.prepare(
      "UPDATE outbound_hooks SET attempts=0,due_at=?,result=NULL WHERE product_id=? AND id=? AND attempts>=6 AND result IS NOT 'delivered'",
    )
      .bind(now(), p.id, str((await form(c)).id))
      .run();
    return go(c, '/p/' + p.slug + '/integrations', { ok: 'Webhook queued for retry' });
  });

  dash.get('/p/:slug/team', async (c) => {
    if (c.get('productId')) return c.text('Only platform administrators can manage members', 403);
    const p = await requirePageProject(c, c.req.param('slug'));
    const members = (
      await c.env.DB.prepare('SELECT email,role FROM project_members WHERE product_id=? ORDER BY email')
        .bind(p.id)
        .all<{ email: string; role: string }>()
    ).results;
    return DetailPage(c, productNav(p, 'team'), {
      title: 'Team',
      metadata: <Badge>{members.length} members</Badge>,
      sidebarLabel: 'Project permissions',
      sidebar: (
        <DetailBlock title="Project roles">
          <p className="text-sm">Support can read and reply to inbox messages and chats.</p>
          <p className="text-sm">Viewers can read contacts, audiences, campaigns, reports and delivery logs.</p>
          <p className="text-sm">
            Editors can also publish campaigns, edit automations and manage contacts. They cannot access the inbox or
            credentials.
          </p>
        </DetailBlock>
      ),
      children: (
        <>
          <DetailBlock title="Grant or update access">
            <form method="post" className="flex flex-wrap items-end gap-3">
              <Field className="min-w-48 flex-1">
                <FieldLabel htmlFor="member">Email address</FieldLabel>
                <Input type="email" name="email" id="member" required placeholder="teammate@example.com" />
              </Field>
              <NativeSelect name="role" aria-label="Role">
                <option value="viewer">Viewer</option>
                <option value="support">Support</option>
                <option value="editor">Editor</option>
              </NativeSelect>
              <Button type="submit">Save access</Button>
            </form>
            <p className="text-xs text-muted-foreground">
              Members sign in at {c.env.APP_URL}/login. No invitation is sent automatically.
            </p>
          </DetailBlock>
          <DetailBlock title="Members">
            {!members.length && (
              <p className="text-sm text-muted-foreground">
                No project members yet. Platform administrators already have access.
              </p>
            )}
            {members.map((m) => (
              <form key={m.email} className="flex items-center gap-3 border-b py-2" method="post">
                <input type="hidden" name="email" value={m.email} />
                <span className="flex-1 truncate text-sm">{m.email}</span>
                <Badge>{m.role}</Badge>
                <Button type="submit" name="role" value="remove" variant="outline" size="sm">
                  Remove
                </Button>
              </form>
            ))}
          </DetailBlock>
        </>
      ),
    });
  });
  dash.post('/p/:slug/team', async (c) => {
    if (c.get('productId')) return c.text('Only platform administrators can manage members', 403);
    const p = await requireProduct(c.env, c.req.param('slug'));
    const data = await form(c),
      email = normalizeEmail(str(data.email)),
      role = str(data.role);
    if (
      !isEmail(email) ||
      email.length > 254 ||
      isAllowedEmail(c.env, email) ||
      !['viewer', 'editor', 'support', 'remove'].includes(role)
    )
      return go(c, c.req.path, { err: 'Enter a valid address outside the administrator allowlist and select a role.' });
    if (role === 'remove')
      await c.env.DB.prepare('DELETE FROM project_members WHERE product_id=? AND email=?').bind(p.id, email).run();
    else
      await c.env.DB.prepare(
        'INSERT INTO project_members VALUES(?,?,?) ON CONFLICT(product_id,email) DO UPDATE SET role=excluded.role',
      )
        .bind(p.id, email, role)
        .run();
    return go(c, c.req.path, { ok: role === 'remove' ? 'Access removed' : 'Access saved' });
  });
}
