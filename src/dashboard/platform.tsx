import type { Hono } from 'hono';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { InfoTip } from './ui/info-tip';
import { FormSelect } from './form-select';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Field, FieldLabel } from './ui/field';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { DetailBlock } from './detail-layout';
import { projectPath } from './shell';
import { DetailPage, productNav, requirePageProject, form, go, str, type DashEnv } from './routes';
import { features } from '../services/delivery';
import { integration, billingEvents } from '../services/integrations';
import { requireProduct } from '../services/products';
import { isAllowedEmail } from '../services/dashboardAuth';
import { isEmail, normalizeEmail, now } from '../lib/util';
import { ago } from './feedback';

const reportMetrics = [
  ['total', 'Total', 'Messages created in the selected period, including failed sends and messages awaiting delivery confirmation. Queued, simulated and suppressed messages are excluded.'],
  ['delivered', 'Delivered', 'Messages whose current status confirms delivery to the receiving mail server. Resend acceptance alone does not count as delivery.'],
  ['opened', 'Opened', 'Tracked HTML updates whose tiny image loaded at least once. Image blocking can hide opens and privacy services can load images automatically.'],
  ['clicked', 'Clicked', 'Messages with at least one tracked link visit. Repeat clicks count once per message. Automated link scanners can also trigger a visit.'],
  ['bounced', 'Bounced', 'Messages the receiving server returned. A permanent bounce blocks future sends to that address across projects.'],
  ['complained', 'Complaints', 'Messages reported as spam through provider feedback. A complaint stops future updates from this project for that address.'],
  ['failed', 'Failed', 'Messages marked failed during sending or processing. Check the delivery log and provider before retrying an uncertain send.'],
] as const;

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
    const tracking = !!(await features(c.env, p.id))?.tracking;
    const viewer = c.get('role') === 'viewer';
    return DetailPage(c, productNav(p, 'reports'), {
      title: 'Email reports',
      metadata: (
        <span className="inline-flex items-center gap-1">
          Last {days} days
          <InfoTip label="Reporting period" text="The date filter uses when Mailroom created each message. Delivery and engagement counts can change as new feedback arrives." />
        </span>
      ),
      actions: (
        <>
          {[7, 30].map((d) => (
            <a
              href={c.req.path + '?days=' + d}
              key={d}
              aria-current={d === days ? 'true' : undefined}
              className={buttonVariants({ size: 'sm', variant: d === days ? 'secondary' : 'ghost' })}
            >
              {d} days
            </a>
          ))}
        </>
      ),
      children: (
        <>
          <div className="grid grid-cols-2 border-b md:grid-cols-4 xl:grid-cols-7">
            {reportMetrics.map(([key, label, help]) => (
              <div key={key} className="min-w-0 space-y-2 border-r px-4 py-4 last:border-r-0">
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  {label}<InfoTip label={label} text={help} />
                </div>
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
                  <TableHead>
                    <span className="inline-flex items-center gap-1">
                      Stream
                      <InfoTip label="Email stream" text="Auth covers sign-in and other transactional mail. Updates covers campaigns and flows. Reply covers messages composed, answered or manually forwarded in the inbox." />
                    </span>
                  </TableHead>
                  {reportMetrics.map(([key, label]) => (
                    <TableHead key={key} className="text-right">
                      {label}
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
                    {reportMetrics.map(([k]) => (
                      <TableCell key={k} className="text-right tabular-nums">
                        {r[k].toLocaleString('en-US')}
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
              Tracking for updates is currently {tracking ? 'on' : 'off'}. Campaigns use their own saved setting.
              Each tracked message can count once under Opened and once under Clicked, even if it was viewed several times.
              {!c.get('role') && <> <a className="underline underline-offset-4" href={'/p/' + p.slug + '/integrations#tracking'}>Tracking settings</a></>}
            </p>
          </DetailBlock>
          <DetailBlock title="Goals and conversions">
            <p className="text-sm text-muted-foreground">
              A conversion means a contact completed the selected goal event. Campaigns credit the latest eligible send
              in the seven days before the event.{!viewer && ' Flows count goals within 30 days of enrollment.'}
            </p>
            <div className="flex gap-2">
              {(viewer ? ['campaigns'] : ['campaigns', 'sequences']).map((k) => (
                <a
                  key={k}
                  className={buttonVariants({ variant: 'outline', size: 'sm', className: 'capitalize' })}
                  href={'/p/' + p.slug + '/' + k}
                >
                  {k === 'sequences' ? 'Flows' : 'Campaigns'}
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
                {enabled ? 'New chats from your website will appear here.' : c.get('role') ? 'Ask an administrator to enable the website widget in Integrations.' : 'Enable live chat in Integrations and add the widget to your website.'}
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
      c.env.DB.prepare(`SELECT id,message_id,status,result,attempts,due_at,created_at FROM outbound_hooks WHERE product_id=?
        UNION ALL SELECT id,campaign_id,'campaign.'||status,result,attempts,due_at,created_at FROM campaign_hooks
          WHERE product_id=? ORDER BY created_at DESC LIMIT 25`)
        .bind(p.id, p.id)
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
            <div className="flex items-center gap-1 text-sm font-medium">
              Project ID
              <InfoTip label="Project ID" text="Use this ID as the key for this project in the MAILROOM_INTEGRATIONS Worker secret. Keep signing secrets out of public settings." />
              <Button type="button" className="ml-auto" size="xs" variant="outline" data-copy="integration-project" aria-label="Copy project ID">Copy</Button>
            </div>
            <code id="integration-project" className="block break-all text-xs">{p.id}</code>
            <div className="flex items-center gap-1 text-sm font-medium">
              Stripe endpoint
              <InfoTip label="Stripe endpoint" text="Add this URL as a webhook destination in Stripe. Store its signing secret under this project’s stripe key in MAILROOM_INTEGRATIONS." />
              <Button type="button" className="ml-auto" size="xs" variant="outline" data-copy="integration-stripe" aria-label="Copy Stripe endpoint">Copy</Button>
            </div>
            <code id="integration-stripe" className="block break-all text-xs">
              {c.env.APP_URL}/billing/{p.slug}/stripe
            </code>
            <p className="text-xs text-muted-foreground">
              Add the billing events you need in <a className="underline underline-offset-4" href={'/p/' + p.slug + '/events'}>Events</a>.
              Set <code>mailroom_user_id</code> in Stripe metadata to the contact’s app user ID.
            </p>
            {billingEvents.map((name) => (
              <code key={name} className="block break-all text-xs">
                stripe.{name}
              </code>
            ))}
          </DetailBlock>
          <DetailBlock id="campaign-audience" title="Campaign audience" help="Fetch a one-time audience at review and check consent again at delivery. Your application controls who qualifies.">
            <Badge>{configured.audience ? new URL(configured.audience.url).hostname : 'Setup required'}</Badge>
            <p className="text-sm text-muted-foreground">Add an <code>audience</code> object for this project in the <code>MAILROOM_INTEGRATIONS</code> Worker secret. Set <code>url</code> to the HTTPS endpoint and <code>token</code> to a dedicated bearer token of at least 32 characters.</p>
            <p className="text-sm text-muted-foreground">The endpoint handles two POST actions, <code>list</code> for subscribers and <code>check</code> for current consent.</p>
            <a className="text-sm underline underline-offset-4" href={projectPath(p.slug, 'docs/campaign-audiences')}>Read the audience setup guide</a>
            <a className="block text-sm underline underline-offset-4" href={projectPath(p.slug, 'campaigns')}>Go to campaigns</a>
            <a className="block text-sm underline underline-offset-4" href="/api-docs" target="_blank" rel="noopener">Explore the campaign API</a>
          </DetailBlock>
          <DetailBlock title="Embed on your site">
            {(['signup', 'chat'] as const).map(kind => {
              if (kind === 'signup' ? !opts?.signup_topic : !opts?.chat) return null;
              const label = kind === 'signup' ? 'Signup form' : 'Live chat';
              return (
                <div key={kind} className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-sm font-medium">
                    {label}
                    <Button type="button" size="xs" variant="outline" data-copy={'embed-' + kind} aria-label={'Copy ' + label + ' embed code'}>Copy code</Button>
                  </div>
                  <code id={'embed-' + kind} className="block rounded-md bg-muted p-3 text-xs wrap-anywhere">{embed(kind)}</code>
                </div>
              );
            })}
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
                <FieldLabel htmlFor="provider" help="This provider sends product mail, campaigns and signup confirmations. Amazon SES also reports delivery and bounce events. Resend reports acceptance or failure here.">
                  Product emails and campaigns
                </FieldLabel>
                <FormSelect name="provider" id="provider" defaultValue={opts?.delivery || 'ses'}>
                  <option value="ses">Amazon SES</option>
                  <option disabled={!c.env.RESEND_API_KEY} value="resend">
                    Resend{!c.env.RESEND_API_KEY && ' · key required'}
                  </option>
                </FormSelect>
              </Field>
              <p className="text-xs text-muted-foreground">
                Verify your senders with this provider. Inbox mail and dashboard sign-in always use Amazon SES.
                {!c.env.RESEND_API_KEY && <> Set the <code>RESEND_API_KEY</code> Worker secret to use Resend.</>}
              </p>
              <div className="flex items-center gap-2">
                <Checkbox id="tracking" name="tracking" defaultChecked={!!opts?.tracking} />
                <FieldLabel htmlFor="tracking" help="Mailroom adds a tiny image and redirects eligible HTTPS links on your domain and subdomains. It records the first open and click per message for 90 days. Links with query strings and unsubscribe links stay direct.">
                  Measure opens and clicks on updates
                </FieldLabel>
              </div>
              <p className="text-xs text-muted-foreground">
                Enable only with appropriate consent. Applies to future HTML updates. Campaigns keep their own tracking choice.
                Sign-in emails are excluded.
              </p>
            </DetailBlock>
            <DetailBlock title="Events">
              <div className="flex flex-wrap items-center gap-2">
                <Checkbox id="webhook" name="webhook" defaultChecked={!!opts?.webhook && !!configured.url} disabled={!configured.url} />
                <FieldLabel htmlFor="webhook" help="Send signed message status and campaign progress, completion and cancellation events to your app without recipient addresses or email content. Set an HTTPS URL and a signing secret of at least 32 characters for this project in MAILROOM_INTEGRATIONS.">
                  Send signed delivery webhooks
                </FieldLabel>
                <Badge>{configured.url ? new URL(configured.url).hostname : 'Setup required'}</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Checkbox id="stripe" name="stripe" defaultChecked={!!opts?.stripe && !!configured.stripe} disabled={!configured.stripe} />
                <FieldLabel htmlFor="stripe" help="Verified billing events can start or stop email flows. Mailroom matches existing contacts by app user ID and processes only events you declared. See Connection details for setup.">
                  Listen for Stripe events
                </FieldLabel>
                <Badge>{configured.stripe ? 'Configured' : 'Setup required'}</Badge>
              </div>
            </DetailBlock>
            <DetailBlock title="Website widgets">
              <Field>
                <FieldLabel htmlFor="site" help="Enter the exact HTTPS address where you will embed the widgets, without a page path. The root domain and www subdomain are separate origins.">
                  Allowed website origin
                </FieldLabel>
                <Input
                  type="url"
                  name="site"
                  id="site"
                  placeholder={'https://' + p.domain}
                  defaultValue={opts?.widget_origin ?? ''}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="signup_topic" help="Choose the topic visitors can subscribe to. They have one hour to confirm by email. This leaves their other topic choices and any global unsubscribe in place.">
                  Double opt-in signup form
                </FieldLabel>
                <FormSelect id="signup_topic" name="topic" defaultValue={opts?.signup_topic ?? ''}>
                  <option value="">Disabled</option>
                  {topics.results.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </FormSelect>
                {!topics.results.length && <p className="text-xs text-muted-foreground">
                  <a className="underline underline-offset-4" href={'/p/' + p.slug + '/topics'}>Create a topic</a> to enable signups.
                </p>}
              </Field>
              <div className="flex items-center gap-2">
                <Checkbox id="chat" name="chat" defaultChecked={!!opts?.chat} />
                <FieldLabel htmlFor="chat" help="Save and paste the embed code on the allowed website. Support staff can answer visitors in Live chat. Visitor names are unverified.">
                  Enable live chat
                </FieldLabel>
              </div>
              <Button type="submit">Save integrations</Button>
            </DetailBlock>
          </form>
          <DetailBlock title="Webhook deliveries">
            {!!hooks.results.length && <p className="flex items-center gap-1 text-xs text-muted-foreground">
              Latest message status notifications
              <InfoTip label="Webhook retries" text="Mailroom tries to deliver each update up to six times. Enable webhooks before retrying. Retry sends the same event to your app and leaves the original email untouched." />
            </p>}
            {!hooks.results.length && <p className="text-sm text-muted-foreground">No webhook attempts yet.</p>}
            {hooks.results.map((h) => (
              <form
                method="post"
                action={c.req.path + '/retry'}
                key={h.id}
                className="flex flex-wrap items-center gap-3 border-b py-2 text-sm"
              >
                <input type="hidden" name="id" value={h.id} />
                <code className="min-w-0 flex-1 text-xs wrap-anywhere">{h.message_id}</code>
                <Badge>{h.status}</Badge>
                <span>
                  {h.result || 'Queued'} · {h.attempts} {h.attempts === 1 ? 'attempt' : 'attempts'}
                </span>
                {h.result !== 'delivered' && h.attempts >= 6 && (
                  <Button type="submit" variant="outline" size="sm" disabled={!opts?.webhook || !configured.url}>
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
                <code className="wrap-anywhere">{e.event_id}</code>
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
    const hook = str((await form(c)).id);
    await c.env.DB.batch(['outbound_hooks', 'campaign_hooks'].map(table =>
      c.env.DB.prepare(`UPDATE ${table} SET attempts=0,due_at=?,result=NULL WHERE product_id=? AND id=? AND attempts>=6 AND result IS NOT 'delivered'`)
        .bind(now(), p.id, hook)));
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
      metadata: <Badge>{members.length} {members.length === 1 ? 'member' : 'members'}</Badge>,
      sidebarLabel: 'Project permissions',
      sidebar: (
        <DetailBlock title="Project roles">
          <p className="text-sm"><strong>Viewer</strong> can read contacts, segments, campaigns, reports and delivery logs.</p>
          <p className="text-sm"><strong>Support</strong> can send and forward inbox mail, manage internal notes and reply to visitors in live chat.</p>
          <p className="text-sm"><strong>Editor</strong> has viewer access and can manage contacts, templates and automations, including sending campaigns.</p>
          <p className="text-xs text-muted-foreground">Only Support gets inbox access among these roles. Platform administrators manage credentials and membership.</p>
        </DetailBlock>
      ),
      children: (
        <>
          <DetailBlock title="Grant or update access">
            <form method="post" className="flex flex-wrap items-end gap-3">
              <Field className="min-w-48 flex-1">
                <FieldLabel htmlFor="member" help="Use the address the teammate signs in with. Enter an existing member’s address to update their role. Platform administrators already have access.">Email address</FieldLabel>
                <Input type="email" name="email" id="member" required placeholder="teammate@example.com" />
              </Field>
              <Field className="min-w-32">
                <FieldLabel htmlFor="team-role" help="Each person has one role per project. Saving a new role replaces the previous one on their next dashboard request. API key permissions stay separate.">Role</FieldLabel>
                <FormSelect name="role" id="team-role" defaultValue="viewer">
                  <option value="viewer">Viewer</option>
                  <option value="support">Support</option>
                  <option value="editor">Editor</option>
                </FormSelect>
              </Field>
              <Button type="submit">Save access</Button>
            </form>
            <p className="text-xs text-muted-foreground">
              Share <code id="team-login" className="wrap-anywhere">{c.env.APP_URL}/login</code> with the member. No invitation is sent automatically.{' '}
              <Button type="button" size="xs" variant="outline" data-copy="team-login">Copy sign-in link</Button>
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
                <span className="min-w-0 flex-1 truncate text-sm" title={m.email}>{m.email}</span>
                <Badge>{m.role}</Badge>
                <Button type="submit" name="role" value="remove" variant="outline" size="sm" aria-label={'Remove access for ' + m.email}>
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
