import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ReactNode } from 'react';
import type { Product, Template, TemplateVariant } from '../env';
import { htmlToText } from '../lib/render';
import { HttpError, newId, now } from '../lib/util';
import { canManageProject } from '../services/access';
import {
  BATCH_SIZE, campaignMetrics, campaignRecipients, cancelCampaign, createCampaign, getCampaign,
  listCampaigns, scheduleCampaign, type Campaign, type Metrics,
} from '../services/campaigns';
import { exportContacts, importContacts, MAX_CSV } from '../services/contactCsv';
import { listEventTypes } from '../services/events';
import { activities, audience, listSegments, previewSegment, saveSegment, type Filters } from '../services/segments';
import { listTemplates, listTopics, listVariants, requireTemplate } from '../services/templates';
import { contactPath } from './contact-timeline';
import { DetailPage, form, go, productNav, requirePageProject, str, type C, type DashEnv } from './routes';
import { projectPath } from './shell';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { DataTable } from './ui/data-table';
import { Field, FieldLabel } from './ui/field';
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
const canEdit = (c: C) => c.get('role') !== 'viewer';

function Labeled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <Field><FieldLabel htmlFor={id}>{label}</FieldLabel>{children}</Field>;
}

function Choices({ id, label, value, options, empty }: {
  id: string; label: string; value?: string; options: [string, string][]; empty?: string;
}) {
  return (
    <Labeled id={id} label={label}>
      <FormSelect id={id} name={id} defaultValue={value} required={!empty}>
        {empty && <option value="">{empty}</option>}
        {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </FormSelect>
    </Labeled>
  );
}

function Pager({ url, page, more }: { url: string; page: number; more: boolean }) {
  return (page > 0 || more) ? (
    <nav aria-label="Pagination" className={actions}>
      {page > 0 && <a className={secondary} href={url + '?page=' + (page - 1)}>Previous</a>}
      <span className={muted}>Page {page + 1}</span>
      {more && <a className={secondary} href={url + '?page=' + (page + 1)}>Next</a>}
    </nav>
  ) : null;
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
  return DetailPage(c, productNav(p, 'segments'), {
    title: 'Segments',
    metadata: 'Save a group of contacts and preview who matches your filters.',
    actions: <a href={projectPath(p.slug, 'campaigns')} className={secondary}>Campaigns</a>,
    children: (
      <>
        <nav className={actions} aria-label="Saved segments">
          {[audience([], ''), ...segments].map(s => (
            <a key={s.id} aria-current={selected.id === s.id ? 'page' : undefined}
              className={buttonVariants({ variant: selected.id === s.id ? 'secondary' : 'outline', size: 'sm' })}
              href={s.id ? root + '?id=' + s.id : root}>{s.name}</a>
          ))}
          {edit && <a className={buttonVariants({ size: 'sm' })} href={root + '?new=1#filters'}>New segment</a>}
        </nav>

        {edit && <details id="filters" className="border-y py-4" open={Boolean(c.req.query('new')) || !segments.length}>
          <summary className="cursor-pointer text-sm font-medium">{selected.id ? 'Edit filters' : 'Create a segment'}</summary>
          <form className="mt-4 space-y-4" method="post" action={root}>
            <input type="hidden" name="id" value={selected.id} />
            <p className={muted}>Contacts must match every filter. A blank field adds no restriction.</p>
            <div className={grid}>
              <Labeled id="name" label="Segment name"><Input id="name" name="name" required maxLength={100} defaultValue={selected.id ? selected.name : ''} placeholder="Recent signups" /></Labeled>
              <Labeled id="locale" label="Locale"><Input id="locale" name="locale" defaultValue={f.locale} placeholder={p.default_locale} /></Labeled>
              <Choices id="topic" label="Subscribed to" options={topics.map(t => [t.key, t.name])} empty="Any topic" value={f.topic} />
              <Labeled id="attribute" label="Contact attribute"><Input id="attribute" name="attribute" defaultValue={f.attribute} placeholder="plan" /></Labeled>
              <Labeled id="value" label="Equals"><Input id="value" name="value" defaultValue={f.value} placeholder="free" /></Labeled>
              <Choices id="activity" label="Email activity" options={Object.entries(activities)} empty="Any activity" value={f.activity} />
              <Choices id="event" label="Event" options={events.map(e => [e.name, e.name])} empty="Any event" value={f.event} />
              <Choices id="withoutEvent" label="Event condition" options={[['0', 'Occurred'], ['1', 'Did not occur']]} value={f.withoutEvent ? '1' : '0'} />
              <Labeled id="days" label="Event and activity window (days)"><Input id="days" name="days" type="number" min={1} max={3650} defaultValue={f.days} placeholder="All time" /></Labeled>
            </div>
            <p className={muted}>Activity filters use recorded events only. An untracked message has no recorded opens or clicks.</p>
            <div className={actions}>
              <Button type="submit">Save and preview</Button>
              {selected.id && <Button type="submit" formAction={root + '/delete'} formNoValidate variant="destructive" data-confirm="Delete this saved segment? Contacts and campaigns will stay intact.">Delete segment</Button>}
            </div>
          </form>
        </details>}

        <section className="space-y-3">
          <div className={actions}>
            <h2 className={heading}>{selected.name}</h2>
            <Badge>{preview.total} matching</Badge><Badge>{preview.blocked} ineligible for these updates</Badge>
            {selected.id && edit && <a download className={secondary} href={csv + '?id=' + selected.id}>Export segment</a>}
          </div>
          <p className={muted}>Showing up to 25 matches. Campaign review also checks the email template’s topic.</p>
          <DataTable label="Matching contacts" data={preview.sample} empty="No matching contacts." columns={[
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
            <Labeled id="csv-file" label="Contacts file"><Input type="file" id="csv-file" name="file" accept=".csv,text/csv" required /></Labeled>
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
  const [rows, templates] = await Promise.all([listCampaigns(c.env, p.id, page), listTemplates(c.env, p.id)]);
  const updates = templates.filter(t => t.stream === 'updates' && t.variant_list);
  return DetailPage(c, productNav(p, 'campaigns'), {
    title: 'Campaigns',
    metadata: 'Send a one-time update or compare two template variants.',
    actions: <a href={projectPath(p.slug, 'segments')} className={secondary}>Manage segments</a>,
    children: (
      <>
        {canEdit(c) && (updates.length ? (
          <form method="get" action={root + '/new'} className="grid items-end gap-3 p-4 sm:grid-cols-[minmax(0,20rem)_auto] sm:justify-start sm:px-6">
            <Choices id="template" label="Updates template" options={updates.map(t => [t.key, t.name + ' · ' + (t.topic || 'All updates')])} />
            <Button type="submit">New campaign</Button>
          </form>
        ) : <p className={muted}>To start, <a className={link} href={projectPath(p.slug, 'templates')}>create an updates template</a> with at least one version.</p>)}
        <DataTable label="Campaigns" data={rows.slice(0, 25)} empty="No campaigns yet." columns={[
          { header: 'Campaign', id: 'name', cell: ({ row }) => <a className={link} href={root + '/' + row.original.id}>{row.original.name}</a> },
          { header: 'Audience', accessorKey: 'segment_name' },
          { header: 'Status', id: 'status', cell: ({ row }) => <Badge>{row.original.status}</Badge> },
          { header: 'Scheduled', id: 'time', cell: ({ row }) => row.original.scheduled_at ? utc(row.original.scheduled_at) : '—' },
          { header: 'Sent', accessorKey: 'sent' },
        ]} />
        <Pager url={root} page={page} more={rows.length > 25} />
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
  const options: [string, string][] = names.map(name => [name, name + ' · ' + variants.filter(v => v.variant === name).map(v => v.locale).join(', ')]);
  return DetailPage(c, productNav(p, 'campaigns'), {
    title: 'New campaign',
    back: { href: root, label: 'Back to campaigns' },
    metadata: <><Badge>{template.name}</Badge><span>{template.topic || 'All updates'}</span></>,
    children: (
      <form method="post" action={root} className="space-y-5">
        <input type="hidden" name="nonce" value={newId('draft')} />
        <input type="hidden" name="template" value={template.key} />
        <div className={grid}>
          <Labeled id="name" label="Campaign name"><Input id="name" name="name" required maxLength={100} placeholder="Monthly product news" /></Labeled>
          <Choices id="segment" label="Audience" options={segments.map(s => [s.id, s.name])} empty="All contacts" />
          <Choices id="goal" label="Conversion event" options={goals.map(e => [e.name, e.name])} empty="No goal" />
          <Choices id="a" label="Version A" options={options} value={names.includes('default') ? 'default' : names[0]} />
          <Choices id="b" label="Version B" options={options} empty="No split test" />
          {template.topic && <Choices id="consent" label="Topic consent" value="explicit"
            options={[['explicit', 'Only explicit opt-ins'], ['preferences', 'Include the topic default']]} />}
        </div>
        <p className={muted}>{template.topic
          ? 'Explicit opt-ins require a saved subscription to this topic. Including the topic default can reach more contacts. Topic-only signups always need an explicit subscription.'
          : 'This template has no topic. Topic-only signups are excluded.'}</p>
        <p className={muted}>Choose a second variant for a random 50/50 split. Each contact receives one version in the closest available language.</p>
        <FieldLabel className={actions}><Checkbox name="track" value="1" /> Track opens and link clicks in HTML email</FieldLabel>
        <p className={muted}>Enable tracking only when you have permission. The review step saves a copy of the selected versions and matching recipients. No email goes out until you schedule it.</p>
        <Button type="submit" disabled={!names.length}>Review recipients</Button>
      </form>
    ),
  });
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
  const [results, recipients] = await Promise.all([
    campaignMetrics(c.env, campaign), campaignRecipients(c.env, campaign, page),
  ]);
  const eligible = results.reduce((sum, r) => sum + r.eligible, 0);
  const excluded = results.reduce((sum, r) => sum + r.excluded, 0);
  const draft = campaign.status === 'draft';
  const cancellable = draft || ['scheduled','running'].includes(campaign.status);
  const url = root + '/' + campaign.id;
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
          <Badge variant="success">{eligible} eligible at review</Badge>
          <Badge>{excluded} excluded</Badge>
          {template.topic && <Badge>{explicit ? 'Explicit opt-ins only' : 'Topic default included'}</Badge>}
          {campaign.variant_b && <Badge>Random 50/50 split</Badge>}
          <Badge>Tracking {campaign.track ? 'on' : 'off'}</Badge>
          {campaign.goal && <Badge>Goal · {campaign.goal}</Badge>}
        </div>
        <details className="border-y py-4" open={draft}>
          <summary className="cursor-pointer text-sm font-medium">{template.name} · {template.topic || 'All updates'}</summary>
          <div className="mt-4 grid min-w-0 gap-4 md:grid-cols-2">
            {variants.map(v => (
              <div key={v.id} className="min-w-0 space-y-2">
                <Badge>{v.variant} · {v.locale}</Badge>
                <h3 className="text-sm font-medium wrap-anywhere">{v.subject}</h3>
                <p className="max-h-48 overflow-auto text-sm whitespace-pre-wrap text-muted-foreground wrap-anywhere">{v.text || htmlToText(v.html || '')}</p>
              </div>
            ))}
          </div>
        </details>
        {draft && canEdit(c) && (enough ? (
          <section className="space-y-3">
            <h2 className={heading}>Schedule delivery</h2>
            <p className={muted}>Only the recipients reviewed here can be sent this campaign. Mailroom rechecks the segment, address, opt-outs and suppressions at send time. All projects share up to {BATCH_SIZE} sends per minute.</p>
            <form method="post" action={url + '/schedule'} className="space-y-3">
              <div className="max-w-sm">
                <Labeled id="when" label="Start time in UTC (optional)"><Input id="when" name="when" type="datetime-local" /></Labeled>
              </div>
              <p className={muted}>Leave blank to start on the next minute tick. Current time is {utc(now())}.</p>
              <FieldLabel className={actions}><Checkbox name="confirm" required value="1" /> I reviewed the email and confirmed these recipients agreed to receive it.</FieldLabel>
              <Button type="submit">Schedule campaign</Button>
            </form>
          </section>
        ) : <p className={muted}>This campaign needs at least {campaign.variant_b ? 'two eligible contacts' : 'one eligible contact'}. Create a new draft after adjusting the audience.</p>)}
        {!draft && <Results rows={results} c={campaign} />}
        <section className="space-y-3">
          <h2 className={heading}>Recipients</h2>
          <DataTable label="Recipients" data={recipients.slice(0, 25)} empty="No matching contacts." columns={[
            { header: 'Email', id: 'email', cell: ({ row }) => <a className={link} href={contactPath(p.slug, row.original.contact_id)}>{row.original.email}</a> },
            { header: 'Version', id: 'variant', cell: ({ row }) => row.original.status === 'excluded' ? '—' : row.original.variant },
            { header: 'Status', id: 'status', cell: ({ row }) => <Badge>{row.original.delivery || row.original.status}</Badge> },
            { header: 'Details', id: 'reason', cell: ({ row }) => row.original.reason || '—' },
          ]} />
          <Pager url={url} page={page} more={recipients.length > 25} />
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
    await c.env.DB.prepare('DELETE FROM audience_segments WHERE product_id=? AND id=?').bind(p.id, str(id)).run();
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
  dash.post(campaigns, async c => {
    const p = await project(c);
    const root = projectPath(p.slug, 'campaigns');
    const f = await form(c);
    return action(c, root, async () => {
      if (typeof f.segment !== 'string') throw new HttpError(400, 'Choose an audience.');
      const { id, created } = await createCampaign(c.env, p, {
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
