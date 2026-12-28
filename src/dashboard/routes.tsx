import { cn } from 'cn';
import { Input } from './ui/input';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { AtSign, Circle, CircleCheck, Braces, Eye, History, Inbox as InboxIcon, Mail, MessagesSquare, Paperclip, Search, SlidersHorizontal, Tag, Users, Workflow, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { Env, Product, Stream } from '../env';
import type { DnsRecord, PushResult } from '../lib/cloudflare';
import { dnsHost, publishedMap, zoneFile } from '../lib/dns';
import { extractVariables } from '../lib/render';
import { HttpError, parseJson } from '../lib/util';
import { dashboardSession } from '../routes/auth';
import { createSetupLink } from '../services/setupLinks';
import {
  awsStatus,
  createApiKey,
  getProductById,
  createProduct,
  deleteProduct,
  fromAddress,
  listApiKeys,
  listIdentities,
  setUpDomain,
  refreshDomainStatus,
  requireProduct,
  revokeApiKey,
  setupAws,
  updateProduct,
} from '../services/products';
import { loginRenderOptions, loginSecretInfo, rotateLoginSecret } from '../services/login';
import { sendEmail } from '../services/send';
import { getSequence, listSequences, listSteps, requireSequence, sequenceStats, upsertSequence } from '../services/sequences';
import {
  deleteTemplate,
  deleteVariant,
  getTemplate,
  listTemplates,
  listTopics,
  listVariants,
  renderVariant,
  requireTemplate,
  upsertTemplate,
  upsertTopic,
} from '../services/templates';
import { dashboardDocument, Flash } from './layout';
import { DetailBlock, DetailJumpLink, DetailLayout, type DetailLayoutProps } from './detail-layout';
import { SequenceFlow, type SequenceFlowProps } from './sequence-flow';
import { ContactsTable, EnrollmentsTable, EventsTable, TopicsTable, type ContactRow, type EnrollmentRow } from './detail-tables';
import { ContactActivity, ContactSidebar, contactPath, recipientLogs } from './contact-timeline';
import { getContactTimeline, messageVisibility, updateContactTopic } from '../services/contactTimeline';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { Field, FieldLabel } from './ui/field';
import { InfoTip } from './ui/info-tip';
import { FormSelect } from './form-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Textarea } from './ui/textarea';
import { ago, StatusPill } from './feedback';
import { ActivityPanel, type ActivityProps } from './activity';
import { activityPeriod, getActivity } from './activity-data';
import { projectPath, type ShellProps } from './shell';
import { DASHBOARD_PAGE_TYPE, MAIL_LIST_HEADER, type DashboardPage, type ReaderUpdate } from './page-data';
import { deleteEventType, listEventTypes, sequencesUsing, upsertEventType } from '../services/events';
import { productChecklist } from '../services/status';
import { checkSenderLogoRecords, getSenderLogo, publishSenderLogo, saveSenderLogo, senderLogoRecords } from '../services/senderLogos';
import { SenderLogoSettings } from './sender-logo';
import {
  addMailbox, attachmentsOf, enableInbox, getInboxDomain, inboxSummary, listMailboxes, removeMailbox, inboxCounts, inboxReady, listedAttachments, listInbox, mailDocument, hasRemoteImages,
  markRead, parseStored, refreshInbox, requireInboundMessage, reviewInboxActivation, setInboxStatus, threadOf,
} from '../services/inbox';
import {
  cloudflareOAuthConfigured, cloudflareOAuthProject, cloudflareStatus, cloudflareZoneChoices, disconnectCloudflare,
  finishCloudflareOAuth, saveCloudflareZone, startCloudflareOAuth,
} from '../services/projectCloudflare';
import { CloudflareSettings } from './cloudflare-settings';
import { AuthChecks, formatBytes, type MailView, SenderAvatar, mailLink, mailQuery, inboxPath, messagePath } from './inbox-views';
import { ReplyComposer, ReplyEntry } from './inbox-reply';
import { prepareReply, sendInboxReply, threadReplies } from '../services/inboxReplies';
import { prepareForward, sendInboxForward } from '../services/inboxManualForward';
import { ForwardComposer } from './inbox-forward';
import { changePush, pushPublicKey, type PushSession } from '../services/inboxPush';
import { addForward, listForwards, removeForward } from '../services/inboxForwarding';
import { BrowserAlerts, ForwardingSettings } from './inbox-delivery';
import { MailWorkspace, type MailData } from './mail-workspace';
import { registerCampaigns } from './campaigns';
import { registerPlatform } from './platform';
import { authorizeTeam, type MemberRole } from '../services/access';
import type { InboundMessage, InboxStatus } from '../env';

/**
 * Secrets shown once (new API keys, signing secrets) ride to the next page in a short-lived,
 * HttpOnly cookie scoped to that page, never in the URL, and are deleted as soon as they're read.
 */
type Once = 'mr_once_key' | 'mr_once_admin_key' | 'mr_once_secret' | 'mr_once_setup';
const putOnce = (c: Context, name: Once, path: string, value: string) =>
  setCookie(c, name, value, { path, httpOnly: true, secure: true, sameSite: 'Strict', maxAge: 120 });
function takeOnce(c: Context, name: Once, path: string): string | undefined {
  const v = getCookie(c, name);
  if (v) deleteCookie(c, name, { path });
  return v;
}

type DashboardProduct = Product & { sender_logo_url: string | null };
type DashEnv = { Bindings: Env; Variables: { email: string; productId: string | null; role?: MemberRole; sessionHash: string; pushSession: PushSession; pageProducts?: DashboardProduct[] } };
type C = Context<DashEnv>;
export type { C, DashEnv };
export { Page, DetailPage, productNav, requirePageProject, go, flash, str, form };
export const dash = new Hono<DashEnv>();

dash.use('*', async (c, next) => {
  const session = await dashboardSession(c);
  if (!session) return c.redirect('/login');
  // Cheap CSRF guard on top of SameSite=Lax cookies.
  if (c.req.method === 'POST') {
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(c.req.url).origin) return c.text('Bad origin', 403);
  }
  c.set('email', session.email);
  c.set('productId', session.productId);
  c.set('sessionHash', session.sessionHash);
  c.set('pushSession', session.pushSession);
  c.header('Cache-Control', 'private, no-store');
  if ('role' in session && session.role) {
    c.set('role', session.role);
    const denied = await authorizeTeam(c);
    if (denied) return denied;
  }
  if (session.productId && c.req.path !== '/cloudflare/callback') {
    const project = await getProductById(c.env, session.productId);
    if (!project) return c.text('Project not found', 404);
    const root = `/p/${project.slug}`;
    if (c.req.path === '/' && c.req.method === 'GET') return c.redirect(root);
    if (c.req.path !== root && !c.req.path.startsWith(`${root}/`)) return c.text('Project access denied', 403);
  }
  await next();
});

const withNotice = (path: string, msg: { ok?: string; err?: string } = {}) => {
  const q = new URLSearchParams();
  if (msg.ok) q.set('ok', msg.ok);
  if (msg.err) q.set('err', msg.err);
  const s = q.toString();
  return s ? `${path}${path.includes('?') ? '&' : '?'}${s}` : path;
};
const go = (c: C, path: string, msg?: { ok?: string; err?: string }) => c.redirect(withNotice(path, msg));
const cloudflareError = (error: unknown) =>
  error instanceof HttpError ? error.message : 'Mailroom could not complete the Cloudflare operation. Try again.';

/** Run a form action; on error, bounce back with the message instead of a 500. */
async function act(c: C, back: string, fn: () => Promise<string | void>) {
  try {
    const ok = await fn();
    return go(c, back, { ok: ok || 'Saved' });
  } catch (e) {
    return go(c, back, { err: e instanceof HttpError ? e.message : `Error: ${(e as Error).message}` });
  }
}

const form = async (c: C) => (await c.req.parseBody({ all: true })) as Record<string, string | string[]>;
const str = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? '') : v == null ? '' : String(v));
const flash = (c: C) => ({ ok: c.req.query('ok'), err: c.req.query('err') });

const productNav = (workspace: Product, section: string) => ({ workspace, section });
registerCampaigns(dash);
registerPlatform(dash);

async function listDashboardProducts(env: Env) {
  const { results } = await env.DB.prepare(
    'SELECT p.*, l.logo_url AS sender_logo_url FROM products p LEFT JOIN product_sender_logos l ON l.product_id = p.id ORDER BY p.name',
  ).all<DashboardProduct>();
  return results;
}

async function requirePageProject(c: C, slug: string) {
  const products = (await listDashboardProducts(c.env)).filter((product) => !c.get('productId') || product.id === c.get('productId'));
  const project = products.find((candidate) => candidate.slug === slug);
  if (!project) throw new HttpError(404, `Product "${slug}" not found`, 'not_found');
  c.set('pageProducts', products);
  return project;
}

async function Page(c: C, title: string, nav: ReturnType<typeof productNav> | { section: string } | undefined, body: ReactNode, { detail, detailHeader, products, mail }: {
  detail?: boolean;
  detailHeader?: ShellProps['detailHeader'];
  products?: DashboardProduct[];
  mail?: MailData;
} = {}) {
  const activeSlug = nav && 'workspace' in nav ? nav.workspace.slug : undefined;
  const workspaces = (products ?? c.get('pageProducts') ?? await listDashboardProducts(c.env))
    .filter((product) => !c.get('productId') || product.id === c.get('productId'))
    .map(({ slug, name, domain, sender_logo_url }) => ({ slug, name, domain, logoUrl: sender_logo_url }));
  const workspace = workspaces.find(({ slug }) => slug === activeSlug);
  const page: DashboardPage = {
    title,
    mail,
    shell: {
      email: c.get('email'),
      role: c.get('role'),
      restricted: Boolean(c.get('productId')),
      section: nav?.section ?? 'overview',
      workspace,
      workspaces,
      detail,
      detailHeader,
    },
    html: renderToString(<>{!detail && <Flash {...flash(c)} />}{body}</>),
  };
  c.header('Vary', 'Accept', { append: true });
  if (mail) c.header('Vary', MAIL_LIST_HEADER, { append: true });
  if (c.req.header('Accept') === DASHBOARD_PAGE_TYPE) {
    // Older clients expect a complete page of HTML until their next document load.
    if (mail && !c.req.header(MAIL_LIST_HEADER)) {
      page.html = renderToString(<MailWorkspace mail={mail} readerHtml={page.html} />);
      delete page.mail;
    }
    return c.body(JSON.stringify(page), 200, { 'Content-Type': `${DASHBOARD_PAGE_TYPE}; charset=utf-8` });
  }
  const url = new URL(c.req.url);
  return c.html(await dashboardDocument(page, url.pathname + url.search));
}

function DetailPage(c: C, nav: ReturnType<typeof productNav>, { title, back, metadata, updated, jump, actions, ...layout }: Omit<DetailLayoutProps, 'notice'> & {
  title: string;
  metadata?: ReactNode;
  updated?: ReactNode;
  jump?: ReactNode;
  back?: NonNullable<ShellProps['detailHeader']>['back'];
  actions?: ReactNode;
}) {
  const message = flash(c);
  const notice = message.ok || message.err ? (
    <div className="space-y-2">
      {message.ok && <Alert role="status" className="border-success/15 bg-success-soft text-success">{message.ok}</Alert>}
      {message.err && <Alert className="border-destructive/20 bg-destructive/6 text-destructive">{message.err}</Alert>}
    </div>
  ) : undefined;
  const body = (
    <>
      <PageHeading title={title} actions={back ? jump : actions}>
        {metadata}
        {updated && <span className="text-xs">{updated}</span>}
      </PageHeading>
      <DetailLayout {...layout} notice={notice} />
    </>
  );
  return Page(c, `${title} · ${nav.workspace.name}`, nav, body, {
    detail: true,
    detailHeader: back ? { title, back, actionsHtml: actions ? renderToString(actions) : undefined } : undefined,
  });
}

function ActivityRegion(props: ActivityProps) {
  return <div id="delivery-activity" data-activity={JSON.stringify(props)} dangerouslySetInnerHTML={{ __html: renderToString(<ActivityPanel {...props} />) }} />;
}

dash.get('/dashboard/activity', async (c) => {
  const slug = c.req.query('project');
  const project = slug ? await requireProduct(c.env, slug) : null;
  return c.json(await getActivity(c.env, activityPeriod(c.req.query('days')), project?.id));
});

// =====================================================================
// Home: products, AWS setup, admin keys
// =====================================================================

const inlineLink = cn(buttonVariants({ variant: 'link' }), 'inline h-auto rounded-sm border-0 p-0 text-[length:inherit] whitespace-normal underline decoration-muted-foreground/50 hover:decoration-current');

function PageHeading({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <header className="section-header">
      <div className="min-w-0">
        <h1 className="page-heading">{title}</h1>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">{children}</div>
      </div>
      {actions}
    </header>
  );
}

dash.get('/', async (c) => {
  const view = c.req.query('view');
  if (view === 'new') {
    return Page(c, 'New project', { section: 'new' }, (
      <>
        <PageHeading title="New project">Create a workspace for one app and its sending domain.</PageHeading>
        <Card className="section-panel">
          <form method="post" action="/products" className="grid gap-4 @min-[40rem]/detail:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="project-name" help="The name shown in the dashboard and in emails that use the product name.">Project name</FieldLabel>
              <Input id="project-name" name="name" placeholder="My app" defaultValue={c.req.query('name') ?? ''} required />
            </Field>
            <Field>
              <FieldLabel htmlFor="project-slug" help="The project identifier used in dashboard links and integrations. Use lowercase letters, numbers, dots, dashes or underscores.">Project slug</FieldLabel>
              <Input id="project-slug" name="slug" placeholder="my-app" defaultValue={c.req.query('slug') ?? ''} required pattern={'[a-z0-9][a-z0-9._\\-]*'} />
            </Field>
            <Field>
              <FieldLabel htmlFor="project-domain" help="Enter the domain you control, such as example.com. You’ll verify its sending subdomains in DNS.">Root domain</FieldLabel>
              <Input id="project-domain" name="domain" placeholder="example.com" defaultValue={c.req.query('domain') ?? ''} required data-clean-domain />
              <p className="mt-1.5 text-xs text-muted-foreground">Mailroom creates separate auth and updates sending addresses under this domain.</p>
            </Field>
            <Field>
              <FieldLabel htmlFor="project-language" help="Use a language code such as en or pt-BR. Mailroom uses this language when a contact has no matching translation.">Default language</FieldLabel>
              <Input id="project-language" name="default_locale" defaultValue={c.req.query('default_locale') || 'en'} />
            </Field>
            <div className="col-span-full flex items-center justify-end gap-2">
              <a href="/" className={buttonVariants({ variant: 'outline' })}>Cancel</a>
              <Button type="submit">Create project</Button>
            </div>
          </form>
        </Card>
      </>
    ));
  }
  if (view === 'settings') {
    const [aws, adminKeys] = await Promise.all([awsStatus(c.env), listApiKeys(c.env, null)]);
    const newKey = takeOnce(c, 'mr_once_admin_key', '/');
    return Page(c, 'Platform settings', { section: 'platform' }, (
      <>
        <PageHeading title="Platform settings">Manage the AWS connection and credentials shared across Mailroom.</PageHeading>
        <div className="settings-panels">
          <Card className="space-y-3">
            <CardTitle>AWS SES <InfoTip label="AWS SES" text="Amazon SES delivers outgoing email. The one-time setup connects delivery, bounce and complaint reports to Mailroom." /></CardTitle>
            {aws.ok ? (
              <dl className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-[minmax(6rem,9rem)_minmax(0,1fr)] sm:gap-x-3 sm:gap-y-2 [&_dt]:text-muted-foreground">
                <dt>Region</dt>
                <dd className="font-mono text-xs">{c.env.AWS_REGION}</dd>
                <dt>Production access</dt>
                <dd>{aws.ProductionAccessEnabled ? <StatusPill status="active" /> : <Badge variant="warning" className="whitespace-normal">sandbox: only verified recipients</Badge>}</dd>
                <dt>Sending</dt>
                <dd>{aws.SendingEnabled ? <StatusPill status="active" /> : <Badge variant="destructive">disabled</Badge>} <span className="text-muted-foreground text-xs leading-relaxed">{aws.EnforcementStatus}</span></dd>
                {aws.SendQuota && (
                  <>
                    <dt>Last 24h</dt>
                    <dd>
                      {aws.SendQuota.SentLast24Hours} / {aws.SendQuota.Max24HourSend} <span className="text-muted-foreground text-xs leading-relaxed">({aws.SendQuota.MaxSendRate}/s)</span>
                    </dd>
                  </>
                )}
                <dt>Bounce/complaint feed</dt>
                <dd>
                  {aws.setupAt ? <StatusPill status="active" /> : <Badge variant="warning">not set up</Badge>}{' '}
                  {aws.setupAt && !aws.subscribedAt && <span className="text-xs leading-relaxed text-muted-foreground">waiting for SNS confirmation</span>}
                </dd>
              </dl>
            ) : (
              <Alert className="border-destructive/20 bg-destructive/6 text-destructive">{aws.error}</Alert>
            )}
            <form method="post" action="/setup" className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="outline">{aws.ok && aws.setupAt ? 'Re-run setup' : 'Run one-time setup'}</Button>
              <span className="text-xs leading-relaxed text-muted-foreground"> Creates the SES configuration set and the SNS bounce/complaint feed. Safe to re-run.</span>
            </form>
          </Card>
          <Card className="space-y-3">
            <CardTitle>Admin API keys <InfoTip label="Admin API keys" text="Admin keys work across projects. Create a project key instead if an integration needs access to only one product." /></CardTitle>
            <p className="text-xs leading-relaxed text-muted-foreground">For agents and scripts managing every product. Product apps should use their own product key.</p>
            {newKey && (
              <Alert role="status" className="space-y-2 border-success/15 bg-success-soft text-success">
                Copy it now, it won't be shown again:
                <pre className="whitespace-pre-wrap break-all">{newKey}</pre>
              </Alert>
            )}
            <KeyTable keys={adminKeys} />
            <form method="post" action="/admin-keys" className="flex flex-wrap items-center gap-2">
              <Input name="name" placeholder="Key name (e.g. claude-agent)" aria-label="Key name" className="min-w-32 flex-1" />
              <Button type="submit" variant="outline">Create</Button>
            </form>
          </Card>
        </div>
      </>
    ));
  }

  const period = activityPeriod(c.req.query('days'));
  const [products, activity, identities] = await Promise.all([
    listDashboardProducts(c.env),
    getActivity(c.env, period),
    c.env.DB.prepare('SELECT product_id, count(*) identities, sum(verified) verified FROM identities GROUP BY product_id')
      .all<{ product_id: string; identities: number; verified: number }>(),
  ]);
  const sending = new Map(identities.results.map((item) => [item.product_id, item]));
  const projects = products.map(({ id, slug, name, domain, sender_logo_url }) => ({
    slug, name, domain, logoUrl: sender_logo_url, verified: sending.get(id)?.verified ?? 0, identities: sending.get(id)?.identities ?? 0,
  }));
  return Page(c, 'Overview', undefined, <ActivityRegion initial={activity} projects={projects} />, { products });
});

const KeyTable = ({ keys }: { keys: Awaited<ReturnType<typeof listApiKeys>> }) =>
  keys.length === 0 ? (
    <p className="text-muted-foreground text-xs leading-relaxed">No keys yet.</p>
  ) : (
    <Table aria-label="API keys">
      <TableBody>
        {keys.map((k) => (
          <TableRow key={k.id}>
            <TableCell>
              <b>{k.name}</b> <Badge>{k.scope}</Badge>
              <div className="font-mono text-xs leading-relaxed text-muted-foreground">{k.prefix}…</div>
            </TableCell>
            <TableCell className="text-xs leading-relaxed text-muted-foreground">used {ago(k.last_used_at)}</TableCell>
            <TableCell className="text-right">
              {k.revoked_at ? (
                <Badge variant="destructive">revoked</Badge>
              ) : (
                <form method="post" action={`/keys/${k.id}/revoke`} data-confirm="Revoke this key? Apps using it will stop working.">
                  <Button type="submit" variant="destructive" size="sm">Revoke</Button>
                </form>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

dash.post('/products', async (c) => {
  const f = await form(c);
  try {
    const p = await createProduct(c.env, { name: str(f.name), slug: str(f.slug), domain: str(f.domain), default_locale: str(f.default_locale) });
    if (!c.env.AWS_ACCESS_KEY_ID || !c.env.AWS_SECRET_ACCESS_KEY) {
      return go(c, projectPath(p.slug, 'domains'), { ok: 'Project created. Connect Amazon SES in Platform settings to begin sending.' });
    }
    return domainResult(c, p, await setUpDomain(c.env, p), 'Project created.');
  } catch (e) {
    const keep = new URLSearchParams({ view: 'new', name: str(f.name), slug: str(f.slug), domain: str(f.domain), default_locale: str(f.default_locale) });
    return go(c, `/?${keep}`, { err: (e as Error).message });
  }
});

dash.post('/setup', (c) => act(c, '/?view=settings', async () => (await setupAws(c.env)).join(' · ')));

dash.post('/admin-keys', async (c) => {
  const f = await form(c);
  const k = await createApiKey(c.env, null, str(f.name) || 'Admin key');
  putOnce(c, 'mr_once_admin_key', '/', k.key);
  return c.redirect('/?view=settings');
});

dash.post('/keys/:id/revoke', async (c) => {
  await revokeApiKey(c.env, c.req.param('id'));
  return c.redirect(c.req.header('referer') || '/');
});

/** How to get the records in when Mailroom can't write them: one file to import, steps for the domain's host. */
const DnsImport = ({ p, host, missing }: { p: Product; host: 'cloudflare' | null; missing: number }) => (
  <Alert role="status">
    {missing === 0 ? (
      <>All records are in public DNS. Verification follows within a few minutes.</>
    ) : host === 'cloudflare' ? (
      <>
        <b>{p.domain} is on Cloudflare. Add all {missing} missing records in one go:</b>
        <ol className="mt-1.5 list-decimal space-y-1 pl-5">
          <li>
            <a className={inlineLink} href={`/p/${p.slug}/dns.txt`}>Download the records file</a>
          </li>
          <li>In Cloudflare, open {p.domain} → DNS → Records → Import and Export → Import, and choose the file.</li>
          <li>
            Leave <b>"Proxy imported DNS records" off</b> (the email records must be "DNS only"), then Import.
          </li>
        </ol>
      </>
    ) : (
      <>
        <b>Add the {missing} missing records below at {p.domain}'s DNS provider.</b> If it can import a zone (BIND) file,{' '}
        <a className={inlineLink} href={`/p/${p.slug}/dns.txt`}>download the records file</a> and import it; otherwise add them one by one.
      </>
    )}
  </Alert>
);

/** Zone (BIND) file with the records that aren't in public DNS yet, for the DNS provider's import. */
dash.get('/p/:slug/dns.txt', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const ids = await listIdentities(c.env, p.id);
  const records = dedupe(ids.flatMap((i) => parseJson<DnsRecord[]>(i.dns_records, [])));
  const published = await publishedMap(records);
  const file = zoneFile(p.domain, records.filter((_, n) => !published[n]), `Mailroom email records for ${p.name}. Import at your DNS provider (Cloudflare: DNS > Records > Import and Export; keep proxying off).`);
  c.header('Content-Type', 'text/plain; charset=utf-8');
  c.header('Content-Disposition', `attachment; filename="mailroom-${p.domain}.txt"`);
  c.header('Cache-Control', 'no-store');
  return c.body(file);
});

// =====================================================================
// Product overview: domains + DNS, settings, API keys
// =====================================================================

dash.get('/p/:slug', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const view = c.req.query('view');
  if (view !== 'domains' && view !== 'settings') {
    const period = activityPeriod(c.req.query('days'));
    const [activity, status] = await Promise.all([getActivity(c.env, period, p.id), productChecklist(c.env, p)]);
    const ids = status.product.sending_domains;
    return Page(c, p.name, productNav(p, 'overview'), (
      <>
        <ActivityRegion restricted={Boolean(c.get('productId'))} workspace={{ slug: p.slug, name: p.name, domain: p.domain }} initial={activity} projects={[{
          slug: p.slug, name: p.name, domain: p.domain,
          identities: ids.length, verified: ids.filter((item) => item.verified).length,
          checklist: status.checklist.map(({ check, ok }) => ({ check, ok })),
        }]} />
      </>
    ));
  }
  if (view === 'settings') {
    const newSetupLink = takeOnce(c, 'mr_once_setup', `/p/${p.slug}`);
    const [keys, loginSecret, senderLogo, choices] = await Promise.all([
      listApiKeys(c.env, p.id), loginSecretInfo(c.env, p.id), getSenderLogo(c.env, p.id),
      cloudflareZoneChoices(c.env, p).then((zones) => ({ zones, error: undefined })).catch((error) => ({
        zones: [], error: cloudflareError(error),
      })),
    ]);
    const connection = await cloudflareStatus(c.env, p);
    const bimiRecords = senderLogoRecords(p, senderLogo);
    const bimiStatus = c.req.query('bimi') === 'check' ? await checkSenderLogoRecords(bimiRecords) : undefined;
    const newKey = takeOnce(c, 'mr_once_key', `/p/${p.slug}`);
    const newLoginSecret = takeOnce(c, 'mr_once_secret', `/p/${p.slug}`);
    const base = c.env.APP_URL.replace(/\/$/, '');
    return Page(c, 'Project settings', productNav(p, 'settings'), (
      <>
        <PageHeading title="Project settings">Manage Cloudflare, sender preferences, sign-in links, and API keys.</PageHeading>
        <div className="settings-panels">
          <div className="min-w-0 divide-y">
            {!c.get('productId') && (
              <Card>
                <form id="domain" method="post" action={`/p/${p.slug}/domain`} className="space-y-4"
                  data-confirm={`Change the root domain for ${p.name}? You’ll need to verify sending and set up inbox routing again.`}>
                  <CardTitle>Project domain</CardTitle>
                  <input type="hidden" name="project_id" value={p.id} />
                  <input type="hidden" name="current_domain" value={p.domain} />
                  <Field>
                    <FieldLabel htmlFor="project-domain" help="Enter the domain you control, such as example.com. You’ll verify its sending subdomains in DNS.">Root domain</FieldLabel>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input id="project-domain" name="domain" className="min-w-40 flex-1" defaultValue={p.domain} required data-clean-domain />
                      <Button type="submit" variant="outline">Update domain</Button>
                    </div>
                  </Field>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Changing this resets sending verification, disconnects the old Cloudflare zone and turns off inbox routing in Mailroom.
                    Existing messages and mailbox names stay here. Review your reply-to address and app URLs separately.
                  </p>
                </form>
              </Card>
            )}
            <CloudflareSettings product={p} status={connection} {...choices} oauth={cloudflareOAuthConfigured(c.env)} />
          </div>
          <Card>
            <form method="post" action={`/p/${p.slug}/settings`} className="space-y-4">
              <CardTitle>Sender settings</CardTitle>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="field-name" help="Your templates can use this name in the subject and email body.">Product name</FieldLabel>
                  <Input id="field-name" name="name" defaultValue={p.name} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="field-from_name" help="The name recipients see next to your email address. Individual templates can override it.">From name</FieldLabel>
                  <Input id="field-from_name" name="from_name" defaultValue={p.from_name} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="field-auth_from_local" help="The part before @ for account messages such as sign-in codes and password resets.">Auth sender</FieldLabel>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Input className="min-w-24 flex-1" id="field-auth_from_local" name="auth_from_local" defaultValue={p.auth_from_local} />
                    <span className="min-w-0 max-w-full break-all font-mono text-xs text-muted-foreground">@auth.{p.domain}</span>
                  </div>
                </Field>
                <Field>
                  <FieldLabel htmlFor="field-updates_from_local" help="The part before @ for campaigns, newsletters and other updates.">Updates sender</FieldLabel>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Input className="min-w-24 flex-1" id="field-updates_from_local" name="updates_from_local" defaultValue={p.updates_from_local} />
                    <span className="min-w-0 max-w-full break-all font-mono text-xs text-muted-foreground">@updates.{p.domain}</span>
                  </div>
                </Field>
                <Field>
                  <FieldLabel htmlFor="field-reply_to" help="Set the address that should receive replies to outgoing messages.">Reply-to (optional)</FieldLabel>
                  <Input id="field-reply_to" name="reply_to" defaultValue={p.reply_to || ''} placeholder={`support@${p.domain}`} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="field-default_locale" help="The fallback language for templates. Use a code such as en or pt-BR.">Default language</FieldLabel>
                  <Input id="field-default_locale" name="default_locale" defaultValue={p.default_locale} />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="field-preferences_url" help="Link to the page in your app where contacts can manage email subscriptions.">Preferences URL</FieldLabel>
                <Input id="field-preferences_url" name="preferences_url" defaultValue={p.preferences_url || ''} placeholder={`https://${p.domain}/settings`} />
              </Field>
              <Field>
                <FieldLabel htmlFor="field-login_base_url" help="Use the URL in your app that checks signed login links before signing someone in.">Login base URL</FieldLabel>
                <Input id="field-login_base_url" name="login_base_url" defaultValue={p.login_base_url || ''} placeholder={`https://api.${p.domain}/email/login`} />
              </Field>
              <Button type="submit">Save</Button>
            </form>
          </Card>

          <SenderLogoSettings product={p} logo={senderLogo} records={bimiRecords} dnsStatus={bimiStatus} cloudflare={connection?.status === 'connected'} />

          <Card id="login" className="space-y-3">
            <CardTitle>Sign-in links <InfoTip label="Sign-in links" text="Use these to sign recipients into your own app from an email. Changing the signing secret invalidates previous links once the app switches to the new secret." /></CardTitle>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Templates can use <code>{'{{ login_url "/path" }}'}</code> (or <code>days=3</code>) for a link that signs the user in. Mailroom signs it with this secret; the app checks it.
            </p>
            {newLoginSecret && (
              <Alert role="status" className="space-y-2 border-success/15 bg-success-soft text-success">
                Copy it into the app's server env now (e.g. <code>MAILROOM_LOGIN_SECRET</code>), it won't be shown again:
                <pre className="whitespace-pre-wrap break-all">{newLoginSecret}</pre>
              </Alert>
            )}
            <p className="text-xs leading-relaxed">
              Base URL: {p.login_base_url ? <code>{p.login_base_url}</code> : <span className="text-muted-foreground">not set</span>}
              <br />
              Signing secret: {loginSecret.set ? <>set {ago(loginSecret.created_at!)}</> : <span className="text-muted-foreground">none yet</span>}
            </p>
            <form method="post" action={`/p/${p.slug}/login-secret`} data-confirm={loginSecret.set ? "Replace the signing secret? Links already sent stop working once the app uses the new one." : undefined}>
              <Button type="submit" variant="outline">{loginSecret.set ? 'Rotate secret' : 'Create secret'}</Button>
            </form>
          </Card>

          <Card id="setup-link" className="space-y-3">
            <CardTitle>Sign-in link <InfoTip label="Sign-in link" text="This one-time link grants access to the project dashboard. Share it privately with a trusted teammate." /></CardTitle>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Signs someone in to {p.name}. The link works once, within 15 minutes.
            </p>
            {newSetupLink && (
              <Alert role="status" className="space-y-2 border-success/15 bg-success-soft text-success">
                Send this link (shown once):
                <pre id="cp-setup" className="whitespace-pre-wrap break-all">{newSetupLink}</pre>
                <Button type="button" variant="outline" size="sm" data-copy="cp-setup">Copy</Button>
              </Alert>
            )}
            <form method="post" action={`/p/${p.slug}/setup-link`}>
              <Button type="submit" variant="outline">Create sign-in link</Button>
            </form>
          </Card>

          <Card className="space-y-3">
            <CardTitle>API keys</CardTitle>
            <p className="text-xs leading-relaxed text-muted-foreground">Use in {p.name}'s backend. Never ship to the browser.</p>
            {newKey && (
              <Alert role="status" className="space-y-2 border-success/15 bg-success-soft text-success">
                Copy it now, it won't be shown again:
                <pre className="whitespace-pre-wrap break-all">{newKey}</pre>
              </Alert>
            )}
            <KeyTable keys={keys} />
            <form method="post" action={`/p/${p.slug}/keys`} className="flex flex-wrap items-center gap-2">
              <Input name="name" placeholder="Key name (e.g. production)" aria-label="Key name" className="min-w-32 flex-1" />
              <FormSelect name="scope" aria-label="Key permissions" defaultValue="test">
                <option value="test">Test · no delivery</option>
                <option value="read">Read only</option>
                <option value="send">Send only</option>
                <option value="full">Full project</option>
              </FormSelect>
              <InfoTip label="Key permissions" text="Test simulates delivery. Read only can inspect data. Send only can deliver real messages. Full project also allows changes to settings and content." />
              <Button type="submit" variant="outline">Create key</Button>
            </form>
            <details id="mcp" className="scroll-mt-20 space-y-3" open={!keys.length}>
              <summary className="cursor-pointer text-sm font-medium hover:underline">Connect a coding agent (MCP)</summary>
              <p className="text-sm text-muted-foreground">Start with a dedicated test key for {p.name}. Send and full keys can trigger real emails. Full keys also allow project edits.</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium">Streamable HTTP</span>
                <Button type="button" size="sm" variant="outline" data-copy="mcp-url">Copy URL</Button>
              </div>
              <pre id="mcp-url" className="whitespace-pre-wrap break-all">{base}/mcp</pre>
              <p className="text-xs text-muted-foreground">Set the Authorization header to <code>Bearer &lt;project key&gt;</code>. Start with <code>verify_project</code> to confirm the project and key permissions.</p>
              <div className="text-xs leading-relaxed">
                <b>Claude Code</b> (run in the app's repo with MAILROOM_API_KEY in your environment)
              </div>
              <pre className="whitespace-pre-wrap break-all">{`claude mcp add --transport http mailroom ${base}/mcp --header "Authorization: Bearer $MAILROOM_API_KEY"`}</pre>
              <div className="text-xs leading-relaxed">
                <b>Codex</b> (~/.codex/config.toml, with MAILROOM_API_KEY in your environment)
              </div>
              <pre>{`[mcp_servers.mailroom]
  url = "${base}/mcp"
  bearer_token_env_var = "MAILROOM_API_KEY"`}</pre>
              <div className="text-xs leading-relaxed">
                <b>Then tell the agent</b>
              </div>
              <pre className="whitespace-pre-wrap break-all">Connect to Mailroom and run verify_project with product set to {p.slug}. Confirm the project and key permissions before changing anything.</pre>
              <div className="text-xs leading-relaxed text-muted-foreground">
                Getting started (public): <a className={inlineLink} href={`${base}/llms.txt`}>{base}/llms.txt</a>
              </div>
            </details>
            <details className="space-y-2">
              <summary className="cursor-pointer text-sm font-medium hover:underline">Quick start (REST)</summary>
              <pre className="whitespace-pre-wrap break-all">{`# Auth email (sign-in link, code, reset)
  curl -X POST ${base}/v1/send \\
    -H "Authorization: Bearer $MAILROOM_API_KEY" -H "content-type: application/json" \\
    -d '{"template":"login-code","to":"user@example.com","locale":"en","data":{"code":"123456"}}'

  # Event (declare it first; starts / stops sequences)
  curl -X POST ${base}/v1/events \\
    -H "Authorization: Bearer $MAILROOM_API_KEY" -H "content-type: application/json" \\
    -d '{"event":"user.signed_up","user":{"id":"u_1","email":"user@example.com","locale":"en","attributes":{"first_name":"Ana"}}}'`}</pre>
            </details>
          </Card>
        </div>
        {!c.get('productId') && (
          <Card className="section-panel">
            <CardTitle className="text-destructive">Delete project</CardTitle>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Permanently delete {p.name}, including contacts, templates, flows, messages, uploaded logos and API keys.
              DNS records, SES identities and Cloudflare routing rules remain at their providers.
            </p>
            <form method="post" action={`/p/${p.slug}/delete`} className="mt-4"
              data-confirm={`Permanently delete ${p.name} (${p.domain})? This cannot be undone.`}>
              <input type="hidden" name="project_id" value={p.id} />
              <input type="hidden" name="current_domain" value={p.domain} />
              <Field>
                <FieldLabel htmlFor="confirm-slug">Type <code>{p.slug}</code> to confirm deletion</FieldLabel>
                <div className="flex flex-wrap items-center gap-2">
                  <Input id="confirm-slug" name="confirm_slug" className="max-w-xs" autoComplete="off" required />
                  <Button type="submit" variant="destructive">Delete project</Button>
                </div>
              </Field>
            </form>
          </Card>
        )}
      </>
    ));
  }

  const ids = await listIdentities(c.env, p.id);
  const push = c.req.query('push') ? parseJson<{ zone: string | null; results: PushResult[] }>(c.req.query('push'), { zone: null, results: [] }) : null;
  const provisioned = ids.some((i) => i.dns_records !== '[]');
  const allVerified = ids.length > 0 && ids.every((i) => i.verified);
  const recordCount = dedupe(ids.flatMap((i) => parseJson<DnsRecord[]>(i.dns_records, []))).length;
  // Only asked while something is still unverified: is the zone ours (Mailroom wrote the records) or not.
  const connection = provisioned && !allVerified ? await cloudflareStatus(c.env, p) : null;
  const zone = connection?.status === 'connected' ? { name: connection.zone_name } : null;
  const allRecords = dedupe(ids.flatMap((i) => parseJson<DnsRecord[]>(i.dns_records, [])));
  const [published, dnsProvider] = provisioned && !allVerified && !zone ? await Promise.all([publishedMap(allRecords), dnsHost(p.domain)]) : [allRecords.map(() => true), null];
  const status = await productChecklist(c.env, p);
  return Page(c, 'Sending domains', productNav(p, 'domains'), (
    <>
      <PageHeading title="Sending domains">
        Set up email delivery and check DNS for {p.domain}.{' '}
        {!c.get('productId') && <a className={inlineLink} href={projectPath(p.slug, 'settings') + '#domain'}>Change domain</a>}
      </PageHeading>
      <Card className="section-panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="mb-0">Domain verification <InfoTip label="Domain verification" text="Set up the auth and updates subdomains with Amazon SES. A connected Cloudflare zone can publish records for you. Otherwise, copy the records to your DNS provider." /></CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            {provisioned && (
              <form method="post" action={`/p/${p.slug}/refresh`}>
                <Button type="submit" variant={allVerified ? 'outline' : 'default'}>Check status</Button>
              </form>
            )}
            <form method="post" action={`/p/${p.slug}/provision`}>
              <Button type="submit" variant={provisioned ? 'outline' : 'default'}>{provisioned ? 'Re-sync' : 'Set up sending domains'}</Button>
            </form>
          </div>
        </div>
        {push && (
          <Alert className={push.results.some((r) => r.action === 'error') ? 'border-destructive/20 bg-destructive/6 text-destructive' : 'border-success/15 bg-success-soft text-success'}>
            {push.zone ? (
              <>
                Cloudflare zone <b>{push.zone}</b>:{' '}
                {push.results.map((r) => (
                  <div key={r.record.type + r.record.name + r.record.value} className="text-xs leading-relaxed">
                    <StatusPill status={r.action} /> <span className="font-mono text-xs">{r.record.type} {r.record.name}</span> {r.detail && <span>— {r.detail}</span>}
                  </div>
                ))}
                <div className="mt-1.5 text-xs leading-relaxed">SES usually verifies within a few minutes. Mailroom re-checks automatically.</div>
              </>
            ) : (
              <>This domain isn't in your Cloudflare account (or the API token can't see it). Add the records below at your DNS provider.</>
            )}
          </Alert>
        )}
        <div className="grid gap-5 @min-[52rem]/detail:grid-cols-2">
          {ids.map((i) => {
            const recs = parseJson<DnsRecord[]>(i.dns_records, []);
            const from = fromAddress(p, i.stream);
            return (
              <div key={i.id} className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 justify-between">
                  <div>
                    <Badge>{i.stream}</Badge> <b className="font-mono text-xs">{i.domain}</b>
                  </div>
                  {i.verified ? <StatusPill status="verified" /> : <StatusPill status={i.dkim_status || (recs.length ? 'pending' : 'not_started')} />}
                </div>
                <div className="my-1.5 text-xs leading-relaxed text-muted-foreground">
                  Sends as <span className="font-mono text-xs">{from.header}</span>
                  <br />
                  DKIM: {i.dkim_status || '—'} · MAIL FROM ({i.mail_from_domain}): {i.mail_from_status || '—'} · checked {ago(i.last_checked_at)}{' '}
                  <InfoTip label="DKIM and MAIL FROM" text="DKIM lets receiving servers verify that the email was signed for your domain. MAIL FROM is the domain used to handle delivery failures." />
                </div>
                {i.last_error && <Alert className="border-destructive/20 bg-destructive/6 text-destructive">{i.last_error}</Alert>}
              </div>
            );
          })}
        </div>
        {provisioned && !allVerified && !push && (
          <Alert role="status">
            {zone ? (
              <>DNS for {p.domain} is in Mailroom's Cloudflare account (zone <b>{zone.name}</b>), so Mailroom adds these records itself. Verification usually takes a few minutes; it's checked every minute.</>
            ) : (
              <>
                <b>{p.domain} isn't in Mailroom's Cloudflare account.</b> Whoever manages its DNS adds the records below (you can <a className={inlineLink} href={projectPath(p.slug, 'settings') + '#setup-link'}>send them a sign-in link</a>).
              </>
            )}
          </Alert>
        )}
        {provisioned && !allVerified && !zone && <DnsImport p={p} host={dnsProvider} missing={published.filter((x) => !x).length} />}
        {provisioned && (
          <details className="space-y-2" open={!allVerified}>
            <summary className="cursor-pointer text-sm font-medium hover:underline">DNS records ({recordCount})</summary>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Value</TableHead>
                  <TableHead>Purpose</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {dedupe(ids.flatMap((i) => parseJson<DnsRecord[]>(i.dns_records, []))).map((r) => (
                  <TableRow key={r.type + r.name + r.value}>
                    <TableCell className="font-mono text-xs">{r.type}</TableCell>
                    <TableCell className="min-w-32 font-mono text-xs whitespace-normal wrap-anywhere">{r.name}</TableCell>
                    <TableCell className="min-w-32 font-mono text-xs whitespace-normal wrap-anywhere">
                      {r.priority != null && `${r.priority} `}
                      {r.value}
                    </TableCell>
                    <TableCell className="min-w-28 whitespace-normal text-xs leading-relaxed text-muted-foreground">{r.purpose}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        )}
      </Card>

      <Card className="section-panel">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="checklist" className="mb-0 scroll-mt-20">Checklist <InfoTip label="Sending checklist" text="Check which parts of the project are ready for delivery. Each unfinished item includes the next step." /></CardTitle>
          {status.ready ? <Badge variant="success">ready</Badge> : <Badge variant="warning">{status.checklist.filter((i) => !i.ok).length} to do</Badge>}
        </div>
        <Table aria-label="Sending checklist">
          <TableBody>
            {status.checklist.map((i) => (
              <TableRow key={i.check}>
                <TableCell className="w-8 align-top">
                  {i.ok ? <CircleCheck className="size-4 text-success" aria-label="Ready" /> : <Circle className="size-4 text-muted-foreground" aria-label="To do" />}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <b>{i.check}</b>
                  {i.detail && <div className="text-xs leading-relaxed text-muted-foreground whitespace-normal wrap-anywhere">{i.detail}</div>}
                  {!i.ok && i.fix && <div className="text-xs leading-relaxed">{i.fix}</div>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {status.notes.length > 0 && <div className="mt-2 text-xs leading-relaxed text-muted-foreground">{status.notes.join(' · ')}</div>}
      </Card>

    </>
  ));
});

function dedupe(rs: DnsRecord[]) {
  const seen = new Set<string>();
  return rs.filter((r) => {
    const k = `${r.type}|${r.name}|${r.value}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

/** After setting up a domain: say what happened, and what (if anything) a person still has to do. */
function domainResult(c: C, p: Product, r: Awaited<ReturnType<typeof setUpDomain>>, lead = '') {
  const back = projectPath(p.slug, 'domains');
  if (r.error) return go(c, back, { err: `${lead} ${r.error.replace(/\.$/, '')}. Fix that, then try again from the Sending domains card.`.trim() });
  if (!r.zone)
    return go(c, back, {
      ok: `${lead} Sending domains created in SES. ${p.domain} isn't in Mailroom's Cloudflare account, so add the DNS records below at its DNS provider, or send a setup link to whoever manages it.`.trim(),
    });
  const failed = r.results.filter((x) => x.action === 'error');
  return c.redirect(`${back}&push=${encodeURIComponent(JSON.stringify(r))}${failed.length ? '' : `&ok=${encodeURIComponent(`${lead} Sending domains created and DNS added in Cloudflare. SES usually verifies within a few minutes.`.trim())}`}`);
}

/** Create/refresh the SES identities and (re)write the DNS records into Cloudflare when the zone is there. */
dash.post('/p/:slug/provision', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  return domainResult(c, p, await setUpDomain(c.env, p));
});

dash.post('/p/:slug/refresh', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  return act(c, projectPath(p.slug, 'domains'), async () => {
    const ids = await refreshDomainStatus(c.env, p);
    return ids.every((i) => i.verified) ? 'Both sending domains are verified. You can send.' : 'Status refreshed. Still waiting on DNS/verification.';
  });
});

// Setup links let a guest configure a project, but only a full dashboard session can
// replace its domain or delete it. Reject stale forms even if a slug has been reused.
async function projectAdminAction(c: C, run: (project: Product, fields: Awaited<ReturnType<typeof form>>) => Promise<Response>) {
  if (c.get('productId')) return c.text('Administrator access required', 403);
  const project = await requireProduct(c.env, c.req.param('slug')!);
  const fields = await form(c);
  const back = projectPath(project.slug, 'settings');
  if (fields.project_id !== project.id || fields.current_domain !== project.domain) {
    return go(c, back, { err: 'This project has changed. Check its current settings and try again.' });
  }
  try {
    return await run(project, fields);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return go(c, back, { err: error.message });
  }
}

dash.post('/p/:slug/domain', (c) => projectAdminAction(c, async (p, fields) => {
  const updated = await updateProduct(c.env, p, { domain: str(fields.domain) });
  if (updated.domain === p.domain) return go(c, projectPath(p.slug, 'settings'), { ok: 'Domain unchanged.' });
  return go(c, projectPath(p.slug, 'domains'), {
    ok: `Domain updated to ${updated.domain}. Set up sending domains below, then turn on the inbox if needed. Old DNS and routing rules remain at your provider.`,
  });
}));

dash.post('/p/:slug/delete', (c) => projectAdminAction(c, async (p, fields) => {
  if (str(fields.confirm_slug).trim() !== p.slug) {
    throw new HttpError(400, `Type "${p.slug}" to confirm deletion. Nothing was deleted.`, 'confirmation_required');
  }
  const { cleanupPending } = await deleteProduct(c.env, p);
  return go(c, '/', { ok: `${p.name} deleted.${cleanupPending ? ' Stored files are still being removed.' : ''}` });
}));

dash.post('/p/:slug/settings', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  return act(c, projectPath(p.slug, 'settings'), async () => {
    await updateProduct(c.env, p, {
      name: str(f.name),
      from_name: str(f.from_name),
      auth_from_local: str(f.auth_from_local),
      updates_from_local: str(f.updates_from_local),
      reply_to: str(f.reply_to),
      default_locale: str(f.default_locale),
      preferences_url: str(f.preferences_url),
      login_base_url: str(f.login_base_url),
    });
  });
});

const cloudflareSettingsPath = (product: Product) => `/p/${product.slug}?view=settings`;

dash.post('/p/:slug/cloudflare/connect', async (c) => {
  const product = await requireProduct(c.env, c.req.param('slug'));
  try {
    const authorize = await startCloudflareOAuth(c.env, product, c.get('sessionHash'));
    return c.redirect(authorize, 303);
  } catch (error) {
    return go(c, cloudflareSettingsPath(product), { err: cloudflareError(error) });
  }
});

dash.get('/cloudflare/callback', async (c) => {
  c.header('Referrer-Policy', 'no-referrer');
  const state = c.req.query('state') || '';
  const sessionHash = c.get('sessionHash');
  const productId = await cloudflareOAuthProject(c.env, state, sessionHash);
  if (!productId) return c.text('Cloudflare authorization expired. Open Project settings and connect again.', 400);
  if (c.get('productId') && c.get('productId') !== productId) return c.text('Project access denied', 403);
  const product = await getProductById(c.env, productId);
  if (!product) return c.text('Project not found', 404);
  try {
    await finishCloudflareOAuth(c.env, product, sessionHash, state, c.req.query('code'));
    return go(c, cloudflareSettingsPath(product), { ok: 'Cloudflare authorized. Review the selected zone in Project settings.' });
  } catch (error) {
    return go(c, cloudflareSettingsPath(product), { err: cloudflareError(error) });
  }
});

dash.post('/p/:slug/cloudflare/zone', async (c) => {
  const product = await requireProduct(c.env, c.req.param('slug'));
  try {
    await saveCloudflareZone(c.env, product, str((await form(c)).zone_id));
    return go(c, cloudflareSettingsPath(product), { ok: `Verified ${product.domain} in Cloudflare` });
  } catch (error) {
    return go(c, cloudflareSettingsPath(product), { err: cloudflareError(error) });
  }
});

dash.post('/p/:slug/cloudflare/disconnect', async (c) => {
  const product = await requireProduct(c.env, c.req.param('slug'));
  try {
    await disconnectCloudflare(c.env, product);
    return go(c, cloudflareSettingsPath(product), { ok: 'Cloudflare disconnected from this project' });
  } catch (error) {
    return go(c, cloudflareSettingsPath(product), { err: cloudflareError(error) });
  }
});

dash.post('/p/:slug/sender-logo', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  return act(c, projectPath(p.slug, 'settings'), async () => {
    const fields = await c.req.parseBody();
    const upload = fields.logo_file;
    await saveSenderLogo(c.env, p, {
      logoUrl: str(fields.logo_url),
      certificateUrl: str(fields.certificate_url),
      upload: upload instanceof File && upload.name ? upload : undefined,
    });
    return 'Sender logo settings saved.';
  });
});

dash.post('/p/:slug/sender-logo/publish', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  return act(c, projectPath(p.slug, 'settings'), () => publishSenderLogo(c.env, p));
});

dash.post('/p/:slug/login-secret', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const { secret } = await rotateLoginSecret(c.env, p);
  putOnce(c, 'mr_once_secret', `/p/${p.slug}`, secret);
  return c.redirect(projectPath(p.slug, 'settings') + '#login');
});

dash.post('/p/:slug/setup-link', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const link = await createSetupLink(c.env, p);
  putOnce(c, 'mr_once_setup', `/p/${p.slug}`, link.url);
  return c.redirect(projectPath(p.slug, 'settings') + '#setup-link');
});

dash.post('/p/:slug/keys', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  const k = await createApiKey(c.env, p.id, str(f.name) || 'API key', (str(f.scope) || 'test') as import('../services/products').KeyScope);
  putOnce(c, 'mr_once_key', `/p/${p.slug}`, k.key);
  return c.redirect(projectPath(p.slug, 'settings'));
});

// =====================================================================
// Templates
// =====================================================================

dash.get('/p/:slug/templates', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const [rows, topics] = await Promise.all([listTemplates(c.env, p.id), listTopics(c.env, p.id)]);
  const groups: Record<Stream, typeof rows> = { auth: rows.filter((r) => r.stream === 'auth'), updates: rows.filter((r) => r.stream === 'updates') };
  return DetailPage(c, productNav(p, 'templates'), {
    title: 'Templates',
    metadata: <><Badge>{rows.length} {rows.length === 1 ? 'template' : 'templates'}</Badge><span>Edit each language and variant, or sync templates through <code>PUT /v1/templates/:key</code>.</span></>,
    actions: <DetailJumpLink href="#new-template">New template</DetailJumpLink>,
    sidebarLabel: 'New template',
    sidebar: (
      <DetailBlock title="New template" id="new-template" icon={Mail}>
        <form method="post" action={`/p/${p.slug}/templates`} data-new-template className="space-y-4">
          <Field>
            <FieldLabel htmlFor="field-key" help="Your app and sequences use this identifier to find the template. Use a short key like welcome or weekly-news.">Key</FieldLabel>
            <Input id="field-key" name="key" placeholder="welcome" required maxLength={100} pattern={'[a-zA-Z0-9][a-zA-Z0-9._\\-]*'} />
          </Field>
          <Field>
            <FieldLabel htmlFor="field-name" help="Give the template a recognizable name for the team. Recipients see the subject line instead.">Name</FieldLabel>
            <Input id="field-name" name="name" placeholder="Welcome email" />
          </Field>
          <Field>
            <FieldLabel htmlFor="field-stream" help="Choose updates for marketing and newsletters that people can unsubscribe from. Reserve auth for essential account messages such as sign-in codes.">Stream</FieldLabel>
            <FormSelect id="field-stream" name="stream">
              <option value="updates">updates (can be unsubscribed)</option>
              <option value="auth">auth (OTP, magic links, resets)</option>
            </FormSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="field-topic" help="Choose an existing key or enter a new one to create a topic. Leave blank for general updates. Auth messages ignore topics.">Topic</FieldLabel>
            <Input id="field-topic" name="topic" list="topics" placeholder="All updates" />
            <datalist id="topics">
              {topics.map((t) => (
                <option key={t.key} value={t.key} />
              ))}
            </datalist>
          </Field>
          <Button type="submit">Create & edit</Button>
        </form>
      </DetailBlock>
    ),
    children: (
      <div className="template-groups">
        {(['auth', 'updates'] as Stream[]).map((s) => (
          <Card key={s} className="table-panel">
            <CardTitle className="table-panel-title">
              {s === 'auth' ? 'Auth' : 'Updates'} <span className="text-muted-foreground">· {s}.{p.domain}</span>
            </CardTitle>
            {groups[s].length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-muted-foreground">No {s === 'auth' ? 'authentication' : 'update'} templates yet.</div>
            ) : (
              <Table aria-label={`${s} templates`}>
                <TableBody>
                  {groups[s].map((t) => (
                    <TableRow key={t.key}>
                      <TableCell>
                        <a className={inlineLink} href={`/p/${p.slug}/templates/${t.key}`}>
                          <b>{t.name}</b>
                        </a>
                        <div className="font-mono text-xs leading-relaxed text-muted-foreground">{t.key}</div>
                      </TableCell>
                      <TableCell className="text-xs leading-relaxed">{t.topic ? <Badge>{t.topic}</Badge> : null}</TableCell>
                      <TableCell className="text-xs leading-relaxed font-mono">{t.variant_list || <Badge variant="warning">empty</Badge>}</TableCell>
                      <TableCell className="text-xs leading-relaxed text-muted-foreground text-right">{ago(t.updated_at)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        ))}
      </div>
    ),
  });
});

dash.post('/p/:slug/templates', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  const key = str(f.key).trim();
  try {
    if (await getTemplate(c.env, p.id, key)) throw new HttpError(409, `Template "${key}" already exists`);
    await upsertTemplate(c.env, p, key, {
      name: str(f.name) || key,
      stream: str(f.stream) as Stream,
      topic: str(f.topic) || null,
      variants: [
        {
          locale: p.default_locale,
          subject: 'Hello {{ user.first_name | "there" }}',
          html: `<!doctype html>\n<html>\n<body style="margin:0;padding:24px;background:#f6f6f6;font-family:Arial,sans-serif">\n  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px">\n    <tr><td style="padding:32px">\n      <h1 style="margin:0 0 16px;font-size:22px">Hi {{ user.first_name | "there" }},</h1>\n      <p style="margin:0 0 16px;line-height:1.5">Write your email here.</p>\n      <p style="margin:0;color:#888;font-size:12px">{{ product.name }}{{#if preferences_url}} · <a href="{{ preferences_url }}" style="color:#888">Manage emails</a>{{/if}}</p>\n    </td></tr>\n  </table>\n</body>\n</html>`,
        },
      ],
      sample_data: { user: { first_name: 'Ana' } },
    });
    return c.redirect(`/p/${p.slug}/templates/${key}`);
  } catch (e) {
    return go(c, `/p/${p.slug}/templates`, { err: (e as Error).message });
  }
});

dash.get('/p/:slug/templates/:key', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const t = await requireTemplate(c.env, p.id, c.req.param('key'));
  const [variants, topics] = await Promise.all([listVariants(c.env, t.id), listTopics(c.env, p.id)]);
  const wantNew = c.req.query('new') === '1';
  const locale = c.req.query('locale');
  const variant = c.req.query('variant') || 'default';
  const current = wantNew ? null : variants.find((v) => v.locale === locale && v.variant === variant)
    ?? variants.find((v) => v.locale === p.default_locale && v.variant === 'default') ?? variants[0] ?? null;
  const copy = wantNew ? variants.find((v) => v.id === c.req.query('copy')) : undefined;
  const contents = copy ?? current;
  const suggested = copy ? 'alternative' : 'default';
  let nextName = suggested;
  for (let i = 2; copy && variants.some((v) => v.locale === copy.locale && v.variant === nextName); i++) {
    nextName = suggested + '-' + i;
  }
  const usedIn = (
    await c.env.DB.prepare(
      'SELECT s.key, s.name FROM sequence_steps st JOIN sequences s ON s.id = st.sequence_id WHERE s.product_id = ? AND st.template_key = ? GROUP BY s.id',
    )
      .bind(p.id, t.key)
      .all<{ key: string; name: string }>()
  ).results;
  const vars = extractVariables(...variants.flatMap((v) => [v.subject, v.html, v.text]));
  const tbase = `/p/${p.slug}/templates/${t.key}`;
  return DetailPage(c, productNav(p, 'templates'), {
    title: t.name,
    back: { href: projectPath(p.slug, 'templates'), label: 'Back to templates' },
    metadata: (
      <>
        <code>{t.key}</code>
        <Badge variant="brand">{t.stream}</Badge>
        {t.topic && <Badge>{t.topic}</Badge>}
        <span>{fromAddress(p, t.stream, t).header}</span>
      </>
    ),
    updated: <time dateTime={new Date(t.updated_at).toISOString()}>Updated {ago(t.updated_at)}</time>,
    jump: <DetailJumpLink href="#template-preview">Preview</DetailJumpLink>,
    actions: (
      <>
        <form method="post" action={`${tbase}/delete`} data-confirm="Delete this template and all its variants?">
          <Button type="submit" variant="destructive" size="sm">Delete template</Button>
        </form>
        <Button type="submit" size="sm" form="editor">Save {current ? `${current.locale}${current.variant !== 'default' ? ' · ' + current.variant : ''}` : 'variant'}</Button>
      </>
    ),
    wideSidebar: true,
    sidebarLabel: 'Template preview and related information',
    sidebar: (
      <>
        <DetailBlock title="Live preview" id="template-preview" icon={Eye} help="Check the subject, HTML and plain text with your sample values. Previewing never sends email.">
          <div className="flex flex-wrap items-center gap-2 justify-between">
            <div role="group" aria-label="Preview format" className="flex gap-1 rounded-lg bg-muted p-1">
              <Button type="button" variant="ghost" size="sm" className="aria-pressed:bg-background aria-pressed:border-border" data-view="html" aria-pressed="true">HTML</Button>
              <Button type="button" variant="ghost" size="sm" className="aria-pressed:bg-background aria-pressed:border-border" data-view="text" aria-pressed="false">Text</Button>
            </div>
            <span className="text-xs leading-relaxed text-muted-foreground" id="pv-status" role="status" />
          </div>
          <p className="text-sm"><span className="text-muted-foreground">Subject</span> <b id="pv-subject" /></p>
          <iframe id="pv-html" title="Email preview" className="preview-frame" sandbox="" />
          <pre id="pv-text" className="preview-text" style={{ display: 'none' }} />
        </DetailBlock>
        <DetailBlock title="Sample data" icon={Braces} help="Use fictional example values for the preview and test email. Sample data is saved with the template and shared across variants.">
          <p className="text-xs leading-relaxed text-muted-foreground mb-2">
            Variables found: {vars.length ? vars.map((v) => <code key={v} className="mr-1">{v}</code>) : 'none'}. Always available:{' '}
            <code>user.*</code> <code>product.name</code> <code>email</code> <code>unsubscribe_url</code>.
          </p>
          <Textarea aria-label="Sample data JSON" form="editor" name="sample_data" rows={6} spellCheck={false} defaultValue={JSON.stringify(parseJson(t.sample_data, {}), null, 2)} />
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Test recipient" form="editor" name="test_to" type="email" placeholder="Send a test to…" className="flex-1" />
            <Button type="submit" variant="outline" form="editor" formAction={`${tbase}/test`} formNoValidate data-test-send disabled={!current}>Send test</Button>
            <InfoTip label="Send test" text="This sends a real email to the address you enter, using the saved version and sample values. Use the live preview to check changes without delivering email." />
          </div>
          <p data-test-hint className="text-xs text-muted-foreground">{current ? 'Sends the saved version to this address.' : 'Save this variant before sending a test.'}</p>
        </DetailBlock>
        {usedIn.length > 0 && (
          <DetailBlock title="Used in flows" icon={Workflow}>
            <ul className="space-y-2">
              {usedIn.map((s) => <li key={s.key}><a className={inlineLink} href={`/p/${p.slug}/sequences/${s.key}`}>{s.name}</a></li>)}
            </ul>
          </DetailBlock>
        )}
      </>
    ),
    children: (
      <form method="post" action={tbase} id="editor" data-preview={`${tbase}/preview`} className="detail-stack"
        data-variants={JSON.stringify(variants.map((v) => [v.locale, v.variant]))}>
        <DetailBlock title="Variants" help="Add a translation or compare two messages. Duplicate a saved version to start an A/B test with the same content.">
          <nav aria-label="Template variants" className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            {variants.map((v) => (
              <a key={v.id} href={`${tbase}?locale=${encodeURIComponent(v.locale)}&variant=${encodeURIComponent(v.variant)}`} className={buttonVariants({ variant: v.id === current?.id ? 'outline' : 'ghost', size: 'sm' })} aria-current={v.id === current?.id ? 'page' : undefined}>
                {v.locale}{v.variant !== 'default' && <span className="text-muted-foreground"> · {v.variant}</span>}
              </a>
            ))}
            <a href={`${tbase}?new=1`} className={buttonVariants({ variant: wantNew ? 'outline' : 'ghost', size: 'sm' })} aria-current={wantNew ? 'page' : undefined}>Add variant</a>
            {current && <a href={`${tbase}?new=1&copy=${encodeURIComponent(current.id)}`} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>Duplicate variant</a>}
          </nav>
          {copy && <p className="text-xs text-muted-foreground">Copy of {copy.locale} · {copy.variant}. Edit the subject or message and save it under a new name.</p>}
          <div className="detail-form-grid">
            <Field>
              <FieldLabel htmlFor="field-locale" help="Use a language code such as en or pt-BR. Keep the same variant name across translations.">Language</FieldLabel>
              <Input id="field-locale" name="locale" defaultValue={contents?.locale || ''} placeholder="e.g. es, pt-BR" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="field-variant" help="Use default for the main version. Give an alternative a different name, such as short, to compare it in a campaign.">Variant</FieldLabel>
              <Input id="field-variant" name="variant" defaultValue={current?.variant || nextName} maxLength={100} aria-describedby="variant-error" />
              <span id="variant-error" role="alert" className="text-xs text-destructive empty:hidden" />
            </Field>
          </div>
          <input type="hidden" name="orig_locale" defaultValue={current?.locale || ''} />
          <input type="hidden" name="orig_variant" defaultValue={current?.variant || ''} />
        </DetailBlock>
        <DetailBlock title="Email content">
          <Field>
            <FieldLabel htmlFor="field-subject" help="This is the subject recipients see. Try a variable like {{ user.first_name }} and check it in the live preview.">Subject</FieldLabel>
            <Input id="field-subject" name="subject" defaultValue={contents?.subject || ''} required />
          </Field>
          <div data-email-builder />
          <Field>
            <FieldLabel htmlFor="field-html" help="Edit the email source here. The preview renders your changes with sample data before you save.">HTML</FieldLabel>
            <Textarea id="field-html" name="html" rows={12} spellCheck={false} defaultValue={contents?.html || ''} />
          </Field>
          <Field>
            <FieldLabel htmlFor="field-text" help="Leave this blank to generate text from HTML, or write your own version for readers who prefer plain text.">Plain text (optional)</FieldLabel>
            <Textarea id="field-text" name="text" rows={6} spellCheck={false} defaultValue={contents?.text || ''} />
          </Field>
        </DetailBlock>
        <DetailBlock title="Template settings" help="Changes to the sender, name or topic apply to all languages and variants of this template.">
          <div className="detail-form-grid">
            <Field>
              <FieldLabel htmlFor="field-name" help="This name identifies the template across every language and variant.">Name</FieldLabel>
              <Input id="field-name" name="name" defaultValue={t.name} />
            </Field>
            <Field>
              <FieldLabel htmlFor="field-from_name" help="Override the sender name for every variant of this template. Leave blank to use the project default.">From name</FieldLabel>
              <Input id="field-from_name" name="from_name" placeholder={p.from_name} defaultValue={t.from_name || ''} />
            </Field>
            <Field>
              <FieldLabel htmlFor="field-from_local" help="Enter just the part before @ to override the project’s sender for this template.">From address</FieldLabel>
              <Input id="field-from_local" name="from_local" defaultValue={t.from_local || ''} placeholder={t.stream === 'auth' ? p.auth_from_local : p.updates_from_local} />
            </Field>
            <Field>
              <FieldLabel htmlFor="field-reply_to" help="Set where replies to this template go. Leave blank to use the project’s reply address.">Reply-to (optional)</FieldLabel>
              <Input id="field-reply_to" name="reply_to" defaultValue={t.reply_to || ''} placeholder={p.reply_to || ''} />
            </Field>
            {t.stream === 'updates' && <Field>
              <FieldLabel htmlFor="field-topic" help="This preference applies to all variants. Use an existing topic key or enter a new one. An empty field means general updates.">Topic</FieldLabel>
              <Input id="field-topic" name="topic" defaultValue={t.topic || ''} list="topics" placeholder="All updates" />
              <datalist id="topics">
                {topics.map((x) => (
                  <option key={x.key} value={x.key} />
                ))}
              </datalist>
            </Field>}
          </div>
          {current && variants.length > 1 && (
            <Button type="submit" variant="destructive" formAction={`${tbase}/delete-variant`} formNoValidate data-confirm="Delete this variant?">Delete variant</Button>
          )}
        </DetailBlock>
      </form>
    ),
  });
});

dash.post('/p/:slug/templates/:key', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const t = await requireTemplate(c.env, p.id, c.req.param('key'));
  const f = await form(c);
  const locale = (str(f.locale).trim() || p.default_locale).replace('_', '-');
  const variant = str(f.variant).trim() || 'default';
  const back = `/p/${p.slug}/templates/${t.key}?locale=${encodeURIComponent(locale)}&variant=${encodeURIComponent(variant)}`;
  return act(c, back, async () => {
    const ol = str(f.orig_locale), ov = str(f.orig_variant) || 'default';
    const renamed = ol !== locale || ov !== variant;
    if (renamed && (await listVariants(c.env, t.id)).some((v) => v.locale === locale && v.variant === variant)) {
      throw new HttpError(409, 'That variant already exists in this language. Choose a different name.');
    }
    let sample: Record<string, unknown> | undefined;
    try {
      sample = str(f.sample_data).trim() ? JSON.parse(str(f.sample_data)) : {};
    } catch {
      throw new HttpError(400, 'Sample data must be valid JSON');
    }
    await upsertTemplate(c.env, p, t.key, {
      name: str(f.name) || undefined,
      topic: f.topic === undefined ? undefined : str(f.topic) || null,
      from_name: f.from_name === undefined ? undefined : str(f.from_name),
      from_local: f.from_local === undefined ? undefined : str(f.from_local),
      reply_to: f.reply_to === undefined ? undefined : str(f.reply_to),
      sample_data: sample,
      variants: [{ locale, variant, subject: str(f.subject), html: str(f.html), text: str(f.text) }],
      replace_variants: false,
    });
    // Renamed locale/variant: remove the old row so it doesn't linger as a duplicate.
    if (ol && renamed) await deleteVariant(c.env, t.id, ol, ov);
  });
});

dash.post('/p/:slug/templates/:key/delete-variant', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const t = await requireTemplate(c.env, p.id, c.req.param('key'));
  const f = await form(c);
  return act(c, `/p/${p.slug}/templates/${t.key}`, async () => {
    await deleteVariant(c.env, t.id, str(f.orig_locale), str(f.orig_variant) || 'default');
    return 'Variant deleted';
  });
});

dash.post('/p/:slug/templates/:key/delete', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  try {
    await deleteTemplate(c.env, p.id, c.req.param('key'));
    return go(c, `/p/${p.slug}/templates`, { ok: 'Template deleted' });
  } catch (e) {
    return go(c, `/p/${p.slug}/templates/${c.req.param('key')}`, { err: (e as Error).message });
  }
});

/** Live preview for the editor: renders unsaved content with the sample data. */
dash.post('/p/:slug/templates/:key/preview', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const b = await c.req.json<{ subject: string; html: string; text: string; sample_data: string }>();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(b.sample_data || '{}');
  } catch {
    return c.json({ error: 'Sample data is not valid JSON' }, 400);
  }
  try {
    const login = await loginRenderOptions(c.env, p, [b.subject, b.html, b.text], (data.user as { id?: string } | undefined)?.id, 'fake');
    const r = renderVariant(b, { product: { name: p.name, domain: p.domain }, email: 'preview@example.com', unsubscribe_url: '#unsubscribe', preferences_url: '#preferences', ...data }, login);
    return c.json(r);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});

dash.post('/p/:slug/templates/:key/test', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const t = await requireTemplate(c.env, p.id, c.req.param('key'));
  const f = await form(c);
  const back = `/p/${p.slug}/templates/${t.key}?locale=${encodeURIComponent(str(f.orig_locale))}&variant=${encodeURIComponent(str(f.orig_variant) || 'default')}`;
  return act(c, back, async () => {
    const to = str(f.test_to).trim();
    if (!to) throw new HttpError(400, 'Enter an email to send the test to');
    const data = parseJson<Record<string, unknown>>(str(f.sample_data), {});
    const res = await sendEmail(c.env, p, { template: t.key, to, locale: str(f.orig_locale), variant: str(f.orig_variant) || undefined, data, user: { email: to }, test: true });
    if (res.status !== 'sent') throw new HttpError(400, `Not sent (${res.status}): ${res.reason}`);
    return `Test sent to ${to} (saved version of ${res.locale}${res.variant !== 'default' ? ' · ' + res.variant : ''})`;
  });
});

// =====================================================================
// Sequences
// =====================================================================

import { stepTree, type StepInput } from '../lib/automation';
import { sequenceGoal } from '../services/sequences';
import { enrollManually } from '../services/flow-triggers';
import { listSegments } from '../services/segments';
import { triggerName, type FlowOptions } from '../lib/flow-trigger';
import { FlowStart, type FlowStartProps } from './flow-start';

async function flowOptions(c: C, id: string): Promise<FlowOptions> {
  const [events, templates, segments, topics] = await Promise.all([
    listEventTypes(c.env, id), listTemplates(c.env, id), listSegments(c.env, id), listTopics(c.env, id),
  ]);
  return {
    events: events.map(e => e.name),
    templates: templates.filter(t => t.stream === 'updates' && t.variant_list).map(({ key, name, variant_list }) => ({ key, name, variants: variant_list })),
    segments: segments.map(({ id, name }) => ({ id, name })),
    topics: topics.map(({ key, name }) => ({ key, name })),
  };
}

function TriggerPicker(props: FlowStartProps) {
  return <div data-flow-start={JSON.stringify(props)}><FlowStart {...props} /></div>;
}

async function submittedTrigger(c: C, productId: string, f: Awaited<ReturnType<typeof form>>) {
  const trigger = str(f.trigger_event).trim();
  if (f.declare_event !== undefined) {
    if (!trigger || trigger !== str(f.declare_event).trim()) throw new HttpError(400, 'Enter a matching event name.');
    await upsertEventType(c.env, productId, trigger, {});
  }
  return trigger;
}

dash.get('/p/:slug/sequences', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const [rows, options] = await Promise.all([listSequences(c.env, p.id), flowOptions(c, p.id)]);
  return DetailPage(c, productNav(p, 'sequences'), {
    title: 'Flows',
    metadata: <><Badge>{rows.length} {rows.length === 1 ? 'flow' : 'flows'}</Badge><span>Send emails, branch on customer data, and wait for events.</span></>,
    actions: <DetailJumpLink href="#new-sequence">New flow</DetailJumpLink>,
    sidebarLabel: 'New flow',
    sidebar: (
      <DetailBlock title="New flow" id="new-sequence" icon={Workflow}>
        <form method="post" action={`/p/${p.slug}/sequences`} className="space-y-4">
          <p className="text-sm text-muted-foreground">New flows start paused. Review the steps before activating.</p>
          <TriggerPicker options={options} project={`/p/${p.slug}`} />
        </form>
      </DetailBlock>
    ),
    children: (
      <Card className="table-panel">
        {rows.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">No flows yet.</div>
        ) : (
          <Table className="stacked-table">
            <TableHeader>
              <TableRow>
                <TableHead>Flow</TableHead>
                <TableHead>Starts on</TableHead>
                <TableHead>Emails <InfoTip label="Emails" text="Total email steps across all paths. A contact receives only the emails on their path." /></TableHead>
                <TableHead>In progress <InfoTip label="In progress" text="Runs that have not completed or exited. This includes runs on hold while the flow is paused." /></TableHead>
                <TableHead>Goal <InfoTip label="Goal" text="The event that counts as a conversion within 30 days of starting a run." /></TableHead>
                <TableHead>Status <InfoTip label="Status" text="Active flows can enroll contacts and send email. Paused flows keep existing progress." /></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow key={s.key}>
                  <TableCell>
                    <a className={inlineLink} href={`/p/${p.slug}/sequences/${s.key}`}>
                      <b>{s.name}</b>
                    </a>
                    <div className="font-mono text-xs leading-relaxed text-muted-foreground">{s.key}</div>
                  </TableCell>
                  <TableCell data-label="Starts on" className="font-mono text-xs leading-relaxed wrap-anywhere">
                    {triggerName(s.trigger_event, options)}
                    <div className="text-muted-foreground">{s.entry === 'every_time' ? 'every time' : s.allow_reenroll ? 'one run at a time' : 'once per contact'}</div>
                  </TableCell>
                  <TableCell data-label="Emails">{s.step_count}</TableCell>
                  <TableCell data-label="In progress">{s.active_count}</TableCell>
                  <TableCell data-label="Goal" className="font-mono text-xs wrap-anywhere">{s.goal_event || '—'}</TableCell>
                  <TableCell data-label="Status">
                    <StatusPill status={s.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    ),
  });
});

dash.post('/p/:slug/sequences', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  const key = str(f.key).trim();
  try {
    if (await getSequence(c.env, p.id, key)) throw new HttpError(409, `Flow "${key}" already exists`);
    const preset = str(f.preset) || 'blank';
    const first = { template: str(f.mail) };
    const steps: StepInput[] = preset === 'welcome' ? [first]
      : preset === 'followup' ? [first, { template: str(f.second), delay: '2d' }]
      : preset === 'reminder' ? [{ wait_for: { event: str(f.watch), timeout: '1d' }, then: [], else: [first] }]
      : [];
    await upsertSequence(c.env, p, key, { name: str(f.name) || key, trigger_event: await submittedTrigger(c, p.id, f), status: 'paused', steps });
    return go(c, `/p/${p.slug}/sequences/${key}`, { ok: 'Flow created and paused. Review the steps before activating.' });
  } catch (e) {
    return go(c, `/p/${p.slug}/sequences`, { err: (e as Error).message });
  }
});

dash.get('/p/:slug/sequences/:key', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const s = await requireSequence(c.env, p.id, c.req.param('key'));
  const [steps, options, stats, goal, decisions] = await Promise.all([
    listSteps(c.env, s.id), flowOptions(c, p.id), sequenceStats(c.env, s.id), sequenceGoal(c.env, s),
    c.env.DB.prepare(`SELECT j.key id, j.value path, count(*) n, count(CASE WHEN e.goal_event=? THEN e.converted_at END) conversions FROM enrollments e, json_each(e.progress) j
      WHERE e.sequence_id=? GROUP BY j.key, j.value`)
      .bind(s.goal_event ?? null, s.id).all<{ id: string; path: string; n: number; conversions: number }>(),
  ]);
  const perStep = new Map(
    (
      await c.env.DB.prepare(
        `SELECT step_id, count(*) n FROM messages WHERE product_id = ? AND step_id IS NOT NULL AND enrollment_id IN (SELECT id FROM enrollments WHERE sequence_id = ?) AND status IN ('sent','delivered') GROUP BY step_id`,
      )
        .bind(p.id, s.id)
        .all<{ step_id: string; n: number }>()
    ).results.map((r) => [r.step_id, r.n]),
  );
  const recent = (
    await c.env.DB.prepare(
      `SELECT e.id, e.status, e.exit_reason, e.enrolled_at, e.next_run_at, e.waiting_event, ct.email,
        (SELECT count(*) FROM messages m WHERE m.product_id = ct.product_id AND m.contact_id = ct.id
          AND m.enrollment_id = e.id AND m.status IN ('sent','delivered')) AS sent_count
       FROM enrollments e JOIN contacts ct ON ct.id = e.contact_id AND ct.product_id = ?
       WHERE e.sequence_id = ? ORDER BY e.updated_at DESC LIMIT 25`,
    )
      .bind(p.id, s.id)
      .all<EnrollmentRow>()
  ).results;
  const base = `/p/${p.slug}/sequences/${s.key}`;
  const flow: SequenceFlowProps = {
    action: base,
    revision: s.updated_at,
    options,
    events: options.events,
    enrolled: stats.active + stats.completed + stats.exited,
    converted: goal?.converted,
    active: s.status === 'active',
    stepsReached: Object.fromEntries([...new Set(decisions.results.map(d => d.id))].map(id => {
      const row = decisions.results.filter(d => d.id === id);
      return [id, { reached: row.reduce((sum, d) => sum + d.n, 0), converted: row.reduce((sum, d) => sum + d.conversions, 0) }];
    })),
    templatesUrl: projectPath(p.slug, 'templates'),
    trigger: s.trigger_event,
    exitEvents: parseJson<string[]>(s.exit_events, []),
    templates: options.templates,
    steps: stepTree(steps),
    sent: Object.fromEntries(perStep),
    outcomes: Object.fromEntries(decisions.results.map(({ id, path, n }) => [id + '/' + path, n])),
  };
  return DetailPage(c, productNav(p, 'sequences'), {
    title: s.name,
    back: { href: projectPath(p.slug, 'sequences'), label: 'Back to flows' },
    metadata: (
      <>
        <code>{s.key}</code>
        <StatusPill status={s.status} />
        <span>{s.entry === 'every_time' ? 'Runs every time' : s.allow_reenroll ? 'One run at a time' : 'Runs once per contact'}</span>
      </>
    ),
    updated: <time dateTime={new Date(s.updated_at).toISOString()}>Updated {ago(s.updated_at)}</time>,
    jump: <DetailJumpLink href="#sequence-settings">Settings</DetailJumpLink>,
    actions: (
      <>
        <form method="post" data-flow-status="" action={`${base}/status`}>
          <input type="hidden" name="status" defaultValue={s.status === 'active' ? 'paused' : 'active'} />
          <Button type="submit" variant="outline" size="sm" disabled={s.status === 'paused' && !steps.some((step) => step.template_key)}>{s.status === 'active' ? 'Pause' : 'Activate'}</Button>
        </form>
        <Button type="submit" size="sm" form="seq-form">Save flow</Button>
        <InfoTip label="Saving and activation" text="Save before activating. Pausing stops new runs and sends. Wait deadlines keep running and stop events still apply." />
      </>
    ),
    sidebarLabel: 'Flow settings and enrollment',
    sidebar: (
      <>
        <DetailBlock title="Flow settings" id="sequence-settings" icon={SlidersHorizontal}>
          <div className="grid gap-3">
            <Field>
              <FieldLabel htmlFor="sequence-name" help="Rename the flow in the dashboard. Its identifier and existing runs stay the same.">Name</FieldLabel>
              <Input id="sequence-name" form="seq-form" name="name" defaultValue={s.name} />
            </Field>
            <TriggerPicker options={options} project={`/p/${p.slug}`} current={s.trigger_event} />
            <Field>
              <FieldLabel htmlFor="sequence-exits" help="Any listed event ends this contact’s current runs, even while paused. A stop event cannot also be a wait step.">Stops on events</FieldLabel>
              <Input id="sequence-exits" form="seq-form" name="exit_events" defaultValue={flow.exitEvents.join(', ')}
                placeholder="user.upgraded" list="sequence-events" aria-describedby="sequence-exits-hint" />
              <span id="sequence-exits-hint" className="text-xs text-muted-foreground">Separate declared events with commas.</span>
              <datalist id="sequence-events">{options.events.map(event => <option key={event} value={event} />)}</datalist>
            </Field>
            <Field>
              <FieldLabel htmlFor="sequence-goal" help="Each run keeps the goal it started with. The same event can count for several qualifying runs, even after the last email.">Conversion goal</FieldLabel>
              <FormSelect id="sequence-goal" form="seq-form" name="goal_event" defaultValue={s.goal_event ?? ''}>
                <option value="">No goal</option>
                {options.events.map(event => <option key={event} value={event}>{event}</option>)}
              </FormSelect>
              <span className="text-xs text-muted-foreground">Track one conversion per new enrollment within 30 days. Add the event to stop events to end the flow too.</span>
            </Field>
            <Field>
              <FieldLabel htmlFor="sequence-entry" help="Once keeps one run per contact unless you allow a restart. Every time starts a separate run for each event, so emails can overlap.">Runs</FieldLabel>
              <FormSelect id="sequence-entry" form="seq-form" name="entry" defaultValue={s.entry}>
                <option value="once">Once per contact</option>
                <option value="every_time">Every time the trigger fires</option>
              </FormSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="sequence-after" help="Continuing can send newly added emails to contacts who already finished. Restart applies only to Once per contact.">After finishing</FieldLabel>
              <FormSelect id="sequence-after" form="seq-form" name="after" defaultValue={s.resume_completed ? 'resume' : s.allow_reenroll ? 'reenroll' : 'none'}>
                <option value="none">Keep completed runs closed</option>
                <option value="resume">Continue with steps added later</option>
                <option value="reenroll">Restart on the next trigger</option>
              </FormSelect>
            </Field>
          </div>
        </DetailBlock>
        {s.trigger_event === '@manual' && <DetailBlock title="Enroll a contact" icon={Users} help="Only an existing contact can enter. The saved flow and subscription rules apply.">
          {s.status === 'active' ? (
            <form method="post" action={base + '/enroll'} className="grid gap-3" data-confirm="Enroll this contact in the live flow? This can send real emails.">
              <Input type="email" name="email" aria-label="Contact email" placeholder="Contact email" required />
              <Button type="submit" variant="outline">Enroll contact</Button>
            </form>
          ) : <p className="text-xs text-muted-foreground">Activate this flow to enroll contacts manually.</p>}
        </DetailBlock>}
        <DetailBlock title="Enrollment" icon={Users}>
          <dl className="divide-y text-sm">
            <div className="flex flex-wrap items-center gap-2 justify-between py-1.5"><dt>In progress <InfoTip label="In progress" text="Runs still waiting for a step, including those on hold during a pause." /></dt><dd className="font-semibold tabular-nums">{stats.active}</dd></div>
            <div className="flex flex-wrap items-center gap-2 justify-between py-1.5"><dt>Completed <InfoTip label="Completed" text="Runs that reached the end of their path. A completed run can still reach its conversion goal." /></dt><dd className="font-semibold tabular-nums">{stats.completed}</dd></div>
            <div className="flex flex-wrap items-center gap-2 justify-between pt-1.5"><dt>Exited <InfoTip label="Exited" text="Runs that ended early. Check recent enrollments for reasons such as a stop event or failed delivery." /></dt><dd className="font-semibold tabular-nums">{stats.exited}</dd></div>
          </dl>
        </DetailBlock>
        {goal && <DetailBlock title="Goal conversions" icon={Workflow}>
          <p className="font-mono text-xs wrap-anywhere">{goal.event}</p>
          <p className="text-2xl font-semibold tabular-nums">{goal.rate === null ? '—' : `${Number((goal.rate * 100).toFixed(1))}%`}</p>
          <p className="text-sm">{goal.converted} of {goal.enrolled} enrollments reached this goal within {goal.window_days} days of entry.</p>
          <p className="text-xs text-muted-foreground">Includes ongoing runs and conversions after the last email. Only runs that started with this goal count.</p>
        </DetailBlock>}
      </>
    ),
    children: (
      <>
        <section className="detail-section" aria-labelledby="sequence-flow-title" data-sequence-flow={JSON.stringify(flow)}>
          <SequenceFlow {...flow} />
        </section>
        <section className="detail-section bg-muted/55" aria-labelledby="recent-enrollments-title">
          <CardTitle id="recent-enrollments-title" icon={History}>Recent enrollments
            <InfoTip label="Recent enrollments" text="The 25 most recently updated runs. Email totals include messages currently marked sent or delivered. The next step may be an email, a decision or a wait deadline." />
          </CardTitle>
          <EnrollmentsTable rows={recent} trigger={s.trigger_event} paused={s.status === 'paused'} />
        </section>
      </>
    ),
  });
});

dash.post('/p/:slug/sequences/:key', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const s = await requireSequence(c.env, p.id, c.req.param('key'));
  const f = await form(c);
  const arr = (v: unknown) => ([] as unknown[]).concat(v ?? []).map(String);
  const ids = arr(f.step_id), delays = arr(f.step_delay), tpls = arr(f.step_template), vfs = arr(f.step_variant_from);
  const after = str(f.after);
  return act(c, `/p/${p.slug}/sequences/${s.key}`, async () => {
    if (f.revision && Number(str(f.revision)) !== s.updated_at) {
      throw new HttpError(409, 'This flow changed in another tab. Reload and review the current steps before saving.');
    }
    const steps = f.flow_steps === undefined
      ? tpls.map((t, i) => ({ id: ids[i] || undefined, delay: delays[i] || '0', template: t, variant_from: vfs[i] || null }))
      : parseJson<StepInput[] | null>(str(f.flow_steps), null);
    if (!Array.isArray(steps)) throw new HttpError(400, 'Could not read the flow steps. Reload and try again.');
    await upsertSequence(c.env, p, s.key, {
      name: str(f.name),
      trigger_event: await submittedTrigger(c, p.id, f),
      exit_events: str(f.exit_events).split(',').map((x) => x.trim()).filter(Boolean),
      entry: str(f.entry) === 'every_time' ? 'every_time' : 'once',
      allow_reenroll: after === 'reenroll',
      resume_completed: after === 'resume',
      goal_event: f.goal_event === undefined ? undefined : str(f.goal_event) || null,
      steps,
    });
  });
});

dash.post('/p/:slug/sequences/:key/enroll', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const s = await requireSequence(c.env, p.id, c.req.param('key'));
  const f = await form(c);
  return act(c, `/p/${p.slug}/sequences/${s.key}`, async () => {
    await enrollManually(c.env, p.id, s.id, str(f.email));
    return 'Contact enrolled.';
  });
});

dash.post('/p/:slug/sequences/:key/status', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const s = await requireSequence(c.env, p.id, c.req.param('key'));
  const f = await form(c);
  const status = str(f.status) === 'active' ? 'active' : 'paused';
  return act(c, `/p/${p.slug}/sequences/${s.key}`, async () => {
    await upsertSequence(c.env, p, s.key, { status });
    return status === 'active' ? 'Flow is live.' : 'Paused. Nobody gets emails until you activate it again.';
  });
});

// =====================================================================
// Events
// =====================================================================

dash.get('/p/:slug/events', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const events = await listEventTypes(c.env, p.id);
  const rows = await Promise.all(events.map(async (event) => ({ ...event, ...await sequencesUsing(c.env, p.id, event.name) })));
  return DetailPage(c, productNav(p, 'events'), {
    title: 'Events',
    metadata: <><Badge>{events.length} declared</Badge><span>Declare the events {p.name} reports and the events that start or stop flows.</span></>,
    actions: <DetailJumpLink href="#declare-event">Declare event</DetailJumpLink>,
    sidebarLabel: 'Declare an event',
    sidebar: (
      <DetailBlock title="Declare event" id="declare-event" icon={Zap}>
        <form method="post" action={projectPath(p.slug, 'events')} className="space-y-3">
          <Field>
            <FieldLabel htmlFor="field-name" help="Use the exact event name your app sends. Declaring it here makes it available for segments, sequences and campaign goals. It won’t trigger anything by itself.">Name</FieldLabel>
            <Input id="field-name" name="name" placeholder="user.signed_up" required pattern={'[a-zA-Z0-9][a-zA-Z0-9._\\-]*'} />
          </Field>
          <Field>
            <FieldLabel htmlFor="field-description" help="Describe the moment your app reports the event so teammates know when to use it.">When the app sends it</FieldLabel>
            <Input id="field-description" name="description" placeholder="After the user confirms their email" />
          </Field>
          <Button type="submit">Declare</Button>
          <p className="text-xs leading-relaxed text-muted-foreground mt-2">Name events as thing.past_tense. Saving an existing name updates its description.</p>
        </form>
      </DetailBlock>
    ),
    children: <EventsTable rows={rows} slug={p.slug} />,
  });
});

dash.post('/p/:slug/events', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  return act(c, `/p/${p.slug}/events`, async () => {
    await upsertEventType(c.env, p.id, str(f.name).trim(), { description: str(f.description) || null });
  });
});

dash.post('/p/:slug/events/:name/delete', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  return act(c, `/p/${p.slug}/events`, async () => {
    await deleteEventType(c.env, p.id, c.req.param('name'));
    return 'Event removed';
  });
});

// =====================================================================
// Topics, contacts, logs
// =====================================================================

dash.get('/p/:slug/topics', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const topics = await listTopics(c.env, p.id);
  const action = projectPath(p.slug, 'topics');
  const topic = topics.find((item) => item.key === c.req.query('edit'));
  const formTitle = topic ? 'Edit topic' : 'New topic';
  return DetailPage(c, productNav(p, 'topics'), {
    title: 'Topics',
    metadata: <><Badge>{topics.length} {topics.length === 1 ? 'topic' : 'topics'}</Badge><span>People can mute updates by topic on their email preferences page.</span></>,
    actions: <DetailJumpLink href="#topic-form">{formTitle}</DetailJumpLink>,
    sidebarLabel: 'Topic settings',
    sidebar: (
      <DetailBlock title={formTitle} id="topic-form" icon={Tag}>
        <form method="post" action={action} className="space-y-3">
          {topic ? (
            <><input type="hidden" name="key" value={topic.key} /><code>{topic.key}</code></>
          ) : (
            <Field>
              <FieldLabel htmlFor="field-key" help="Use this stable identifier on templates and in your app to group subscriptions, for example product-news.">Key</FieldLabel>
              <Input id="field-key" name="key" placeholder="product-news" required />
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="field-name" help="Use a name people will recognize on their email preferences page.">Name</FieldLabel>
            <Input id="field-name" name="name" defaultValue={topic?.name} placeholder="Product news" />
          </Field>
          <Field>
            <FieldLabel htmlFor="field-description" help="Tell people what to expect, such as a monthly roundup of new features.">Description</FieldLabel>
            <Input id="field-description" name="description" defaultValue={topic?.description ?? ''} />
          </Field>
          <Field>
            <FieldLabel htmlFor="field-default" help="Applies when a contact has no saved choice. Off requires an opt-in. Changing the default keeps individual preferences and global opt-outs intact.">Default subscription</FieldLabel>
            <FormSelect id="field-default" name="default_subscribed" defaultValue={topic?.default_subscribed === 0 ? '0' : '1'}>
              <option value="1">On by default</option>
              <option value="0">Off by default</option>
            </FormSelect>
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit">{topic ? 'Save topic' : 'Add topic'}</Button>
            {topic && <a className={buttonVariants({ variant: 'outline' })} href={action}>Cancel</a>}
          </div>
        </form>
      </DetailBlock>
    ),
    children: <TopicsTable topics={topics} action={action} />,
  });
});

dash.post('/p/:slug/topics', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  return act(c, `/p/${p.slug}/topics`, async () => {
    await upsertTopic(c.env, p.id, str(f.key).trim(), {
      name: str(f.name) || undefined,
      description: str(f.description) || null,
      default_subscribed: str(f.default_subscribed) !== '0',
    });
  });
});

dash.get('/p/:slug/contacts', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const q = (c.req.query('q') || '').trim();
  const rows = (
    await (q
      ? c.env.DB.prepare('SELECT * FROM contacts WHERE product_id = ? AND (email LIKE ? OR external_id = ?) ORDER BY updated_at DESC LIMIT 100').bind(p.id, `%${q}%`, q)
      : c.env.DB.prepare('SELECT * FROM contacts WHERE product_id = ? ORDER BY updated_at DESC LIMIT 100').bind(p.id)
    ).all<ContactRow>()
  ).results;
  const total = await c.env.DB.prepare('SELECT count(*) n FROM contacts WHERE product_id = ?').bind(p.id).first<number>('n') ?? 0;
  return DetailPage(c, productNav(p, 'contacts'), {
    title: 'Contacts',
    metadata: <><Badge>{total} {total === 1 ? 'contact' : 'contacts'}</Badge><span>Mailroom adds contacts from events and email sends.</span></>,
    actions: <><a href={projectPath(p.slug, 'segments') + '#csv'} className={buttonVariants({ variant: 'outline', size: 'sm' })}>Import / export</a><DetailJumpLink href="#search-contacts">Search contacts</DetailJumpLink></>,
    sidebarLabel: 'Filter contacts',
    sidebar: (
      <DetailBlock title="Search contacts" id="search-contacts" icon={Search}>
        <form method="get" action={projectPath(p.slug, 'contacts')} className="space-y-3">
          <Field>
            <FieldLabel htmlFor="contact-query" help="Find a contact by email or the identifier your app supplies to see their activity and subscription preferences.">Email or user ID</FieldLabel>
            <Input id="contact-query" name="q" type="search" defaultValue={q} />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit">Search</Button>
            {q && <a className={buttonVariants({ variant: 'outline' })} href={projectPath(p.slug, 'contacts')}>Clear</a>}
          </div>
        </form>
      </DetailBlock>
    ),
    children: (
      <>
        {(q || total > rows.length) && <p className="text-xs leading-relaxed text-muted-foreground" role="status">Showing {rows.length} {rows.length === 1 ? 'contact' : 'contacts'}.</p>}
        <ContactsTable rows={rows} slug={p.slug} filtered={!!q} />
      </>
    ),
  });
});

dash.get('/p/:slug/contacts/:id', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const role = c.get('role');
  const timeline = await getContactTimeline(c.env, p.id, c.req.param('id'), role ? 'member' : 'dashboard');
  const { contact } = timeline;
  return DetailPage(c, productNav(p, 'contacts'), {
    title: contact.email,
    back: { href: projectPath(p.slug, 'contacts'), label: 'Back to contacts' },
    jump: <DetailJumpLink href="#preferences">Preferences</DetailJumpLink>,
    actions: <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={recipientLogs(p.slug, contact.email)}>Email logs</a>,
    sidebarLabel: 'Contact details and preferences',
    sidebar: <ContactSidebar slug={p.slug} timeline={timeline} role={role} />,
    children: <ContactActivity slug={p.slug} timeline={timeline} role={role} kind={c.req.query('kind')} />,
  });
});

dash.post('/p/:slug/contacts/:id/preferences', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const id = c.req.param('id');
  const { topic_id, version, subscribed } = await form(c);
  if (typeof topic_id !== 'string' || !topic_id || typeof version !== 'string' || !/^(default|\d+)$/.test(version)
    || (subscribed !== '1' && subscribed !== '0')) throw new HttpError(400, 'Invalid topic preference.');
  return act(c, contactPath(p.slug, id), async () => {
    await updateContactTopic(c.env, p.id, id, topic_id, version, subscribed === '1');
    return 'Topic preference saved.';
  });
});

dash.get('/p/:slug/messages', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const to = (c.req.query('to') || '').trim().toLowerCase();
  const status = c.req.query('status') || '';
  const visibility = messageVisibility(c.get('role') ? 'member' : 'dashboard');
  let sql = `SELECT m.id, m.created_at, m.to_email, m.stream, m.template_key, m.locale, m.variant, m.status,
    c.id AS recipient_id, ${visibility.fields} FROM messages m
    LEFT JOIN contacts c ON c.product_id = m.product_id AND c.id = COALESCE(m.contact_id,
      (SELECT id FROM contacts WHERE product_id = m.product_id AND email = m.to_email))
    ${visibility.joins}
    WHERE m.product_id = ? ${visibility.filter}`;
  const args: unknown[] = [p.id];
  if (to) (sql += ' AND m.to_email = ?'), args.push(to);
  if (status) (sql += ' AND m.status = ?'), args.push(status);
  sql += ' ORDER BY m.created_at DESC LIMIT 200';
  const rows = (await c.env.DB.prepare(sql).bind(...args).all<any>()).results;
  return Page(
    c,
    `Delivery logs · ${p.name}`,
    productNav(p, 'messages'),
    <>
      <PageHeading title="Delivery logs" actions={(
        <form className="grid min-w-0 max-w-full grid-cols-[minmax(0,1fr)_auto] gap-2 @min-[40rem]/detail:flex" method="get">
          <Input aria-label="Recipient email" name="to" defaultValue={to} placeholder="Recipient email" className="col-span-full @min-[40rem]/detail:w-56" />
          <FormSelect aria-label="Delivery status" name="status" defaultValue={status} className="@min-[40rem]/detail:w-36">
            <option value="">Any status</option>
            {['queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'suppressed', 'delayed'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </FormSelect>
          <Button type="submit" variant="outline">Filter</Button>
        </form>
      )}>
        Last 200 emails{to && ` to ${to}`}. <InfoTip label="Delivery status" text="Sent means the provider accepted the message. Delivered means the recipient’s mail server accepted it. Suppressed messages were blocked before delivery." />
      </PageHeading>
      <Card className="table-panel">
        <Table className="delivery-table">
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>To</TableHead>
              <TableHead>Template</TableHead>
              <TableHead>Subject</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((m) => (
              <TableRow key={m.id}>
                <TableCell className="log-time text-xs leading-relaxed text-muted-foreground" title={new Date(m.created_at).toISOString()}>
                  {ago(m.created_at)}
                </TableCell>
                <TableCell className="log-recipient">{m.recipient_id
                  ? <a className={inlineLink} href={contactPath(p.slug, m.recipient_id)}>{m.to_email}</a>
                  : m.to_email}</TableCell>
                <TableCell className="log-template text-xs leading-relaxed">
                  <Badge>{m.stream}</Badge>{' '}
                  {m.inbound_id ? <a className={inlineLink} href={messagePath(p.slug, m.inbound_id)}>Open conversation</a>
                    : <span className="font-mono text-xs">{m.template_key}</span>}
                  <div className="inline text-muted-foreground">
                    {m.locale}
                    {m.variant && m.variant !== 'default' ? ` · ${m.variant}` : ''}
                  </div>
                </TableCell>
                <TableCell className="log-subject min-w-40 whitespace-normal text-sm">{m.subject}</TableCell>
                <TableCell className="log-status">
                  <StatusPill status={m.status} />
                  {m.error && <div className="mt-1 max-w-64 text-xs whitespace-normal text-muted-foreground wrap-anywhere">{m.error}</div>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length === 0 && <div className="py-9 text-center text-sm text-muted-foreground">No emails yet.</div>}
      </Card>
    </>,
  );
});

// =====================================================================
// Inbox: mail received at the project's own domain
// =====================================================================

import { canManageProject, projectMembers } from '../services/access';
import { messageFolder, PAGE_SIZE, type InboxMessage, type Folder } from '../services/inbox';
import { composeToken, discardDraft, getDraft, sentMessage, submitCompose, UPLOAD_LIMIT, type Draft } from '../services/inboxCompose';
import { inboxTeam, indexOlder, snippets, suggestReply, triage, updateSnippet } from '../services/inboxTools';
import { folders } from './inbox-views';
import { Compose, SavedText, SentReader } from './inbox-editor';
import { TeamTools } from './inbox-team';

const INBOX_STATUSES: InboxStatus[] = ['inbox', 'archived', 'spam'];
const inboxStatus = (v: string | undefined): Folder => (v && Object.hasOwn(folders, v) ? (v as Folder) : 'inbox');
// Setup links have no named user. Scope their drafts and snippets to the individual session.
const inboxActor = (c: C) => c.get('email') === 'signed in by link'
  ? 'guest-' + c.get('sessionHash').slice(0, 20) : c.get('email').trim().toLowerCase();
const mailPostLimit = bodyLimit({ maxSize: UPLOAD_LIMIT + 256 * 1024 });

function editorResult(c: C, back: string, notice: { ok?: string; err?: string }) {
  if (c.req.header('Accept') === 'application/json') {
    return notice.err ? c.json({ error: notice.err }, 400) : c.json({ href: withNotice(back, notice) });
  }
  return go(c, back, notice);
}

function InboxSetup({ p, domain, connected, review, local }: {
  p: Product;
  domain: Awaited<ReturnType<typeof getInboxDomain>>;
  connected: boolean;
  review: Awaited<ReturnType<typeof reviewInboxActivation>>;
  local: string;
}) {
  const action = `${projectPath(p.slug, 'inbox')}/${domain ? 'refresh' : 'enable'}`;
  return (
    <DetailBlock title={domain ? 'Receiving' : 'Receive email'} id="inbox-setup" icon={InboxIcon}
      help="Cloudflare Email Routing directs incoming mail for this domain to Mailroom. Review existing mail routes before switching providers. Outgoing mail uses separate settings.">
      {!domain ? (
        <>
          <p className="text-xs leading-relaxed">
            Receive mail at addresses you create on <strong>@{p.domain}</strong>. Mailroom turns on Cloudflare Email Routing for the
            domain; mail to an address you haven't created bounces.
          </p>
        </>
      ) : (
        <div className="space-y-2 text-xs leading-relaxed">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={inboxReady(domain) ? 'active' : domain.last_error ? 'error' : 'pending'} />
            <span>Email Routing: {domain.routing_status ?? 'unknown'}</span>
          </div>
          <div>Catch-all to Mailroom: {domain.catch_all_ok ? 'yes' : 'no'}</div>
          {domain.last_error && <Alert className="border-destructive/20 bg-destructive/6 text-destructive">{domain.last_error}</Alert>}
          <div className="text-muted-foreground">Checked {ago(domain.last_checked_at)}</div>
        </div>
      )}
      {!connected ? (
        <a className={buttonVariants({ variant: 'outline' })} href={`${cloudflareSettingsPath(p)}#cloudflare`}>Set up Cloudflare</a>
      ) : review ? (
        <form method="post" action={action} className="space-y-3">
          {review.records.length > 0 && <>
            <Alert>Replacing these MX records moves incoming mail for the whole domain to Cloudflare.</Alert>
            <ul className="text-xs leading-relaxed">
              {review.records.map((record) => <li key={record.id}>{record.priority} {record.content}</li>)}
            </ul>
          </>}
          {review.replacesAddressRule && <Alert>The existing Cloudflare rule for {local}@{p.domain} will deliver to Mailroom instead of its current destination.</Alert>}
          <input type="hidden" name="local_part" value={local} />
          <input type="hidden" name="mx_confirmation" value={review.confirmation} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" className="h-auto min-h-7 whitespace-normal">{review.records.length ? 'Replace MX records and turn on Inbox' : 'Switch this address to Mailroom'}</Button>
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={projectPath(p.slug, 'inbox')}>Cancel</a>
          </div>
        </form>
      ) : <form method="post" action={action} className="space-y-3">
        {!domain && (
          <>
            <Field>
              <FieldLabel htmlFor="first-mailbox" help="Choose the part before @ for your first inbox, such as support.">First address</FieldLabel>
              <div className="flex items-center gap-2">
                <Input id="first-mailbox" name="local_part" defaultValue="hello" required />
                <span className="text-xs leading-relaxed text-muted-foreground whitespace-nowrap">@{p.domain}</span>
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="first-mailbox-name" help="Give this address a recognizable name, such as Customer support.">Name (optional)</FieldLabel>
              <Input id="first-mailbox-name" name="display_name" placeholder={`${p.name} team`} />
            </Field>
          </>
        )}
        <Button type="submit" variant={domain ? 'outline' : 'default'} size="sm" className="h-auto min-h-7 max-w-full whitespace-normal">{domain ? (inboxReady(domain) ? 'Check again' : 'Retry setup') : `Turn on inbox for ${p.domain}`}</Button>
      </form>}
    </DetailBlock>
  );
}

function MailboxesBlock({ p, mailboxes, counts }: {
  p: Product;
  mailboxes: Awaited<ReturnType<typeof listMailboxes>>;
  counts: Awaited<ReturnType<typeof inboxCounts>>['mailboxes'];
}) {
  const base = `${projectPath(p.slug, 'inbox')}/mailboxes`;
  return (
    <DetailBlock title="Addresses" id="mailboxes" icon={AtSign} help="Add an address for each mailbox you want to receive mail at. Use the address filter in the inbox to see one mailbox at a time.">
      {mailboxes.length ? (
        <ul className="divide-y rounded-md border">
          {mailboxes.map((m) => {
            const total = counts.find((x) => x.mailbox === m.local_part)?.total ?? 0;
            return (
              <li key={m.local_part} className="flex items-center gap-2 px-3 py-2">
                <a href={inboxPath(p.slug, { mailbox: m.local_part })} className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{m.local_part}@{p.domain}</span>
                  <span className="block truncate text-xs text-muted-foreground">{m.display_name ? `${m.display_name} · ` : ''}{total} {total === 1 ? 'message' : 'messages'}</span>
                </a>
                <form method="post" action={`${base}/${encodeURIComponent(m.local_part)}/delete`} data-confirm={`Stop receiving mail at ${m.local_part}@${p.domain}? Mail it already got stays here.`}>
                  <Button type="submit" variant="outline" size="sm">Remove</Button>
                </form>
              </li>
            );
          })}
        </ul>
      ) : <p className="text-xs leading-relaxed text-muted-foreground">No addresses yet, so all mail to @{p.domain} bounces.</p>}
      <form method="post" action={base} className="space-y-3">
        <Field>
          <FieldLabel htmlFor="new-mailbox" help="Choose the part before @ for the new inbox, such as billing.">New address</FieldLabel>
          <div className="flex items-center gap-2">
            <Input id="new-mailbox" name="local_part" placeholder="support" required />
            <span className="text-xs leading-relaxed text-muted-foreground whitespace-nowrap">@{p.domain}</span>
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="new-mailbox-name" help="Give this address a recognizable name, such as Accounts.">Name (optional)</FieldLabel>
          <Input id="new-mailbox-name" name="display_name" placeholder="Support" />
        </Field>
        <Button type="submit" size="sm">Add address</Button>
      </form>
    </DetailBlock>
  );
}

function mailFilters(c: C) {
  const page = Number(c.req.query('page'));
  return {
    mailbox: c.req.query('mailbox')?.trim().toLowerCase().slice(0, 64) || undefined,
    q: c.req.query('q')?.trim().slice(0, 200) || undefined,
    unread: c.req.query('unread') === '1' ? '1' : undefined,
    page: Number.isInteger(page) && page > 1 && page <= 1_000_000 ? String(page) : undefined,
    label: c.req.query('label')?.trim().slice(0, 40) || undefined,
  };
}

function readerFolder(c: C, m: InboxMessage): Folder {
  const wanted = inboxStatus(c.req.query('status'));
  if (!m.trashed_at && (wanted === 'starred' && m.starred_at || wanted === 'assigned' && m.assignee === inboxActor(c))) return wanted;
  return messageFolder(m);
}

async function mailboxView(c: C, p: Product, selected?: InboxMessage, outgoing?: { status: 'drafts' | 'sent'; id: string }): Promise<MailData> {
  const status = outgoing?.status ?? (selected ? readerFolder(c, selected) : inboxStatus(c.req.query('status')));
  const filters = mailFilters(c);
  const { mailbox, q, page } = filters;
  const incoming = status !== 'sent' && status !== 'drafts';
  const unread = incoming ? filters.unread : undefined;
  const label = incoming ? filters.label : undefined;
  const actor = inboxActor(c);
  const [domain, mailboxes, counts, rows] = await Promise.all([
    getInboxDomain(c.env, p.id),
    listMailboxes(c.env, p.id),
    inboxCounts(c.env, p.id, actor),
    listInbox(c.env, p.id, { status, mailbox, q, label, page, actor, unread: !!unread, selected: selected?.id }),
  ]);
  const addresses = [...new Set([...mailboxes.map(m => m.local_part), ...counts.mailboxes.map(m => m.mailbox)])];
  const empty = q || mailbox || label ? 'No messages match these filters.' : unread ? 'You’re all caught up.'
    : status !== 'inbox' ? 'This folder is empty.' : !domain ? 'Ask an administrator to enable receiving.'
    : mailboxes.length ? `Send a test email to ${mailboxes[0].local_part}@${p.domain}.` : 'Add an address in Inbox settings to receive mail.';
  const view: MailView = {
    slug: p.slug, domain: p.domain, status, mailbox, q, unread, page, label, labels: counts.labels, addresses,
    selected: selected?.id ?? outgoing?.id, empty, now: Date.now(), counts: counts.counts, hasMore: rows.length > PAGE_SIZE,
    rows: rows.slice(0, PAGE_SIZE).map(m => ({
      id: m.id, from_email: m.from_email, from_name: m.from_name, subject: m.subject, snippet: m.snippet,
      read_at: m.read_at, received_at: m.received_at, attachmentCount: attachmentsOf(m).length,
      ...(m.starred_at && { starred: true }), ...(m.assignee && { assignee: m.assignee }), ...(m.labels && { labels: m.labels }),
    })),
  };
  return { view, enabled: !!domain, support: c.get('role') === 'support', restricted: !!c.get('productId'), stamp: counts.stamp, notice: flash(c) };
}

async function inboxSettings(c: C, p: Product) {
  const [domain, mailboxes, counts, connection] = await Promise.all([
    getInboxDomain(c.env, p.id), listMailboxes(c.env, p.id), inboxCounts(c.env, p.id), cloudflareStatus(c.env, p),
  ]);
  const local = c.req.query('setup_address') || mailboxes[0]?.local_part || '';
  let review = null;
  if (c.req.query('review_mx') === '1') {
    try {
      review = await reviewInboxActivation(c.env, p, local);
    } catch (error) {
      return go(c, inboxPath(p.slug, { view: 'setup' }), { err: cloudflareError(error) });
    }
  }
  return DetailPage(c, productNav(p, 'inbox'), {
    title: 'Inbox settings',
    back: { href: inboxPath(p.slug), label: 'Inbox' },
    metadata: <span>{p.domain}</span>,
    actions: domain && (
      <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={inboxPath(p.slug) + '/delivery'}>
        <SlidersHorizontal /> {c.get('productId') ? 'Notifications' : 'Notifications & forwarding'}
      </a>
    ),
    children: <>
      <InboxSetup p={p} domain={domain} connected={connection?.status === 'connected'} review={review} local={local} />
      {domain && canManageProject(c) && <DetailBlock title="Search older messages">
        <form action={inboxPath(p.slug) + '/reindex'} method="post" className="space-y-3">
          <p className="text-sm text-muted-foreground">New mail is searchable by body. Add older messages from private storage in batches of ten. Search covers the first 64,000 characters of text.</p>
          <Button type="submit" variant="outline" size="sm">Index next batch</Button>
        </form>
      </DetailBlock>}
    </>,
    sidebar: domain && <MailboxesBlock p={p} mailboxes={mailboxes} counts={counts.mailboxes} />,
    sidebarLabel: 'Receiving addresses',
  });
}

dash.get('/p/:slug/inbox', async (c) => {
  if (c.req.query('stamp') === '1') {
    const product = await requireProduct(c.env, c.req.param('slug'));
    return c.json({ stamp: (await inboxSummary(c.env, product.id, undefined, inboxActor(c))).stamp });
  }
  const p = await requirePageProject(c, c.req.param('slug'));
  if (c.req.query('view') === 'setup' || c.req.query('review_mx') === '1') return inboxSettings(c, p);
  return Page(c, `Inbox · ${p.name}`, productNav(p, 'inbox'), null, { detail: true, mail: await mailboxView(c, p) });
});

dash.get('/p/:slug/inbox/delivery', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  const admin = !c.get('productId');
  const [domain, boxes, rules] = await Promise.all([
    getInboxDomain(c.env, p.id), listMailboxes(c.env, p.id), admin ? listForwards(c.env, p.id) : [],
  ]);
  if (!domain) return go(c, inboxPath(p.slug), { err: 'Turn on the inbox first.' });
  const push = <BrowserAlerts slug={p.slug} publicKey={pushPublicKey(c.env)} />;
  return DetailPage(c, productNav(p, 'inbox'), {
    title: admin ? 'Notifications & forwarding' : 'Notifications',
    back: { href: inboxPath(p.slug), label: 'Inbox' },
    metadata: <span>{p.domain}</span>,
    children: admin ? <ForwardingSettings product={p} rules={rules} mailboxes={boxes} ready={inboxReady(domain)} /> : push,
    sidebar: admin ? push : undefined,
    sidebarLabel: 'Browser notifications',
  });
});

for (const remove of [false, true]) {
  dash.post('/p/:slug/inbox/forwarding' + (remove ? '/remove' : ''), bodyLimit({ maxSize: 8192 }), async (c) => {
    if (c.get('productId')) return c.text('Administrator access required', 403);
    if (c.req.header('origin') !== new URL(c.req.url).origin) return c.text('Bad origin', 403);
    const p = await requireProduct(c.env, c.req.param('slug')!);
    const f = await form(c);
    const back = inboxPath(p.slug) + '/delivery';
    try {
      if (remove) await removeForward(c.env, p.id, str(f.mailbox), str(f.destination));
      else await addForward(c.env, p, str(f.mailbox), str(f.destination));
      return go(c, back, { ok: remove ? 'Forwarding address removed.' : 'Forwarding address added.' });
    } catch (error) {
      return go(c, back, { err: error instanceof HttpError ? error.message : 'Could not change forwarding.' });
    }
  });
}

dash.post('/p/:slug/inbox/push', bodyLimit({ maxSize: 8192 }), async (c) => {
  if (c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ error: 'Bad origin' }, 403);
  if (c.req.header('content-type')?.split(';')[0].trim() !== 'application/json') {
    return c.json({ error: 'Expected JSON' }, 415);
  }
  const p = await requireProduct(c.env, c.req.param('slug'));
  try {
    const body = await c.req.json().catch(() => null);
    return c.json({ enabled: await changePush(c.env, p.id, c.get('pushSession'), body) });
  } catch (error) {
    if (error instanceof HttpError) return c.json({ error: error.message }, error.status as 400 | 409 | 503);
    return c.json({ error: 'Could not change notifications.' }, 500);
  }
});

dash.post('/p/:slug/inbox/enable', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  const back = projectPath(p.slug, 'inbox');
  let local = '';
  try {
    local = str(f.local_part).trim().toLowerCase();
    const existing = await listMailboxes(c.env, p.id);
    const box = existing.find((m) => m.local_part === local) ?? await addMailbox(c.env, p, { local_part: local, display_name: str(f.display_name) });
    local = box.local_part;
    const d = await enableInbox(c.env, p, local, str(f.mx_confirmation));
    const address = `${box.local_part}@${p.domain}`;
    return go(c, back, { ok: inboxReady(d) ? `Receiving mail at ${address}`
      : `Turned on with ${address}. Cloudflare reports "${d.routing_status}"; check again in a minute.` });
  } catch (error) {
    if (error instanceof HttpError && error.code === 'cf_inbox_review') {
      return go(c, `${back}?review_mx=1&setup_address=${encodeURIComponent(local)}`, { err: error.message });
    }
    return go(c, back, { err: cloudflareError(error) });
  }
});

dash.post('/p/:slug/inbox/mailboxes', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const f = await form(c);
  return act(c, inboxPath(p.slug, { view: 'setup' }), async () => {
    const box = await addMailbox(c.env, p, { local_part: str(f.local_part), display_name: str(f.display_name) });
    return `Added ${box.local_part}@${p.domain}`;
  });
});

dash.post('/p/:slug/inbox/mailboxes/:local/delete', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  return act(c, inboxPath(p.slug, { view: 'setup' }), async () => {
    await removeMailbox(c.env, p.id, c.req.param('local'));
    return `Removed ${c.req.param('local')}@${p.domain}. New mail to it bounces.`;
  });
});

dash.post('/p/:slug/inbox/refresh', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const back = inboxPath(p.slug, { view: 'setup' });
  try {
    const existing = await getInboxDomain(c.env, p.id);
    const f = await form(c);
    const addresses = inboxReady(existing) && !f.mx_confirmation ? [] : await listMailboxes(c.env, p.id);
    const local = addresses.find((m) => m.local_part === str(f.local_part))?.local_part ?? addresses[0]?.local_part ?? '';
    const d = inboxReady(existing) && !f.mx_confirmation ? await refreshInbox(c.env, p) : await enableInbox(c.env, p, local, str(f.mx_confirmation));
    return go(c, back, { ok: inboxReady(d) ? 'Inbox is receiving mail' : `Cloudflare reports "${d.routing_status ?? 'unknown'}"` });
  } catch (error) {
    if (error instanceof HttpError && error.code === 'cf_inbox_review') return go(c, `${back}&review_mx=1`, { err: error.message });
    return go(c, back, { err: cloudflareError(error) });
  }
});

dash.post('/p/:slug/inbox/reindex', async (c) => {
  if (!canManageProject(c)) return c.text('Project manager access required', 403);
  const p = await requireProduct(c.env, c.req.param('slug'));
  return act(c, inboxPath(p.slug, { view: 'setup' }), async () => {
    const count = await indexOlder(c.env, p);
    return count ? `Indexed ${count} messages.${count === 10 ? ' Run again to check for more.' : ''}` : 'All messages are indexed.';
  });
});

dash.get('/p/:slug/inbox/snippets', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  return DetailPage(c, productNav(p, 'inbox'), {
    title: 'Saved replies & signatures', back: { href: inboxPath(p.slug), label: 'Inbox' },
    children: <SavedText slug={p.slug} items={await snippets(c.env, p.id, inboxActor(c))} />,
  });
});

dash.post('/p/:slug/inbox/snippets', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  return act(c, inboxPath(p.slug) + '/snippets', async () => {
    await updateSnippet(c.env, p.id, inboxActor(c), await c.req.formData());
    return 'Saved text updated.';
  });
});

async function composePage(c: C, p: Product, draft: Draft | null) {
  const [boxes, token, items, mail] = await Promise.all([
    listMailboxes(c.env, p.id), composeToken(c.env, p, c.get('sessionHash'), draft),
    snippets(c.env, p.id, inboxActor(c)), mailboxView(c, p, undefined, { status: 'drafts', id: draft?.id ?? 'compose' }),
  ]);
  return Page(c, 'Compose · ' + p.name, productNav(p, 'inbox'), (
    <Compose editor={{ slug: p.slug, draft, snippets: items }} token={token} support={!!mail.support}
      addresses={boxes.map(box => box.local_part + '@' + p.domain)} region={c.env.AWS_REGION}
      ready={!!(c.env.AWS_ACCESS_KEY_ID && c.env.AWS_SECRET_ACCESS_KEY)} />
  ), { detail: true, mail });
}

dash.get('/p/:slug/inbox/compose', async (c) => composePage(c, await requirePageProject(c, c.req.param('slug')), null));

dash.post('/p/:slug/inbox/compose', mailPostLimit, async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const fields = await c.req.formData();
  const back = messagePath(p.slug, String(fields.get('draft') || 'compose'));
  try {
    const result = await submitCompose(c.env, p, inboxActor(c), c.get('sessionHash'), fields);
    if (result.draft) return editorResult(c, messagePath(p.slug, result.draft), { ok: 'Draft saved without attachments.' });
    return editorResult(c, messagePath(p.slug, result.sent!), { ok: 'Message accepted by Amazon SES.' });
  } catch (error) {
    return editorResult(c, back, { err: error instanceof HttpError ? error.message : 'Could not confirm the send. Check delivery before retrying.' });
  }
});

dash.post('/p/:slug/inbox/drafts/:id/delete', bodyLimit({ maxSize: 8192 }), async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  await discardDraft(c.env, p.id, inboxActor(c), c.req.param('id'), Number((await form(c)).revision));
  return c.redirect(inboxPath(p.slug, { status: 'drafts' }));
});

dash.post('/p/:slug/inbox/:id/triage', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const m = await requireInboundMessage(c.env, p.id, c.req.param('id'));
  const fields = await c.req.formData();
  const view = { slug: p.slug, status: readerFolder(c, m), ...mailFilters(c) };
  try {
    const members = fields.get('action') === 'assign' ? await projectMembers(c.env, p.id) : [];
    await triage(c.env, m, c.get('email'), members, fields);
    const close = fields.get('action') === 'unread' || fields.get('action') === 'snooze';
    return c.redirect(mailLink(view, close ? undefined : m.id));
  } catch (error) {
    return go(c, mailLink(view, m.id), { err: error instanceof HttpError ? error.message : 'Could not update this message.' });
  }
});

dash.post('/p/:slug/inbox/:id/suggest', bodyLimit({ maxSize: 8192 }), async (c) => {
  if (c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ error: 'Bad origin' }, 403);
  const p = await requireProduct(c.env, c.req.param('slug'));
  const m = await requireInboundMessage(c.env, p.id, c.req.param('id'));
  try {
    return c.json({ suggestion: await suggestReply(c.env, m, await parseStored(c.env, m)) });
  } catch (error) {
    return c.json({ error: error instanceof HttpError ? error.message : 'Could not generate a suggestion.' }, 503);
  }
});

dash.get('/p/:slug/inbox/:id', async (c) => {
  const p = await requirePageProject(c, c.req.param('slug'));
  let id = c.req.param('id');
  let replyDraft: string | undefined;
  const actor = inboxActor(c);
  if (id.startsWith('draft_')) {
    const draft = await getDraft(c.env, p.id, actor, id);
    if (!draft) return c.text('Draft not found', 404);
    if (!draft.inbound_id) return composePage(c, p, draft);
    replyDraft = id;
    id = draft.inbound_id;
  }
  if (/^(out|reply|fwd)_/.test(id)) {
    const sent = await sentMessage(c.env, p.id, id);
    if (!sent) return c.text('Message not found', 404);
    return Page(c, sent.subject + ' · ' + p.name, productNav(p, 'inbox'), <SentReader sent={sent} slug={p.slug} />,
      { detail: true, mail: await mailboxView(c, p, undefined, { status: 'sent', id }) });
  }
  const m = await requireInboundMessage(c.env, p.id, id);
  const images = c.req.query('images') === '1';
  const [email, thread, contact, replies, team, members, items, draft] = await Promise.all([
    parseStored(c.env, m),
    threadOf(c.env, m),
    m.contact_id && !c.get('role') ? c.env.DB.prepare('SELECT * FROM contacts WHERE id = ? AND product_id = ?').bind(m.contact_id, p.id).first<ContactRow>() : null,
    threadReplies(c.env, m),
    inboxTeam(c.env, m), projectMembers(c.env, p.id), snippets(c.env, p.id, actor), getDraft(c.env, p.id, actor, m.id, true),
    markRead(c.env, m),
  ]);
  const filters = mailFilters(c);
  const view = { slug: p.slug, status: readerFolder(c, m), ...filters };
  const listVersion = c.req.header(MAIL_LIST_HEADER);
  // Never reuse a list across folders, or where Unread may need to fill a vacated row.
  const reuseList = c.req.header('Accept') === DASHBOARD_PAGE_TYPE && !filters.unread && !replyDraft
    && listVersion?.startsWith(view.status + ':');
  const [target, forward, summary] = await Promise.all([
    prepareReply(c.env, p, m, email, c.get('sessionHash'), thread.length + replies.filter(reply => reply.inbound_id).length),
    m.trashed_at ? null : prepareForward(c.env, p, m, email, c.get('sessionHash')),
    reuseList ? inboxSummary(c.env, p.id, m, actor) : undefined,
  ]);
  const conversation = [
    ...thread.map((incoming) => ({ time: incoming.received_at, incoming })),
    ...replies.map((reply) => ({ time: reply.created_at, reply })),
  ].sort((a, b) => a.time - b.time);
  const attachments = listedAttachments(email);
  const self = messagePath(p.slug, m.id);
  const suffix = mailLink(view, m.id).slice(self.length);
  const cc = (email.cc ?? []).flatMap((a) => ('address' in a && a.address ? [a.address] : []));
  const subject = m.subject || '(no subject)';
  const title = `${subject} · ${p.name}`;
  const tools = { canReply: 'token' in target, canForward: !!forward };
  const body = (
    <>
      <TeamTools m={m} action={self + '/triage' + suffix} members={members} {...team} />
      <article className="mail-message" aria-labelledby="message-subject">
        <header className="space-y-4">
          <h1 id="message-subject" className="page-heading wrap-anywhere" dir="auto">{subject}</h1>
          <div className="flex items-start gap-3">
            <SenderAvatar message={m} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <strong className="font-semibold wrap-anywhere">{m.from_name || m.from_email}</strong>
                <time dateTime={new Date(m.received_at).toISOString()} className="text-xs text-muted-foreground" title={new Date(m.received_at).toUTCString()}>
                  {new Date(m.received_at).toUTCString().slice(5, 22)} UTC
                </time>
              </div>
              {m.from_name && <p className="text-xs text-muted-foreground wrap-anywhere">{m.from_email}</p>}
              <details className="mt-1 text-xs leading-relaxed">
                <summary className="wrap-anywhere">To {m.to_address}{cc.length > 0 && `, cc ${cc.join(', ')}`}</summary>
                <div className="mt-2 space-y-2 border-l pl-3">
                  {contact ? (
                    <div className="flex flex-wrap gap-x-3">
                      <a className={inlineLink} href={`${projectPath(p.slug, 'contacts')}/${encodeURIComponent(contact.id)}`}>Open contact</a>
                      <a className={inlineLink} href={`${projectPath(p.slug, 'messages')}?to=${encodeURIComponent(m.from_email)}`}>Emails sent to them</a>
                      {contact.external_id && <code>{contact.external_id}</code>}
                    </div>
                  ) : !c.get('role') && <p className="text-muted-foreground">Not a {p.name} contact.</p>}
                  <AuthChecks m={m} />
                </div>
              </details>
            </div>
          </div>
        </header>
        {attachments.length > 0 && (
          <ul aria-label="Attachments" className="flex flex-wrap gap-2">
            {attachments.map((a, i) => (
              <li key={i} className="min-w-0">
                <a className="flex items-center gap-2 rounded-md border px-3 py-2 text-xs hover:bg-muted"
                  href={`${self}/attachments/${i}`} download={a.filename || `attachment-${i + 1}`}>
                  <Paperclip className="size-3.5 shrink-0" />
                  <span className="truncate">{a.filename || `attachment-${i + 1}`}</span>
                  <span className="shrink-0 text-muted-foreground">{formatBytes(typeof a.content === 'string' ? Math.floor((a.content.length * 3) / 4) : a.content.byteLength)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {!images && hasRemoteImages(email) && (
          <p className="text-xs leading-relaxed text-muted-foreground">Remote images are blocked so the sender can't tell you opened this. <a className={inlineLink} href={self + mailQuery({ ...mailFilters(c), images: '1' })}>Show images</a></p>
        )}
        {email.html == null ? (
          <div className="bg-background leading-relaxed whitespace-pre-wrap wrap-anywhere" dir="auto">
            {email.text}
          </div>
        ) : (
          <iframe
            title="Message body"
            data-mail-frame
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            srcDoc={mailDocument(email, images)}
            className="block min-h-64 w-full bg-white"
          />
        )}
      </article>
      <div className="detail-stack">
        {conversation.length > 1 && (
          <DetailBlock title={`Conversation (${conversation.length})`} icon={MessagesSquare}>
            <ol className="divide-y">
              {conversation.map((entry) => {
                if ('reply' in entry) return <ReplyEntry key={entry.reply.id} reply={entry.reply} />;
                const incoming = entry.incoming;
                return (
                  <li key={incoming.id} className="space-y-1 py-4">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Mail aria-hidden="true" className="size-4 text-muted-foreground" />
                      {incoming.id === m.id ? <strong>{incoming.from_email}</strong> : (
                        <a className={inlineLink} href={mailLink(view, incoming.id)}>{incoming.from_email}</a>
                      )}
                      <time title={new Date(entry.time).toUTCString()} className="ml-auto text-muted-foreground">{ago(entry.time)}</time>
                    </div>
                    <p className="text-sm leading-relaxed text-muted-foreground">{incoming.snippet}</p>
                  </li>
                );
              })}
            </ol>
          </DetailBlock>
        )}
      </div>
      <div className="flex flex-wrap gap-2 px-(--page-gutter) py-4">
        <ReplyComposer action={`${self}/reply${suffix}`} target={target} region={c.env.AWS_REGION} sender={m.from_email}
          editor={{ slug: p.slug, draft, snippets: items, suggest: c.env.AI ? self + '/suggest' : undefined }} />
        {forward && <ForwardComposer action={`${self}/forward${suffix}`} target={forward} />}
      </div>
    </>
  );
  if (summary && listVersion === view.status + ':' + summary.beforeOpen) {
    const update: ReaderUpdate = {
      title, html: renderToString(body),
      reader: { ...tools, selected: m.id, now: Date.now(), counts: summary.counts, stamp: summary.stamp, notice: flash(c) },
    };
    c.header('Vary', 'Accept, ' + MAIL_LIST_HEADER, { append: true });
    return c.body(JSON.stringify(update), 200, { 'Content-Type': `${DASHBOARD_PAGE_TYPE}; charset=utf-8` });
  }
  const mail = { ...await (replyDraft ? mailboxView(c, p, undefined, { status: 'drafts', id: replyDraft }) : mailboxView(c, p, m)), ...tools };
  return Page(c, title, productNav(p, 'inbox'), body, { detail: true, mail });
});

dash.post('/p/:slug/inbox/:id/forward', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const m = await requireInboundMessage(c.env, p.id, c.req.param('id'));
  const back = messagePath(p.slug, m.id) + mailQuery(mailFilters(c));
  try {
    await sendInboxForward(c.env, p, m, c.get('sessionHash'), await form(c));
    return go(c, back, { ok: 'Forward accepted by Amazon SES.' });
  } catch (error) {
    return go(c, back, { err: error instanceof HttpError ? error.message : 'Could not confirm the forward. Check delivery logs before retrying.' });
  }
});

dash.post('/p/:slug/inbox/:id/reply', mailPostLimit, async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const m = await requireInboundMessage(c.env, p.id, c.req.param('id'));
  const fields = await c.req.formData();
  const back = mailLink({ slug: p.slug, status: readerFolder(c, m), ...mailFilters(c) }, m.id);
  try {
    const result = await sendInboxReply(c.env, p, m, c.get('sessionHash'), inboxActor(c), fields);
    return editorResult(c, back, { ok: result === 'draft' ? 'Draft saved without attachments.' : 'Reply accepted by Amazon SES.' });
  } catch (error) {
    return editorResult(c, back, { err: error instanceof HttpError ? error.message : 'Could not confirm the reply. Check the conversation before retrying.' });
  }
});

dash.post('/p/:slug/inbox/:id/status', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const m = await requireInboundMessage(c.env, p.id, c.req.param('id'));
  const status = str((await form(c)).status) as InboxStatus | 'trash' | 'restore';
  if (status !== 'trash' && status !== 'restore' && !INBOX_STATUSES.includes(status)) return c.text('Unknown folder', 400);
  if (m.trashed_at && status !== 'restore') return c.text('Restore this message first', 409);
  await setInboxStatus(c.env, m, status);
  // Archiving or flagging spam is done with the message: go back to where it was.
  const href = status === 'inbox' || status === 'restore'
    ? withNotice(messagePath(p.slug, m.id) + mailQuery(mailFilters(c)), { ok: status === 'restore' ? 'Message restored' : 'Moved to inbox' })
    : withNotice(mailLink({ slug: p.slug, status: readerFolder(c, m), ...mailFilters(c) }),
      { ok: status === 'spam' ? 'Marked as spam' : status === 'trash' ? 'Moved to Trash' : 'Archived' });
  return c.req.header('Accept') === 'application/json' ? c.json({ href }) : c.redirect(href);
});

dash.get('/p/:slug/inbox/:id/attachments/:n', async (c) => {
  const p = await requireProduct(c.env, c.req.param('slug'));
  const m = await requireInboundMessage(c.env, p.id, c.req.param('id'));
  const a = listedAttachments(await parseStored(c.env, m))[Number(c.req.param('n'))];
  if (!a) throw new HttpError(404, 'Attachment not found', 'not_found');
  const bytes = typeof a.content === 'string' ? Uint8Array.from(atob(a.content), (ch) => ch.charCodeAt(0)) : new Uint8Array(a.content);
  const name = (a.filename || 'attachment').replace(/["\\\r\n]/g, '_');
  // Always a download, never rendered: a received HTML or SVG file must not run on this origin.
  return c.body(bytes, 200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'X-Content-Type-Options': 'nosniff',
  });
});
