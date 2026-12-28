import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ReactNode } from 'react';
import type { Product, Template, TemplateVariant } from '../env';
import { htmlToText } from '../lib/render';
import { HttpError, isKey, newId, now } from '../lib/util';
import { canManageProject } from '../services/access';
import {
  BATCH_SIZE, campaignExclusions, campaignMetrics, campaignRecipients, cancelCampaign, createCampaign, getCampaign,
  listCampaigns, scheduleCampaign, type Campaign, type Metrics,
} from '../services/campaigns';
import { exportContacts, importContacts, MAX_CSV } from '../services/contactCsv';
import { listEventTypes } from '../services/events';
import { activities, audience, listSegments, previewSegment, saveSegment, type Filters } from '../services/segments';
import { listTemplates, listTopics, listVariants, renderVariant, requireTemplate } from '../services/templates';
import { integration } from '../services/integrations';
import type { ExternalAudience } from '../services/campaignAudience';
import { contactPath } from './contact-timeline';
import { DetailPage, form, go, productNav, requirePageProject, str, type C, type DashEnv } from './routes';
import { ResourceSheet } from './resource-sheet';
import { projectPath } from './shell';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { DataTable } from './ui/data-table';
import { Field, FieldLabel } from './ui/field';
import { InfoTip } from './ui/info-tip';
import { Input } from './ui/input';
import { FormSelect } from './form-select';

const grid = 'grid min-w-0 items-end gap-4 sm:grid-cols-2 xl:grid-cols-3';
const actions = 'flex flex-wrap items-center gap-2';
const muted = 'text-sm leading-relaxed text-muted-foreground';
const link = 'font-medium underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-current';
const secondary = buttonVariants({ variant: 'outline', size: 'sm' });
const heading = 'text-base font-semibold tracking-tight';
const utc = (n: number) => new Date(n).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const currentPage = (c: C) => Math.min(1_000_000, Math.max(0, parseInt(c.req.query('page') ?? '', 10) || 0));
const canEdit = (c: C) => canManageProject(c) || c.get('role') === 'editor';

type FieldInfo = { id: string; label: string; help: string };
function Labeled({ id, label, help, children }: FieldInfo & { children: ReactNode }) {
  return <Field><FieldLabel htmlFor={id} help={help}>{label}</FieldLabel>{children}</Field>;
}

function Choices({ value, options, empty, disabled, ...field }: FieldInfo & {
  value?: string; options: [string, string][]; empty?: string; disabled?: boolean;
}) {
  return (
    <Labeled {...field}>
      <FormSelect id={field.id} name={field.id} defaultValue={value} required={!empty} disabled={disabled}>
        {empty && <option value="">{empty}</option>}
        {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </FormSelect>
    </Labeled>
  );
}

function Pager({ url, page, more }: { url: string; page: number; more: boolean }) {
  const prefix = url + (url.includes('?') ? '&' : '?') + 'page=';
  return (page > 0 || more) ? (
    <nav aria-label="Pagination" className={actions}>
      {page > 0 && <a className={secondary} href={prefix + (page - 1)}>Previous</a>}
      <span className={muted}>Page {page + 1}</span>
      {more && <a className={secondary} href={prefix + (page + 1)}>Next</a>}
    </nav>
  ) : null;
}

function filterSummary(f: Filters, topicName?: string) {
  return [
    f.locale && 'Locale ' + f.locale,
    f.attribute && f.attribute + ' = ' + f.value,
    f.topic && 'Subscribed to ' + (topicName || f.topic),
    f.event && (f.withoutEvent ? 'No ' : 'Recorded ') + f.event,
    f.activity && activities[f.activity as keyof typeof activities],
    f.days && 'Last ' + f.days + (f.days === 1 ? ' day' : ' days'),
  ].filter(Boolean).join(' · ');
}

function duration(count: number) {
  const minutes = Math.ceil(count / BATCH_SIZE);
  if (minutes < 60) return minutes + (minutes === 1 ? ' minute' : ' minutes');
  const hours = Math.floor(minutes / 60);
  return hours + (hours === 1 ? ' hour' : ' hours') + (minutes % 60 ? ' ' + (minutes % 60) + ' min' : '');
}

async function action(c: C, back: string, run: () => Promise<{ url: string; ok: string }>) {
  try {
    const { url, ok } = await run();
    return go(c, url, { ok });
  } catch (e) {
    return go(c, back, { err: e instanceof HttpError ? e.message : 'Could not save your changes. Try again.' });
  }
}

async function segmentPage(c: C, p: Product) {
  const root = projectPath(p.slug, 'segments');
  const [segments, topics, events] = await Promise.all([
    listSegments(c.env, p.id), listTopics(c.env, p.id), listEventTypes(c.env, p.id),
  ]);
  const selected = audience(segments, c.req.query('id') || '');
  const f: Filters = JSON.parse(selected.filters);
  const preview = await previewSegment(c.env, p, f);
  const edit = canEdit(c);
  const csv = root + '/contacts.csv';
  const filtersForm = (values: Filters, segment?: typeof selected) => (
    <form className="space-y-4" method="post" action={root}>
      <input type="hidden" name="id" value={segment?.id ?? ''} />
      <p className={muted}>Contacts must match every filter. A blank field adds no restriction.</p>
      <div className="grid min-w-0 items-end gap-4 sm:grid-cols-2">
        <Labeled id="name" label="Segment name" help="Give this audience a unique name you’ll recognize when creating a campaign.">
          <Input id="name" name="name" required maxLength={100} defaultValue={segment?.id ? segment.name : ''} placeholder="Recent signups" />
        </Labeled>
        <Labeled id="locale" label="Locale" help={'Match an exact locale such as en or en-GB. Contacts without one use the project default, ' + p.default_locale + '.'}>
          <Input id="locale" name="locale" defaultValue={values.locale} placeholder={p.default_locale} />
        </Labeled>
        <Choices id="topic" label="Subscribed to" help="Filter by topic preferences and defaults. Topic-only signups must have explicitly joined the selected topic."
          options={topics.map(t => [t.key, t.name])} empty={topics.length ? 'Any topic' : 'No topics yet'} value={values.topic} />
        <Labeled id="attribute" label="Contact attribute" help="Use a top-level attribute name exactly as it appears in the contact record, such as plan.">
          <Input id="attribute" name="attribute" defaultValue={values.attribute} placeholder="plan" />
        </Labeled>
        <Labeled id="value" label="Equals" help="Enter an exact, case-sensitive value. For a yes or no attribute, enter true or false.">
          <Input id="value" name="value" defaultValue={values.value} placeholder="free" />
        </Labeled>
        <Choices id="activity" label="Email activity" help="Sent means Mailroom sent the contact an email. No recorded opens or clicks also includes people who received only untracked mail."
          options={Object.entries(activities)} empty="Any activity" value={values.activity} />
        <Choices id="event" label="Event" help="Choose a named event reported by your app. Add new event names under Events."
          options={events.map(e => [e.name, e.name])} empty={events.length ? 'Any event' : 'No events yet'} value={values.event} />
        <Choices id="withoutEvent" label="Event condition" help="Occurred requires at least one matching event. Did not occur excludes people with that event during the selected period."
          options={[['0', 'Occurred'], ['1', 'Did not occur']]} value={values.withoutEvent ? '1' : '0'} disabled={!events.length} />
        <Labeled id="days" label="Lookback window (days)" help="Limit both the event and email activity filters to the last 1–3,650 days. Leave blank for all recorded history.">
          <Input id="days" name="days" type="number" min={1} max={3650} defaultValue={values.days} placeholder="All time" />
        </Labeled>
      </div>
      <div className={actions}>
        <Button type="submit">Save and preview</Button>
        {segment?.id && <Button type="submit" formAction={root + '/delete'} formNoValidate variant="destructive" data-confirm="Delete this saved segment? Contacts and campaigns will stay intact.">Delete segment</Button>}
      </div>
    </form>
  );
  return DetailPage(c, productNav(p, 'segments'), {
    title: 'Segments',
    metadata: 'Save a group of contacts and preview who matches your filters.',
    actions: (
      <div className={actions}>
        <a href={projectPath(p.slug, 'campaigns')} className={secondary}>Campaigns</a>
        {edit && <ResourceSheet title="New segment" wide open={Boolean(c.req.query('new'))}>{filtersForm({})}</ResourceSheet>}
      </div>
    ),
    children: (
      <>
        <nav className={actions} aria-label="Saved segments">
          {[audience([], ''), ...segments].map(s => (
            <a key={s.id} aria-current={selected.id === s.id ? 'page' : undefined}
              className={buttonVariants({ variant: selected.id === s.id ? 'secondary' : 'outline', size: 'sm' })}
              href={s.id ? root + '?id=' + s.id : root}>{s.name}</a>
          ))}
        </nav>

        <section className="space-y-3">
          <div className={actions}>
            <h2 className={heading}>{selected.name}</h2>
            <Badge>{preview.total} matching</Badge>
            <Badge variant={preview.total > preview.blocked ? 'success' : 'secondary'}>{preview.total - preview.blocked} eligible</Badge>
            {preview.blocked > 0 && <Badge variant="warning">{preview.blocked} excluded</Badge>}
            <InfoTip label="Segment eligibility" text="Eligibility uses the selected topic, or general updates if you choose no topic. Campaign review checks the template’s topic and consent rules again." />
            {selected.id && edit && <ResourceSheet title="Edit filters" edit wide>{filtersForm(f, selected)}</ResourceSheet>}
            {selected.id && edit && preview.total > 0 && <a className={buttonVariants({ size: 'sm' })}
              href={projectPath(p.slug, 'campaigns') + '?segment=' + selected.id + '&new=1'}>Use in campaign</a>}
            {selected.id && edit && <a download className={secondary} href={csv + '?id=' + selected.id}>Export segment</a>}
          </div>
          {selected.id && <p className={muted}>{filterSummary(f, topics.find(t => t.key === f.topic)?.name)}</p>}
          {preview.total > preview.sample.length && <p className={muted}>Showing the first {preview.sample.length} of {preview.total} matches by email.</p>}
          <DataTable label="Matching contacts" data={preview.sample} empty={selected.id ? 'No contacts match all saved filters.' : 'No contacts yet.'} columns={[
            { header: 'Contact', id: 'contact', cell: ({ row }) => <a className={link} href={contactPath(p.slug, row.original.id)}>{row.original.email}</a> },
            { header: 'Locale', id: 'locale', cell: ({ row }) => row.original.locale || p.default_locale },
            { header: 'Updates', id: 'updates', cell: ({ row }) => <Badge variant={row.original.reason ? 'warning' : 'success'}>{row.original.reason || 'Eligible'}</Badge> },
          ]} />
        </section>

        {edit && <section id="csv" className="scroll-mt-20 space-y-3 border-t pt-5">
          <div className={actions}>
            <h2 className={heading}>Import and export contacts</h2>
            <a download className={secondary} href={csv}>Export all contacts</a>
          </div>
          <p className={muted}>Use a UTF-8 CSV with an <code>email</code> column. Optional columns include <code>external_id</code>, <code>locale</code>, <code>unsubscribed_all</code> and <code>attributes</code> (JSON). Extra columns become contact attributes.</p>
          <p className={muted}>{canManageProject(c) ? 'Verify external IDs against your app before importing. They can grant access through signed login links.' : 'Only project managers can import external IDs. Remove that column before uploading.'}</p>
          <p className={muted}>Imports update contacts by email and preserve opt-outs. Only import people who agreed to receive updates. Limit 1,000 contacts and 1 MiB per file.</p>
          <form method="post" encType="multipart/form-data" action={root + '/import'} className="flex flex-wrap items-end gap-3">
            <Labeled id="csv-file" label="Contacts file" help="Choose a UTF-8 CSV with an email header. The whole file must pass validation before any contacts change.">
              <Input type="file" id="csv-file" name="file" accept=".csv,text/csv" required />
            </Labeled>
            <Button type="submit" variant="outline">Import contacts</Button>
          </form>
        </section>}
      </>
    ),
  });
}

async function campaignIndex(c: C, p: Product) {
  const root = projectPath(p.slug, 'campaigns');
  const page = currentPage(c);
  const chosen = canEdit(c) ? c.req.query('segment') : undefined;
  const [rows, templates, segments] = await Promise.all([
    listCampaigns(c.env, p.id, page), canEdit(c) ? listTemplates(c.env, p.id) : [], chosen ? listSegments(c.env, p.id) : [],
  ]);
  const selected = chosen ? audience(segments, chosen) : null;
  const updates = templates.filter(t => t.stream === 'updates' && t.variant_list);
  return DetailPage(c, productNav(p, 'campaigns'), {
    title: 'Campaigns',
    metadata: 'Send a one-time update or compare two template variants.',
    actions: (
      <div className={actions}>
        <a href={projectPath(p.slug, 'segments')} className={secondary}>{canEdit(c) ? 'Manage segments' : 'View segments'}</a>
        {canEdit(c) && <ResourceSheet title="New campaign" open={Boolean(c.req.query('new'))}>
          {updates.length ? (
            <form method="get" action={root + '/new'} className="space-y-4">
              {selected && <div className={actions}>
                <input type="hidden" name="segment" value={selected.id} />
                <Badge>Audience · {selected.name}</Badge>
                <a className={secondary} href={root + '?new=1'}>Clear audience</a>
              </div>}
              <Choices id="template" label="Updates template" help="Choose a template with saved content. The topic determines which subscriptions the campaign checks. Authentication emails cannot be used."
                options={updates.map(t => [t.key, t.name + ' · ' + (t.topic || 'All updates')])} />
              <Button type="submit">Continue</Button>
            </form>
          ) : <p className={muted}>To start, <a className={link} href={projectPath(p.slug, 'templates') + '?new=1'}>create an updates template</a> with at least one version.</p>}
        </ResourceSheet>}
      </div>
    ),
    children: (
      <>
        <DataTable label="Campaigns" data={rows.slice(0, 25)} empty="No campaigns yet." columns={[
          { header: 'Campaign', id: 'name', cell: ({ row }) => <a className={link} href={root + '/' + row.original.id}>{row.original.name}</a> },
          { header: 'Audience', accessorKey: 'segment_name' },
          { header: 'Status', id: 'status', cell: ({ row }) => <Badge>{row.original.status}</Badge> },
          { header: 'Scheduled', id: 'time', cell: ({ row }) => row.original.scheduled_at ? utc(row.original.scheduled_at) : '—' },
          { header: 'Sent', accessorKey: 'sent' },
        ]} />
        <Pager url={selected ? root + '?segment=' + selected.id : root} page={page} more={rows.length > 25} />
      </>
    ),
  });
}

async function newCampaign(c: C, p: Product) {
  const root = projectPath(p.slug, 'campaigns');
  const key = c.req.query('template')?.trim();
  if (!key) return go(c, root);
  if (!canEdit(c)) return c.text('Editor access required', 403);
  const template = await requireTemplate(c.env, p.id, key);
  if (template.stream !== 'updates') throw new HttpError(400, 'Choose an updates template.');
  const [variants, segments, goals] = await Promise.all([
    listVariants(c.env, template.id), listSegments(c.env, p.id), listEventTypes(c.env, p.id),
  ]);
  const names = [...new Set(variants.map(v => v.variant))];
  const selected = audience(segments, c.req.query('segment') || '');
  const app = integration(c.env, p.id).audience;
  const options: [string, string][] = names.map(name => [name, name + ' · ' + variants.filter(v => v.variant === name).map(v => v.locale).join(', ')]);
  return DetailPage(c, productNav(p, 'campaigns'), {
    title: 'New campaign',
    back: { href: selected.id ? root + '?segment=' + selected.id : root, label: 'Back to campaigns' },
    metadata: <><Badge>{template.name}</Badge><span>{template.topic || 'All updates'}</span></>,
    children: (
      <form method="post" action={root} encType="multipart/form-data" data-campaign-form="" className="space-y-5">
        <input type="hidden" name="nonce" value={newId('draft')} />
        <input type="hidden" name="template" value={template.key} />
        <div className={grid}>
          <Labeled id="name" label="Campaign name" help="An internal name for reports. Recipients see the subject in the template.">
            <Input id="name" name="name" required maxLength={100} placeholder="Monthly product news" />
          </Labeled>
          <Choices id="source" label="Audience source" value="contacts" help="Use saved contacts, upload a one-time list or fetch subscribers from your application. Review locks the recipient list for this draft."
            options={[['contacts', 'Mailroom contacts'], ['csv', 'Upload CSV'], ['app', 'Connected application']]} />
          <fieldset data-source="contacts" className="min-w-0">
            <Choices id="segment" label="Audience" help="Pick a saved segment or review all contacts. Only recipients eligible at review can receive this email."
              options={segments.map(s => [s.id, s.name])} empty="All contacts" value={selected.id} />
          </fieldset>
          <fieldset hidden disabled data-source="csv" className="min-w-0">
            <Labeled id="recipients" label="Recipient file" help="Use a UTF-8 CSV with an email header. Include locale or columns such as first_name for personalization. External IDs are ignored.">
              <Input type="file" id="recipients" name="file" accept=".csv,text/csv" required />
            </Labeled>
          </fieldset>
          <fieldset hidden disabled data-source="app" className="min-w-0">
            <Field>
              <FieldLabel>Connected application</FieldLabel>
              {app ? <p className="text-sm break-all">{new URL(app.url).hostname}</p> :
                <p className={muted} data-setup-required="">Setup required. {canManageProject(c)
                  ? <a className={link} href={projectPath(p.slug, 'integrations') + '#campaign-audience'}>Connect an application</a>
                  : 'Ask a project manager to configure the audience endpoint.'}</p>}
            </Field>
          </fieldset>
          <Choices id="goal" label="Conversion event" help="A matching event within seven days counts once for the most recent campaign with that goal. Leave off if you only need delivery results."
            options={goals.map(e => [e.name, e.name])} empty={goals.length ? 'No goal' : 'No events yet'} disabled={!goals.length} />
          <Choices id="a" label="Version A" help="The main template variant. Mailroom picks the closest available language for each contact."
            options={options} value={names.includes('default') ? 'default' : names[0]} />
          <Choices id="b" label="Version B" help={names.length > 1
            ? 'Choose a different version to randomly split eligible recipients 50/50. At least two recipients are required.'
            : 'Create a second named variant in Templates to compare two versions.'}
            options={names.length > 1 ? options : []} empty="No split test" disabled={names.length < 2} />
          {template.topic && <Choices id="consent" label="Topic consent" value="explicit" help="Only explicit opt-ins requires a saved subscription. Including the topic default can add people without a saved preference. Topic-only signups always need an explicit subscription."
            options={[['explicit', 'Only explicit opt-ins'], ['preferences', 'Include the topic default']]} />}
        </div>
        <fieldset hidden disabled data-source="csv" className="min-w-0 space-y-3">
          <p className={muted}>Include an <code>email</code> column and up to 1,000 recipients per file (1 MiB). Extra columns personalize this campaign only.</p>
          <FieldLabel className={actions}><Checkbox name="permission" required value="1" /> Everyone in this file agreed to receive these updates.</FieldLabel>
        </fieldset>
        {app && <fieldset hidden disabled data-source="app" className="max-w-md space-y-2">
          <Labeled id="app_segment" label="Application segment (optional)" help="The app must recognize and confirm this segment at review and delivery. Leave it empty for all eligible subscribers.">
            <Input id="app_segment" name="app_segment" placeholder="All app subscribers" maxLength={100} />
          </Labeled>
          <p className={muted}>Mailroom checks with the app again before each delivery batch.</p>
        </fieldset>}
        <p hidden data-source="csv app" className={muted}>New addresses stay out of All contacts and flows. Mailroom keeps delivery history and unsubscribe preferences.</p>
        {names.length === 1 && <p className={muted}>
          To compare two versions, <a className={link} href={projectPath(p.slug, 'templates') + '/' + template.key} target="_blank" rel="noopener">duplicate a template variant</a> in a new tab, save it and refresh this form.
        </p>}
        {!template.topic && <p className={muted}>This template has no topic. Topic-only signups are excluded.</p>}
        <div className={actions}>
          <FieldLabel className={actions}><Checkbox name="track" value="1" /> Track opens and link clicks in HTML email</FieldLabel>
          <InfoTip label="Email tracking" text="Enable only with permission. Mailroom adds an image and tracks eligible links to your site. Image blocking and automated scans can affect results." />
        </div>
        <p className={muted}>Review saves the selected versions and recipients in a draft. No email goes out until you schedule it.</p>
        <Button type="submit" data-review="" disabled={!names.length}>Review recipients</Button>
      </form>
    ),
  });
}

function CampaignPreview({ product, version }: { product: Product; version: TemplateVariant }) {
  // Use only the campaign snapshot and fictional data. Keep links inert and
  // convert HTML to text so reviewing a draft never loads remote images.
  const email = 'alex@example.test';
  const original = version.text || htmlToText(version.html || '');
  let preview;
  try {
    preview = renderVariant(version, {
      product: { name: product.name, domain: product.domain },
      user: { first_name: 'Alex', email }, email,
      preferences_url: '#preferences', unsubscribe_url: '#unsubscribe',
    }, { loginUrl: () => '#sign-in' });
  } catch {
    return <p className={muted}>Unable to preview {version.variant} · {version.locale}. Check the saved template before scheduling.</p>;
  }
  const text = preview.text || htmlToText(preview.html || '');
  return (
    <div className="min-w-0 space-y-2 wrap-anywhere">
      <Badge>{version.variant} · {version.locale}</Badge>
      <h3 className="text-sm font-medium">{preview.subject}</h3>
      <p className="max-h-48 overflow-auto text-sm whitespace-pre-wrap text-muted-foreground">{text}</p>
      {(preview.subject !== version.subject || text !== original) && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer hover:text-foreground">Show template variables</summary>
          <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap">{version.subject}{'\n\n'}{original}</p>
        </details>
      )}
    </div>
  );
}

function Results({ rows, c }: { rows: Metrics[]; c: Campaign }) {
  const arms = [c.variant_a, c.variant_b].filter(Boolean).map(key => rows.find(r => r.variant === key)).filter((r): r is Metrics => !!r);
  const rate = (n: number, sent: number) => sent ? `${n} · ${(n * 100 / sent).toFixed(1)}%` : '—';
  return (
    <section className="space-y-3">
      <h2 className={heading}>{c.variant_b ? 'Split test results' : 'Delivery results'}</h2>
      <DataTable label="Campaign results" data={arms} empty="No recipients." columns={[
        { header: 'Version', accessorKey: 'variant' },
        { header: 'Eligible', accessorKey: 'eligible' },
        { header: 'Pending', accessorKey: 'pending' },
        { header: 'Sent', accessorKey: 'sent' },
        { header: 'Delivered', accessorKey: 'delivered' },
        { header: 'Opened', id: 'opened', cell: ({ row }) => c.track ? rate(row.original.opened, row.original.sent) : 'Off' },
        { header: 'Clicked', id: 'clicked', cell: ({ row }) => c.track ? rate(row.original.clicked, row.original.sent) : 'Off' },
        { header: 'Converted', id: 'converted', cell: ({ row }) => c.goal ? rate(row.original.converted, row.original.sent) : 'Off' },
        { header: 'Skipped', accessorKey: 'suppressed' },
        { header: 'Problems', id: 'problems', cell: ({ row }) => row.original.failed + row.original.uncertain },
      ]} />
      <p className={muted}>Rates count unique recipients per version divided by messages sent. Delivery depends on provider feedback. Problems include failures, bounces, complaints and uncertain sends.</p>
      {c.goal && <p className={muted}>A conversion credits the latest campaign sent to that contact for <strong>{c.goal}</strong> in the seven days before the event.</p>}
    </section>
  );
}

async function campaignDetail(c: C, p: Product, id: string) {
  const root = projectPath(p.slug, 'campaigns');
  const campaign = await getCampaign(c.env, p.id, id);
  const page = currentPage(c);
  const view = c.req.query('recipients') || 'all';
  const [results, recipients, reasons] = await Promise.all([
    campaignMetrics(c.env, campaign), campaignRecipients(c.env, campaign, page, view), campaignExclusions(c.env, campaign),
  ]);
  const eligible = results.reduce((sum, r) => sum + r.eligible, 0);
  const excluded = results.reduce((sum, r) => sum + r.excluded, 0);
  const pending = results.reduce((sum, r) => sum + r.pending, 0);
  const skipped = results.reduce((sum, r) => sum + r.suppressed, 0);
  const filters = filterSummary(JSON.parse(campaign.filters));
  const views: [string, string, number][] = [
    ['all', 'All', eligible + excluded], ['eligible', 'Eligible at review', eligible], ['excluded', 'Excluded', excluded],
  ];
  if (skipped || view === 'skipped') views.push(['skipped', 'Skipped at send', skipped]);
  const draft = campaign.status === 'draft';
  const cancellable = draft || ['scheduled','running'].includes(campaign.status);
  const url = root + '/' + campaign.id;
  const recipientUrl = (v: string) => v === 'all' ? url : url + '?recipients=' + encodeURIComponent(v);
  const { template, variants, explicit } = JSON.parse(campaign.content) as { template: Template; variants: TemplateVariant[]; explicit?: boolean };
  const enough = eligible >= (campaign.variant_b ? 2 : 1);
  return DetailPage(c, productNav(p, 'campaigns'), {
    title: campaign.name,
    back: { href: root, label: 'Back to campaigns' },
    metadata: <><Badge>{campaign.status}</Badge><span>{campaign.segment_name}</span>{campaign.scheduled_at && <span>{utc(campaign.scheduled_at)}</span>}</>,
    actions: canEdit(c) && cancellable ? (
      <form method="post" action={url + '/cancel'} data-confirm="Cancel this campaign? Messages already in flight may still arrive.">
        <Button type="submit" variant="destructive" size="sm">Cancel campaign</Button>
      </form>
    ) : undefined,
    children: (
      <>
        <div className={actions}>
          <Badge variant={eligible ? 'success' : 'warning'}>{eligible} eligible at review</Badge>
          {excluded > 0 && <a className={link} href={recipientUrl('excluded') + '#recipients'}>{excluded} excluded</a>}
          {template.topic && <Badge>{explicit ? 'Explicit opt-ins only' : 'Topic default included'}</Badge>}
          {campaign.variant_b && <Badge>Random 50/50 split</Badge>}
          <Badge>Tracking {campaign.track ? 'on' : 'off'}</Badge>
          {campaign.goal && <Badge>Goal · {campaign.goal}</Badge>}
        </div>
        {campaign.status === 'running' && campaign.audience_error && <p role="status" className="text-sm text-destructive">{campaign.audience_error}</p>}
        {filters && <p className={muted}>{filters}</p>}
        {reasons.length > 0 && <p className={muted}>
          {reasons.map(r => r.reason + ' · ' + r.count).join('   /   ')}
        </p>}
        {cancellable && enough && pending > 0 && <p className={muted}>
          Allow about {duration(pending)} for {pending} {pending === 1 ? 'recipient' : 'recipients'} at up to {BATCH_SIZE} per minute.
          {' '}Other campaigns share this capacity and may extend delivery.
        </p>}
        <details className="border-y py-4" open={draft}>
          <summary className="cursor-pointer text-sm font-medium">{template.name} · {template.topic || 'All updates'}</summary>
          <div className="mt-3 flex items-center gap-1 text-xs text-muted-foreground">
            Sample text for Alex
            <InfoTip label="Campaign preview" text="This uses a fictional contact and the versions saved with this draft. Other personal fields may be blank. Links are inactive. Changes to a template require a new draft." />
          </div>
          <div className="mt-3 grid min-w-0 gap-4 md:grid-cols-2">
            {variants.map(v => <CampaignPreview key={v.id} product={p} version={v} />)}
          </div>
        </details>
        {draft && canEdit(c) && (enough ? (
          <section className="space-y-3 border-b pb-5">
            <h2 className={heading}>Schedule delivery</h2>
            <p className={muted}>Only reviewed recipients can receive this email. Mailroom rechecks the segment, address, opt-outs and suppressions at send time.</p>
            <form method="post" action={url + '/schedule'} className="space-y-3">
              <div className="max-w-sm">
                <Labeled id="when" label="Start time in UTC (optional)" help="Enter UTC regardless of your device time zone. Sending begins on the first available run after this time.">
                  <Input id="when" name="when" type="datetime-local" min={new Date(now()).toISOString().slice(0, 16)} />
                </Labeled>
              </div>
              <p className={muted}>Leave blank to start on the next available minute. Current time is {utc(now())}.</p>
              <div className={actions}>
                <FieldLabel className={actions}><Checkbox name="confirm" required value="1" /> I reviewed the email and confirmed these recipients agreed to receive it.</FieldLabel>
                <InfoTip label="Confirm recipients" text="Check the recipients and content first. Cancellation stops pending sends. Messages already in flight can still arrive." />
              </div>
              <Button type="submit">Schedule campaign</Button>
            </form>
          </section>
        ) : <p className={muted}>This campaign needs at least {campaign.variant_b ? 'two eligible contacts' : 'one eligible contact'}. Create a new draft after adjusting the audience.</p>)}
        {!draft && <Results rows={results} c={campaign} />}
        <section id="recipients" className="scroll-mt-20 space-y-3">
          <div className={actions}>
            <h2 className={heading}>Recipients</h2>
            <InfoTip label="Recipient status" text="Excluded contacts did not qualify when you reviewed the draft. Skipped contacts passed review but became ineligible before sending." />
          </div>
          {excluded + skipped > 0 && <nav aria-label="Recipient filters" className={actions}>
            {views.map(([key, title, count]) => (
              <a key={key} href={recipientUrl(key) + '#recipients'} aria-current={key === view ? 'page' : undefined}
                className={buttonVariants({ variant: key === view ? 'secondary' : 'outline', size: 'sm' })}>
                {title} ({count})
              </a>
            ))}
          </nav>}
          <DataTable label="Recipients" data={recipients.slice(0, 25)} empty="No matching contacts." columns={[
            { header: 'Email', id: 'email', cell: ({ row }) => <a className={link} href={contactPath(p.slug, row.original.contact_id)}>{row.original.email}</a> },
            { header: 'Version', id: 'variant', cell: ({ row }) => row.original.status === 'excluded' ? '—' : row.original.variant },
            { header: 'Status', id: 'status', cell: ({ row }) => <Badge>{row.original.delivery || row.original.status}</Badge> },
            { header: 'Details', id: 'reason', cell: ({ row }) => row.original.reason || '—' },
          ]} />
          <Pager url={recipientUrl(view)} page={page} more={recipients.length > 25} />
        </section>
      </>
    ),
  });
}

export function registerCampaigns(dash: Hono<DashEnv>) {
  const segments = '/p/:slug/segments';
  const campaigns = '/p/:slug/campaigns';
  const project = (c: C) => requirePageProject(c, c.req.param('slug')!);

  dash.get(segments, async c => segmentPage(c, await project(c)));
  dash.post(segments, async c => {
    const p = await project(c);
    const root = projectPath(p.slug, 'segments');
    const f = await form(c);
    return action(c, root, async () => {
      const field = (key: string) => str(f[key]).trim() || undefined;
      const id = await saveSegment(c.env, p.id, str(f.id), str(f.name).trim(), {
        locale: field('locale'), attribute: field('attribute'), value: field('value'),
        event: field('event'), withoutEvent: field('withoutEvent') === '1', activity: field('activity'),
        days: field('days') ? Number(field('days')) : undefined, topic: field('topic'),
      });
      return { url: root + '?id=' + id, ok: 'Segment saved.' };
    });
  });
  dash.post(segments + '/delete', async c => {
    const p = await project(c);
    const { id } = await form(c);
    const result = await c.env.DB.prepare(`DELETE FROM audience_segments WHERE product_id=? AND id=?
      AND NOT EXISTS (SELECT 1 FROM sequences s WHERE s.product_id=audience_segments.product_id
        AND (s.trigger_event IN ('@join:' || audience_segments.id, '@leave:' || audience_segments.id)
          OR instr(s.trigger_event, '@date:' || audience_segments.id || ':')=1))`).bind(p.id, str(id)).run();
    if (!result.meta.changes) return go(c, projectPath(p.slug, 'segments'), { err: 'Segment unavailable or used by a flow. Check flow triggers before removing it.' });
    return go(c, projectPath(p.slug, 'segments'), { ok: 'Segment removed.' });
  });
  dash.get(segments + '/contacts.csv', async c => {
    if (!canEdit(c)) return c.text('Editor access required', 403);
    const p = await project(c);
    const segment = audience(await listSegments(c.env, p.id), c.req.query('id') || '');
    return new Response(exportContacts(c.env, p, JSON.parse(segment.filters)), { headers: {
      'content-disposition': 'attachment; filename="contacts.csv"', 'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
    } });
  });
  dash.post(segments + '/import', bodyLimit({ maxSize: MAX_CSV + 8192 }), async c => {
    const p = await project(c);
    const root = projectPath(p.slug, 'segments');
    return action(c, root, async () => {
      const { file } = await c.req.parseBody();
      if (!file || typeof file === 'string') throw new HttpError(400, 'Choose a CSV file.');
      const count = await importContacts(c.env, p.id, await file.text(), canManageProject(c));
      return { url: root, ok: `Imported ${count} ${count === 1 ? 'contact' : 'contacts'}.` };
    });
  });

  dash.get(campaigns, async c => campaignIndex(c, await project(c)));
  dash.get(campaigns + '/new', async c => newCampaign(c, await project(c)));
  dash.get(campaigns + '/:id', async c => campaignDetail(c, await project(c), c.req.param('id')!));
  dash.post(campaigns, bodyLimit({ maxSize: MAX_CSV + 16384 }), async c => {
    const p = await project(c);
    const root = projectPath(p.slug, 'campaigns');
    if (!canEdit(c)) return c.text('Editor access required', 403);
    const f = await c.req.parseBody({ all: true });
    return action(c, root, async () => {
      let external: ExternalAudience | undefined;
      const source = f.source ?? 'contacts';
      if (source !== 'csv' && f.file) throw new HttpError(400, 'Select Upload CSV to use a file.');
      if (source === 'csv') {
        if (f.permission !== '1') throw new HttpError(400, 'Confirm permission to email this audience.');
        if (!f.file || typeof f.file === 'string' || Array.isArray(f.file) || !f.file.size) throw new HttpError(400, 'Choose a CSV file.');
        try {
          external = { kind: 'csv', csv: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(await f.file.arrayBuffer()) };
        } catch { throw new HttpError(400, 'Upload a UTF-8 CSV file.'); }
      } else if (source === 'app') {
        const segment = str(f.app_segment).trim();
        if (segment && !isKey(segment)) throw new HttpError(400, 'Enter a valid application segment.');
        external = { kind: 'app', segment: segment || undefined };
      } else if (source !== 'contacts' || typeof f.segment !== 'string') {
        throw new HttpError(400, 'Choose an audience.');
      }
      const { id, created } = await createCampaign(c.env, p, {
        external,
        nonce: str(f.nonce), explicit: f.consent !== 'preferences',
        name: str(f.name).trim(), segment: str(f.segment), template: str(f.template), a: str(f.a),
        b: str(f.b), goal: str(f.goal), track: str(f.track) === '1',
      });
      return { url: root + '/' + id, ok: created ? 'Review the draft before scheduling.' : 'This campaign was already saved.' };
    });
  });
  dash.post(campaigns + '/:id/schedule', async c => {
    const p = await project(c);
    const id = c.req.param('id')!;
    const url = projectPath(p.slug, 'campaigns') + '/' + encodeURIComponent(id);
    return action(c, url, async () => {
      const { confirm, when } = await form(c);
      if (confirm !== '1' || typeof when !== 'string') throw new HttpError(400, 'Confirm the email and audience before scheduling.');
      const time = when ? Date.parse(when + 'Z') : now();
      if (when && (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 16) !== when)) {
        throw new HttpError(400, 'Choose a valid time in UTC.');
      }
      const scheduled = await scheduleCampaign(c.env, p.id, id, time);
      return { url, ok: scheduled ? 'Campaign scheduled.' : 'Already scheduled. The original delivery time is unchanged.' };
    });
  });
  dash.post(campaigns + '/:id/cancel', async c => {
    const p = await project(c);
    const id = c.req.param('id')!;
    const url = projectPath(p.slug, 'campaigns') + '/' + encodeURIComponent(id);
    return action(c, url, async () => {
      await cancelCampaign(c.env, p.id, id);
      return { url, ok: 'Remaining sends cancelled.' };
    });
  });
}
