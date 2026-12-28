import { CalendarClock, History, Mail, MailOpen, SlidersHorizontal, UserRound, Workflow, Zap } from 'lucide-react';
import type { MemberRole } from '../services/access';
import { activityLimit, type ContactTimeline } from '../services/contactTimeline';
import { DetailBlock } from './detail-layout';
import { StatusPill } from './feedback';
import { messagePath } from './inbox-views';
import { projectPath } from './shell';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';

type Props = { slug: string; timeline: ContactTimeline; role?: MemberRole };
type Activity = ContactTimeline['activity'][number];
const kinds = { message: 'Outgoing', inbound: 'Inbox', event: 'Events', sequence: 'Sequences' };
const icons = { message: Mail, inbound: MailOpen, event: Zap, sequence: Workflow };
const link = 'font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-current';
export const contactPath = (slug: string, id: string) => `${projectPath(slug, 'contacts')}/${encodeURIComponent(id)}`;
export const recipientLogs = (slug: string, email: string) => `${projectPath(slug, 'messages')}?to=${encodeURIComponent(email)}`;

function Timestamp({ at }: { at: number }) {
  const iso = new Date(at).toISOString();
  return <time dateTime={iso} title={iso} className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{iso.slice(0, 10)} · {iso.slice(11, 16)} UTC</time>;
}

function ActivityContent({ item, slug, readOnly }: { item: Activity; slug: string; readOnly: boolean }) {
  switch (item.kind) {
    case 'event':
      return readOnly ? item.name : <a className={link} href={projectPath(slug, 'events')}>{item.name}</a>;
    case 'sequence':
      return (
        <>
          {readOnly ? item.name : <a className={link} href={`${projectPath(slug, 'sequences')}/${encodeURIComponent(item.key)}`}>{item.name}</a>}
          <p className="text-xs text-muted-foreground">
            Enrolled · {item.last_position} {item.last_position === 1 ? 'step' : 'steps'} processed{item.exit_reason && ` · ${item.exit_reason}`}
            {item.status === 'active' && (item.paused ? ' · Sequence paused' : item.next_run_at != null && <> · Next step <Timestamp at={item.next_run_at} /></>)}
          </p>
        </>
      );
    case 'inbound':
      return (
        <>
          <a className={link} href={messagePath(slug, item.id)}>{item.subject || '(no subject)'}</a>
          <p className="text-xs text-muted-foreground">Received at {item.to_address}</p>
        </>
      );
    case 'message':
      return (
        <>
          <a className={link} href={item.inbound_id ? messagePath(slug, item.inbound_id) : recipientLogs(slug, item.to_email)}>
            {item.subject || item.template_key || 'Outgoing email'}
          </a>
          <p className="text-xs text-muted-foreground">
            {item.stream === 'reply' ? 'Inbox reply' : item.stream}
            {item.template_key && item.stream !== 'reply' && <> · <code>{item.template_key}</code></>}
            {' · '}{item.to_email}
          </p>
          {item.updated_at - item.at >= 60_000 && <p className="text-xs text-muted-foreground">Status updated <Timestamp at={item.updated_at} /></p>}
          {item.error && <p className="text-xs text-destructive">{item.error}</p>}
        </>
      );
  }
}

export function ContactActivity({ slug, timeline, role, kind }: Props & { kind?: string }) {
  const base = contactPath(slug, timeline.contact.mailroom_id);
  const filters = Object.entries({ '': 'All', ...kinds }).filter(([value]) => !role || value !== 'inbound');
  const filter = filters.find(([value]) => value === kind)?.[0] ?? '';
  const rows = timeline.activity.filter((entry) => !filter || entry.kind === filter);
  return (
    <DetailBlock title="Activity" icon={History} help="Filter the timeline to see what the contact did and which messages followed. Filters only change this view.">
      <nav className="flex flex-wrap gap-1" aria-label="Filter activity">
        {filters.map(([value, name]) => (
          <a key={value} href={value ? `${base}?kind=${value}` : base} aria-current={value === filter ? 'page' : undefined}
            className={buttonVariants({ variant: value === filter ? 'secondary' : 'ghost', size: 'sm' })}>{name}</a>
        ))}
      </nav>
      {rows.length ? (
        <ol className="divide-y">
          {rows.map((entry) => {
            const Icon = icons[entry.kind];
            return (
              <li key={entry.kind + entry.id} className="flex gap-3 py-4">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <div className="min-w-0 flex-1 space-y-1 text-sm wrap-anywhere">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-xs font-medium text-muted-foreground">{kinds[entry.kind]}</span>
                    {'status' in entry && <StatusPill status={entry.status} />}
                    <span className="sm:ml-auto"><Timestamp at={entry.at} /></span>
                  </div>
                  <ActivityContent item={entry} slug={slug} readOnly={role === 'viewer'} />
                </div>
              </li>
            );
          })}
        </ol>
      ) : <p className="py-8 text-center text-sm text-muted-foreground">No activity to show.</p>}
      <p className="text-xs text-muted-foreground">Up to {activityLimit} recent entries per category. Status reflects the latest update.</p>
    </DetailBlock>
  );
}

export function ContactSidebar({ slug, timeline, role }: Props) {
  const { contact, preferences, suppressions } = timeline;
  const blocked = preferences.unsubscribed_all || suppressions.length > 0;
  return (
    <>
      <DetailBlock title="Contact" icon={UserRound}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm wrap-anywhere [&_dt]:text-muted-foreground">
          <dt>Email</dt><dd>{contact.email}</dd>
          <dt>User ID</dt><dd>{contact.id || '—'}</dd>
          <dt>Language</dt><dd>{contact.locale || 'Default'}</dd>
          <dt>Added</dt><dd><Timestamp at={contact.created_at} /></dd>
        </dl>
        {contact.attributes && Object.keys(contact.attributes).length > 0 && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">Attributes</summary>
            <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere">{JSON.stringify(contact.attributes, null, 2)}</pre>
          </details>
        )}
      </DetailBlock>
      <DetailBlock title="Delivery" icon={CalendarClock} help="Check delivery blocks and opt-outs here before changing a subscription. Topic changes cannot remove a block.">
        {preferences.unsubscribed_all && <Alert role="status">Unsubscribed from all updates.</Alert>}
        {suppressions.map((block) => (
          <Alert key={block.scope} role="status" className="space-y-1 border-destructive/20">
            <Badge variant="destructive">{block.scope} · {block.reason}</Badge>
            <p>{block.reason === 'bounce' ? 'All email is blocked.' : 'Updates and inbox replies are blocked.'}</p>
            <Timestamp at={block.created_at} />
          </Alert>
        ))}
        {!blocked && <p className="text-sm text-muted-foreground">No delivery blocks. Topic preferences apply to updates.</p>}
      </DetailBlock>
      <DetailBlock title="Topic preferences" icon={SlidersHorizontal} id="preferences" help="A saved preference overrides that topic’s default. Only subscribe a contact who has agreed to receive these updates.">
        {blocked && <p className="text-xs text-muted-foreground">Saved preferences cannot override a delivery block or an unsubscribe from all updates.</p>}
        {preferences.topics.length ? (
          <ul className="divide-y">
            {preferences.topics.map((topic) => (
              <li key={topic.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-32 flex-1 space-y-1 text-sm wrap-anywhere">
                  <p className="font-medium">{topic.name}</p>
                  {topic.description && <p className="text-xs text-muted-foreground">{topic.description}</p>}
                  <Badge>{topic.subscribed ? 'On' : 'Off'}{topic.updated_at === null && ' by default'}</Badge>
                </div>
                {role !== 'viewer' && <form method="post" action={contactPath(slug, contact.mailroom_id) + '/preferences'}
                  data-confirm={topic.subscribed ? undefined : `Confirm that ${contact.email} opted in to ${topic.name}.`}>
                  <input type="hidden" name="topic_id" value={topic.id} />
                  <input type="hidden" name="version" value={topic.updated_at ?? 'default'} />
                  <input type="hidden" name="subscribed" value={topic.subscribed ? '0' : '1'} />
                  <Button type="submit" variant="outline" size="sm" disabled={blocked && !topic.subscribed}
                    aria-label={`${topic.subscribed ? 'Unsubscribe from' : 'Subscribe to'} ${topic.name}`}>
                    {topic.subscribed ? 'Unsubscribe' : 'Subscribe'}
                  </Button>
                </form>}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No topics defined for this project.</p>}
      </DetailBlock>
    </>
  );
}
