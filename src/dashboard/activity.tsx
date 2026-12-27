import { ArrowRight, ArrowUpRight, Download, Globe2, Inbox, Mail } from 'lucide-react';
import { cn } from 'cn';
import { keepPreviousData, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { ActivityData, Period } from './activity-data';
import { StatusPill, ago } from './feedback';
import { projectPath, WorkspaceAvatar, type Workspace } from './shell';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { buttonVariants } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

export type ProjectSummary = Workspace & { verified: number; identities: number; checklist?: { check: string; ok: boolean }[] };
export type ActivityProps = { restricted?: boolean; initial: ActivityData; projects: ProjectSummary[]; workspace?: Workspace };
const number = new Intl.NumberFormat('en');
const shortDay = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' });
const dateLabel = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const verified = (project: ProjectSummary) => project.identities > 0 && project.verified === project.identities;

export function ActivityPanel(props: ActivityProps) {
  const [queryClient] = useState(() => new QueryClient());
  return <QueryClientProvider client={queryClient}><ActivityContent {...props} /></QueryClientProvider>;
}

function ActivityContent({ initial, projects, workspace, restricted }: ActivityProps) {
  const [period, setPeriod] = useState(initial.period);
  const { data = initial, isPlaceholderData, isError } = useQuery({
    queryKey: ['activity', workspace?.slug, period],
    staleTime: 30_000,
    retry: false,
    initialData: period === initial.period ? initial : undefined,
    initialDataUpdatedAt: initial.updatedAt,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ days: String(period) });
      if (workspace) params.set('project', workspace.slug);
      const response = await fetch('/dashboard/activity?' + params, { signal, redirect: 'error' });
      if (!response.ok) throw new Error('Could not load delivery activity');
      return await response.json() as ActivityData;
    },
  });
  return (
    <>
      <ActivityHeader activity={data} workspace={workspace} projects={projects} restricted={restricted} period={period} onPeriodChange={setPeriod} />
      {isError && <Alert className="mb-4 border-destructive/20 bg-destructive/5 text-destructive">Could not refresh activity. The panel shows the last available results.</Alert>}
      <div aria-busy={isPlaceholderData}>
        <DeliveryActivity activity={data} projects={projects} workspace={workspace} />
      </div>
    </>
  );
}

const dateHeading = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function ActivityHeader({ workspace, activity, projects, restricted, period, onPeriodChange }: Omit<ActivityProps, 'initial'> & {
  activity: ActivityData; period: Period; onPeriodChange: (period: Period) => void;
}) {
  const path = workspace ? projectPath(workspace.slug) : '/';
  const demo = projects.some(project => project.domain.endsWith('.example'));
  const ready = projects.filter(verified).length;
  const summary = workspace
    ? `Sending activity for ${workspace.domain} over the last ${activity.period} days.`
    : !projects.length ? 'Create a project to start sending email.'
    : `${ready} of ${projects.length} ${projects.length === 1 ? 'project has' : 'projects have'} verified sending domains.`;
  const csv = ['Date (UTC),Auth,Updates,Replies,Total', ...activity.days.map(({ date, auth, updates, reply }) =>
    [new Date(date).toISOString().slice(0, 10), auth, updates, reply, auth + updates + reply].join(','))].join('\r\n');
  return (
    <header className="activity-header flex flex-wrap items-end justify-between gap-3 border-b px-4 py-5 sm:px-6">
      <div>
        <p className="mb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{dateHeading.format(activity.updatedAt)} · UTC</p>
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="page-heading">{workspace?.name ?? 'Overview'}</h1>
          {demo && <Badge>Sample data</Badge>}
        </div>
        <p className="mt-1 text-[13px] text-muted-foreground">{summary}</p>
      </div>
      <div className="flex items-center gap-2">
        <nav className="flex divide-x overflow-hidden rounded-md border bg-background" aria-label="Activity period">
          {([7, 30] as const).map(days => (
            <a key={days} href={days === 7 ? path : `${path}?days=30`} aria-current={period === days ? 'true' : undefined}
              onClick={event => {
                if (restricted || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onPeriodChange(days);
              }}
              className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }),
                'h-7 rounded-none px-3 text-xs focus-visible:ring-inset', period === days ? 'bg-accent' : 'text-muted-foreground')}>
              {days} days
            </a>
          ))}
        </nav>
        <a className={buttonVariants({ variant: 'outline', size: 'sm', className: 'h-[30px] rounded-md bg-background' })}
          download={`mailroom-${workspace?.slug ?? 'all'}-${activity.period}d.csv`}
          href={'data:text/csv;charset=utf-8,' + encodeURIComponent(csv)}
          aria-label="Export daily email volume as CSV"><Download /> Export</a>
      </div>
    </header>
  );
}

function DeliveryActivity({ activity, projects, workspace }: { activity: ActivityData; projects: ProjectSummary[]; workspace?: Workspace }) {
  const metrics = [
    { title: 'Emails sent', value: number.format(activity.sent), note: 'Accepted by Amazon SES' },
    { title: 'Delivered', value: number.format(activity.delivered), note: 'Confirmed by recipient servers' },
    { title: 'Delivery rate', value: activity.deliveryRate === null ? '—' : percent.format(activity.deliveryRate), note: 'Of reported outcomes' },
    { title: 'Bounces', value: number.format(activity.bounced), note: activity.complained === 1 ? '1 complaint' : number.format(activity.complained) + ' complaints' },
  ];
  return (
    <>
      <dl className="grid grid-cols-2 border-b @min-[49rem]/detail:grid-cols-4">
        {metrics.map(({ title, value, note }) => (
          <div key={title} className="border-r px-4 py-4 last:border-r-0 sm:px-6 @max-[49rem]/detail:even:border-r-0 @max-[49rem]/detail:[&:nth-child(-n+2)]:border-b">
            <dt className="text-[13px] text-muted-foreground">{title}</dt>
            <dd className="mt-1 text-2xl leading-tight font-medium tracking-tight tabular-nums">{value}</dd>
            <dd className="mt-1 text-xs text-muted-foreground">{note}</dd>
          </div>
        ))}
      </dl>
      <div className="grid grid-cols-1 border-b @min-[49rem]/detail:grid-cols-[minmax(0,1.8fr)_minmax(19rem,1fr)]">
        <Volume activity={activity} />
        {workspace ? <ProjectLinks workspace={workspace} project={projects[0]} /> : <ProjectList projects={projects} />}
      </div>
      <Recent activity={activity} workspace={workspace} />
    </>
  );
}

const panel = 'rounded-none border-0 p-0';
const panelHeader = 'flex min-h-13 flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-6';
const panelTitle = 'mb-0 text-sm font-medium tracking-normal';

function Volume({ activity }: { activity: ActivityData }) {
  const [selected, setSelected] = useState<number>();
  const dayButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const max = Math.max(0, ...activity.days.map(day => day.auth + day.updates + day.reply));
  const hasReplies = activity.days.some(day => day.reply > 0);
  const interval = Math.max(1, Math.ceil(max / 4));
  const streams = [
    { key: 'auth', title: 'Auth', color: 'text-chart-1' },
    { key: 'updates', title: 'Updates', color: 'text-chart-2' },
    { key: 'reply', title: 'Replies', color: 'text-amber-600' },
  ] as const;
  const visible = hasReplies ? streams : streams.slice(0, 2);
  const week = activity.period === 7;
  return (
    <Card className={cn(panel, 'border-b @min-[49rem]/detail:border-r @min-[49rem]/detail:border-b-0')}>
      <div className={panelHeader}>
        <div className="flex items-center gap-2">
          <CardTitle className={panelTitle}>Email volume</CardTitle>
          <span className="text-[11px] text-muted-foreground uppercase">{number.format(activity.sent)} sent</span>
        </div>
        <div className="flex gap-3 text-xs text-muted-foreground">
          {visible.map(stream => <span key={stream.key} className="flex items-center gap-1.5">
            <span className={cn('size-2 rounded-[2px] bg-current', stream.color)} />{stream.title}
          </span>)}
        </div>
      </div>
      <div className="grid grid-cols-[auto_1fr] gap-x-2.5 px-4 pt-8 pb-5 sm:px-6" aria-label={`Email volume for the last ${activity.period} days`}>
        <div className="-my-2 flex flex-col justify-between text-right text-[11px] leading-4 text-muted-foreground tabular-nums" aria-hidden="true">
          {[4, 3, 2, 1, 0].map(i => <span key={i}>{number.format(interval * i)}</span>)}
        </div>
        <div className="relative h-48 min-w-0 border-b @min-[49rem]/detail:h-56">
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
            {[4, 3, 2, 1, 0].map(i => <span className="border-t border-dashed" key={i} />)}
          </div>
          <ul className={cn('relative grid h-full', week ? '[--spacing-x:5px]' : '[--spacing-x:4px]')}
            aria-label="Daily totals. Use left and right arrows to change day."
            style={{ gridTemplateColumns: `repeat(${activity.period}, minmax(0,1fr))` }}
            onPointerLeave={() => setSelected(undefined)}>
            {activity.days.map((day, i) => {
              const total = day.auth + day.updates + day.reply;
              return (
                <li key={day.date} className="relative h-full">
                  <button type="button" ref={element => { dayButtons.current[i] = element; }} tabIndex={i === 0 && max ? 0 : -1}
                    className="flex size-full items-end justify-center rounded-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`${dateLabel.format(day.date)} UTC, ${total} sent, Auth ${day.auth}, Updates ${day.updates}, Replies ${day.reply}`}
                    onPointerEnter={() => setSelected(day.date)} onFocus={() => setSelected(day.date)}
                    onClick={() => setSelected(day.date)} onBlur={() => setSelected(undefined)}
                    onKeyDown={e => {
                      if (e.key === 'Escape') setSelected(undefined);
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      e.preventDefault();
                      const next = dayButtons.current[i + (e.key === 'ArrowLeft' ? -1 : 1)];
                      if (next && 'focus' in next && typeof next.focus === 'function') next.focus();
                    }}>
                    <span aria-hidden="true" className={cn('flex flex-col-reverse', week ? 'w-[67%] max-w-16' : 'w-[72%]')}
                      style={{ height: `${total / (interval * 4) * 100}%` }}>
                      {visible.map(({ key, color }) => day[key] > 0 && (
                        <span key={key} className={cn('volume-bar basis-0', color)} style={{ flexGrow: day[key] }} />
                      ))}
                    </span>
                  </button>
                  {day.date === selected && (
                    <div aria-hidden="true" className={cn('pointer-events-none absolute top-0 z-10 w-32 rounded-lg border bg-background px-3 py-2 text-xs tabular-nums',
                      i < activity.period / 2 ? 'left-0' : 'right-0')}>
                      <p className="mb-1 flex justify-between font-semibold">{dateLabel.format(day.date)}<span>{number.format(total)}</span></p>
                      {visible.map(({ key, title }) => <p key={key} className="flex justify-between leading-5 text-muted-foreground">{title}<span>{number.format(day[key])}</span></p>)}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {!max && <div className="pointer-events-none absolute inset-0 grid place-items-center"><span className="rounded-md border bg-background px-2.5 py-1 text-xs text-muted-foreground">No send activity</span></div>}
        </div>
        <div className="col-start-2 mt-2 flex justify-between text-[11px] text-muted-foreground" aria-hidden="true">
          {activity.days.filter((_, i) => week || [0, 7, 14, 21, 29].includes(i)).map(item => (
            <span key={item.date} className={week ? 'flex-1 text-center' : ''}>{week ? shortDay.format(item.date) : dateLabel.format(item.date)}</span>
          ))}
        </div>
      </div>
    </Card>
  );
}

function ProjectList({ projects }: { projects: ProjectSummary[] }) {
  const known = projects.length > 0;
  const pending = projects.find(project => !verified(project));
  return (
    <Card className={cn(panel, 'flex flex-col')}>
      <div className={panelHeader}>
        <CardTitle className={panelTitle}>Projects <span className="ml-1 text-xs text-muted-foreground">{projects.length}</span></CardTitle>
        <span className="text-xs text-muted-foreground">Sending domains</span>
      </div>
      <div className="max-h-60 divide-y overflow-y-auto">
        {projects.map((project) => (
          <a key={project.slug} href={projectPath(project.slug)} className="flex min-h-[76px] items-center gap-2.5 px-4 py-3 hover:bg-muted/70 focus-visible:bg-muted sm:px-6">
            <WorkspaceAvatar workspace={project} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium leading-tight">{project.name}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{project.domain}</span>
            </span>
            {verified(project) ? (
              <Badge variant="success">Verified</Badge>
            ) : <Badge variant="warning">{project.verified ? `${project.verified}/${project.identities} verified` : 'Needs setup'}</Badge>}
            <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground hidden xl:block" aria-hidden="true" />
          </a>
        ))}
        {!known && <p className="px-5 py-6 text-sm text-muted-foreground">Create a project to connect your first sending domain.</p>}
      </div>
      <div className="mt-auto border-t px-4 py-3 sm:px-6">
        <a className={cn(buttonVariants({ variant: 'link' }), 'h-auto max-w-full px-0 text-[13px]')}
          href={pending ? projectPath(pending.slug, 'domains') : '/?view=new'}>
          <span className="truncate">{pending ? 'Review ' + pending.name + ' domains' : 'Add project'}</span>
          <ArrowRight className="size-3.5" />
        </a>
      </div>
    </Card>
  );
}

function ProjectLinks({ workspace, project }: { workspace: Workspace; project?: ProjectSummary }) {
  const checks = project?.checklist ?? [];
  const pending = checks.filter((item) => !item.ok);
  return (
    <Card className={cn(panel, 'flex flex-col divide-y')}>
      <div className={panelHeader}>
        <CardTitle className={panelTitle}>Project setup</CardTitle>
        {checks.length > 0 && <Badge variant={pending.length ? 'warning' : 'success'}>
          {pending.length ? `${checks.length - pending.length} of ${checks.length} complete` : 'Ready'}
        </Badge>}
      </div>
      <div className="px-4 py-4 sm:px-6">
        {checks.length > 0 && <div className="mb-3 flex gap-1" aria-hidden="true">
          {checks.map(item => <span key={item.check} className={cn('h-1 flex-1 rounded-full', item.ok ? 'bg-chart-2' : 'bg-accent')} />)}
        </div>}
        <a className="block text-[13px] hover:underline" href={projectPath(workspace.slug, 'domains') + '#checklist'}>
          {pending[0] ? 'Next check · ' + pending[0].check : 'View sending checklist'} →
        </a>
      </div>
      <a href={projectPath(workspace.slug, 'domains')} className="flex flex-1 items-center gap-3 px-4 py-4 hover:bg-muted sm:px-6">
        <Globe2 className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex-1"><span className="block font-medium">Sending domains</span><span className="block text-xs text-muted-foreground">{project?.verified ?? 0} of {project?.identities || 2} verified</span></div>
        <ArrowRight className="size-3.5 text-muted-foreground" />
      </a>
      <a href={projectPath(workspace.slug, 'settings')} className="flex flex-1 items-center gap-3 px-4 py-4 hover:bg-muted sm:px-6">
        <Mail className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex-1"><span className="block font-medium">Sender settings and API keys</span><span className="block text-xs text-muted-foreground">Connect your app to Mailroom</span></div>
        <ArrowRight className="size-3.5 text-muted-foreground" />
      </a>
    </Card>
  );
}

function Recent({ activity, workspace }: { activity: ActivityData; workspace?: Workspace }) {
  return (
    <Card className={panel}>
      <div className={panelHeader}>
        <CardTitle className={panelTitle}>Recent deliveries</CardTitle>
        {workspace && <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={projectPath(workspace.slug, 'messages')}>View logs <ArrowRight /></a>}
      </div>
      {activity.recent.length ? (
        <Table className="text-[13px] [&_td]:py-2.5 [&_th]:h-9 @max-[42rem]/detail:table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead>Message</TableHead>
              {!workspace && <TableHead className="hidden @min-[42rem]/detail:table-cell">Project</TableHead>}
              <TableHead className="hidden @min-[42rem]/detail:table-cell">Stream</TableHead>
              <TableHead className="@max-[42rem]/detail:w-32 @max-[42rem]/detail:text-right">Status</TableHead>
              <TableHead className="hidden text-right @min-[42rem]/detail:table-cell">Time</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {activity.recent.map((message) => (
              <TableRow key={message.id}>
                <TableCell className="@min-[42rem]/detail:max-w-[30cqw]">
                  <span className="block truncate font-medium">{message.subject || message.template_key || 'Untitled email'}</span>
                  <span className="block truncate text-xs text-muted-foreground">{message.to_email}</span>
                  <a className="block truncate text-xs hover:underline @min-[42rem]/detail:hidden" href={projectPath(message.product_slug, 'messages')}>
                    {!workspace && message.product_name + ' · '}{message.stream}
                  </a>
                </TableCell>
                {!workspace && <TableCell className="hidden max-w-[18cqw] truncate @min-[42rem]/detail:table-cell"><a className="font-medium underline-offset-4 hover:underline" href={projectPath(message.product_slug, 'messages')}>{message.product_name}</a></TableCell>}
                <TableCell className="hidden @min-[42rem]/detail:table-cell"><Badge variant={message.stream === 'auth' ? 'brand' : 'secondary'}>{message.stream === 'auth' ? 'Auth' : message.stream === 'reply' ? 'Reply' : 'Updates'}</Badge></TableCell>
                <TableCell className="@max-[42rem]/detail:text-right">
                  <StatusPill status={message.status} />
                  <time className="mt-1 block text-xs text-muted-foreground @min-[42rem]/detail:hidden" dateTime={new Date(message.created_at).toISOString()}>{ago(message.created_at, activity.updatedAt)}</time>
                </TableCell>
                <TableCell className="hidden text-right text-xs text-muted-foreground @min-[42rem]/detail:table-cell"><time dateTime={new Date(message.created_at).toISOString()}>{ago(message.created_at, activity.updatedAt)}</time></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <div className="flex flex-col items-center gap-1.5 border-t px-4 py-8 text-center">
          <span className="mb-1 grid size-9 place-items-center rounded-lg border bg-muted text-muted-foreground"><Inbox className="size-4" /></span>
          <p className="font-medium">No messages in this period</p>
          <p className="text-xs text-muted-foreground">Mailroom will list sends and delivery updates here.</p>
        </div>
      )}
    </Card>
  );
}
