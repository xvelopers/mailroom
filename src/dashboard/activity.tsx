import { ArrowDownToLine, ArrowRight, ArrowUpRight, CalendarDays, CheckCheck, CircleAlert, Globe2, Inbox, Mail, Send } from 'lucide-react';
import { cn } from 'cn';
import { keepPreviousData, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ActivityData, Period } from './activity-data';
import { StatusPill, ago } from './feedback';
import { projectPath, type Workspace } from './shell';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { buttonVariants } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

export type ProjectSummary = Workspace & { verified: number; identities: number; checklist?: { check: string; ok: boolean }[] };
export type ActivityProps = { initial: ActivityData; projects: ProjectSummary[]; workspace?: Workspace };
const number = new Intl.NumberFormat('en');
const shortDay = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' });
const dateLabel = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });

export function ActivityPanel(props: ActivityProps) {
  const [queryClient] = useState(() => new QueryClient());
  return <QueryClientProvider client={queryClient}><ActivityContent {...props} /></QueryClientProvider>;
}

function ActivityContent({ initial, projects, workspace }: ActivityProps) {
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
      <ActivityHeader workspace={workspace} period={period} demo={projects.some((project) => project.domain.endsWith('.example'))} onPeriodChange={setPeriod} />
      {isError && <Alert className="mb-4 border-destructive/20 bg-destructive/5 text-destructive">Could not refresh activity. The panel shows the last available results.</Alert>}
      <div aria-busy={isPlaceholderData}>
        <DeliveryActivity activity={data} projects={projects} workspace={workspace} />
      </div>
    </>
  );
}

function ActivityHeader({ workspace, period, demo, onPeriodChange }: { workspace?: Workspace; period: Period; demo: boolean; onPeriodChange: (period: Period) => void }) {
  const path = workspace ? projectPath(workspace.slug) : '/';
  return (
    <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
      <div>
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="page-heading">{workspace?.name ?? 'Overview'}</h1>
          {demo && <Badge>Sample data</Badge>}
        </div>
        <p className="mt-1.5 text-muted-foreground">{workspace ? `Sending activity for ${workspace.domain}.` : 'Monitor email delivery across your projects.'}</p>
      </div>
      <div className="flex items-center gap-2">
        <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
        <nav className="flex items-center gap-0.5 rounded-lg bg-muted p-1" aria-label="Activity period">
          {([7, 30] as const).map((days) => (
            <a key={days} href={days === 7 ? path : `${path}?days=30`} aria-current={period === days ? 'true' : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onPeriodChange(days);
              }}
              className={cn(buttonVariants({ variant: period === days ? 'outline' : 'ghost', size: 'sm' }),
                'h-7 rounded-md text-xs', period !== days && 'text-muted-foreground')}>
              {days} days
            </a>
          ))}
        </nav>
      </div>
    </header>
  );
}

function DeliveryActivity({ activity, projects, workspace }: { activity: ActivityData; projects: ProjectSummary[]; workspace?: Workspace }) {
  const metrics = [
    { title: 'Emails sent', value: number.format(activity.sent), note: 'Accepted by Amazon SES', icon: Send },
    { title: 'Delivered', value: number.format(activity.delivered), note: 'Confirmed by recipient servers', icon: CheckCheck },
    { title: 'Delivery rate', value: activity.deliveryRate === null ? '—' : percent.format(activity.deliveryRate), note: 'Of reported delivery outcomes', icon: ArrowDownToLine },
    { title: 'Bounces', value: number.format(activity.bounced), note: 'Reported by recipient servers', icon: CircleAlert },
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 @min-[49rem]/detail:grid-cols-4">
        {metrics.map(({ title, value, note, icon: Icon }) => (
          <Card key={title} className="p-3.5 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] leading-tight font-medium text-foreground sm:text-sm">{title}</span>
              <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden="true" />
            </div>
            <p className="mt-3 text-2xl leading-tight font-semibold tracking-tight tabular-nums sm:text-3xl">{value}</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{note}</p>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 @min-[49rem]/detail:grid-cols-[minmax(0,1.8fr)_minmax(20rem,1fr)]">
        <Volume activity={activity} />
        {workspace ? <ProjectLinks workspace={workspace} project={projects[0]} /> : <ProjectList projects={projects} />}
      </div>
      <Recent activity={activity} workspace={workspace} />
    </div>
  );
}

function Volume({ activity }: { activity: ActivityData }) {
  const max = Math.max(0, ...activity.days.map((d) => d.auth + d.updates + d.reply));
  const hasReplies = activity.days.some((d) => d.reply > 0);
  const interval = Math.max(1, Math.ceil(max / 4));
  const ceiling = interval * 4;
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle className="mb-0">Email volume</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">Daily sends in UTC</p>
        </div>
        <div className="flex gap-3 pt-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-chart-1" /> Auth</span>
          <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-chart-2" /> Updates</span>
          {hasReplies && <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-success" /> Replies</span>}
        </div>
      </div>
      <div className="mt-6 grid grid-cols-[auto_1fr] gap-x-2.5" aria-label={`Email volume for the last ${activity.period} days`}>
        <div className="relative -top-2 row-start-1 flex h-[11rem] flex-col justify-between text-right text-[11px] leading-4 text-muted-foreground tabular-nums" aria-hidden="true">
          {[4, 3, 2, 1, 0].map((i) => <span key={i}>{number.format(interval * i)}</span>)}
        </div>
        <div className="relative h-[10.25rem] min-w-0 border-b">
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
            {[4, 3, 2, 1, 0].map((i) => <span className="border-t border-dashed border-border" key={i} />)}
          </div>
          <ul className="relative grid h-full px-0.5" style={{ gridTemplateColumns: `repeat(${activity.period}, minmax(0,1fr))` }}>
            {activity.days.map((day) => (
              <li key={day.date} className="group relative flex h-full items-end justify-center">
                <span className="sr-only">{dateLabel.format(day.date)}, Auth {day.auth}, Updates {day.updates}, Replies {day.reply}</span>
                <span aria-hidden="true" title={`${dateLabel.format(day.date)} · Auth ${day.auth} · Updates ${day.updates} · Replies ${day.reply}`}
                  className={cn('flex flex-col-reverse justify-end overflow-hidden rounded-t-md transition-opacity group-hover:opacity-80', activity.period === 7 ? 'w-[58%] max-w-12' : 'w-[70%] rounded-t-sm')}
                  style={{ height: `${(day.auth + day.updates + day.reply) / ceiling * 100}%` }}>
                  <span className="basis-0 bg-chart-1" style={{ flexGrow: day.auth }} />
                  <span className="basis-0 bg-chart-2" style={{ flexGrow: day.updates }} />
                  {hasReplies && <span className="basis-0 bg-success" style={{ flexGrow: day.reply }} />}
                </span>
              </li>
            ))}
          </ul>
          {!max && <div className="pointer-events-none absolute inset-0 grid place-items-center"><span className="rounded-md border bg-background px-2.5 py-1 text-xs text-muted-foreground">No send activity</span></div>}
        </div>
        <div className="col-start-2 mt-1 flex justify-around text-[11px] text-muted-foreground" aria-hidden="true">
          {activity.days.filter((_, i) => activity.period === 7 || [0, 7, 14, 21, 29].includes(i)).map((item) => (
            <span key={item.date}>{activity.period === 7 ? shortDay.format(item.date) : dateLabel.format(item.date)}</span>
          ))}
        </div>
      </div>
    </Card>
  );
}

function ProjectList({ projects }: { projects: ProjectSummary[] }) {
  const known = projects.length > 0;
  return (
    <Card className="flex flex-col overflow-hidden p-0">
      <div className="flex items-start gap-2 px-4 pt-4 pb-3.5 sm:px-5 sm:pt-5">
        <div className="min-w-0 flex-1">
          <CardTitle className="mb-0">Projects</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">Sending domain status</p>
        </div>
        {known && <Badge>{projects.length}</Badge>}
      </div>
      <div className="max-h-48 overflow-y-auto">
        {projects.map((project) => (
          <a key={project.slug} href={projectPath(project.slug)} className="flex items-center gap-2.5 border-t px-4 py-2.5 hover:bg-muted/70 focus-visible:bg-muted sm:px-5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-muted/60 text-xs font-semibold">{project.name.slice(0, 1).toUpperCase()}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium leading-tight">{project.name}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{project.domain}</span>
            </span>
            {project.identities > 0 && project.verified === project.identities ? (
              <Badge variant="success">Verified</Badge>
            ) : <Badge variant="warning">{project.verified ? `${project.verified}/${project.identities} verified` : 'Needs setup'}</Badge>}
            <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground hidden xl:block" aria-hidden="true" />
          </a>
        ))}
        {!known && <p className="px-5 py-6 text-sm text-muted-foreground">Create a project to connect your first sending domain.</p>}
      </div>
      <div className="mt-auto border-t px-4 py-2.5 sm:px-5">
        <a className={cn(buttonVariants({ variant: 'link' }), 'h-auto px-0')} href="/?view=new">Add project <ArrowRight className="size-3.5" /></a>
      </div>
    </Card>
  );
}

function ProjectLinks({ workspace, project }: { workspace: Workspace; project?: ProjectSummary }) {
  const checks = project?.checklist ?? [];
  const pending = checks.filter((item) => !item.ok);
  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-5">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="mb-0">Project setup</CardTitle>
          {checks.length > 0 && <Badge variant={pending.length ? 'warning' : 'success'}>
            {pending.length ? `${checks.length - pending.length} of ${checks.length} complete` : 'Ready'}
          </Badge>}
        </div>
        <a className="mt-2 block text-xs text-muted-foreground hover:underline" href={projectPath(workspace.slug, 'domains') + '#checklist'}>
          {pending[0] ? 'Next check · ' + pending[0].check : 'View sending checklist'} →
        </a>
      </div>
      <a href={projectPath(workspace.slug, 'domains')} className="flex items-center gap-2.5 rounded-lg border px-3 py-2.5 hover:bg-muted">
        <Globe2 className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex-1"><span className="block font-medium">Sending domains</span><span className="block text-xs text-muted-foreground">{project?.verified ?? 0} of {project?.identities || 2} verified</span></div>
        <ArrowRight className="size-3.5 text-muted-foreground" />
      </a>
      <a href={projectPath(workspace.slug, 'settings')} className="flex items-center gap-2.5 rounded-lg border px-3 py-2.5 hover:bg-muted">
        <Mail className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex-1"><span className="block font-medium">Sender settings and API keys</span><span className="block text-xs text-muted-foreground">Connect your app to Mailroom</span></div>
        <ArrowRight className="size-3.5 text-muted-foreground" />
      </a>
    </Card>
  );
}

function Recent({ activity, workspace }: { activity: ActivityData; workspace?: Workspace }) {
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-5">
        <div>
          <CardTitle className="mb-0">Recent deliveries</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">Latest message attempts and their current status</p>
        </div>
        {workspace && <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={projectPath(workspace.slug, 'messages')}>View logs <ArrowRight /></a>}
      </div>
      {activity.recent.length ? (
        <Table>
          <TableHeader>
            <TableRow><TableHead>Message</TableHead>{!workspace && <TableHead>Project</TableHead>}<TableHead>Stream</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Time</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {activity.recent.map((message) => (
              <TableRow key={message.id}>
                <TableCell><span className="block max-w-[min(24rem,65vw)] truncate font-medium">{message.subject || message.template_key || 'Untitled email'}</span><span className="text-xs text-muted-foreground">{message.to_email}</span></TableCell>
                {!workspace && <TableCell><a className="font-medium underline-offset-4 hover:underline" href={projectPath(message.product_slug, 'messages')}>{message.product_name}</a></TableCell>}
                <TableCell><Badge variant={message.stream === 'auth' ? 'brand' : 'secondary'}>{message.stream === 'auth' ? 'Auth' : message.stream === 'reply' ? 'Reply' : 'Updates'}</Badge></TableCell>
                <TableCell><StatusPill status={message.status} /></TableCell>
                <TableCell className="text-right text-xs text-muted-foreground"><time dateTime={new Date(message.created_at).toISOString()}>{ago(message.created_at, activity.updatedAt)}</time></TableCell>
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
