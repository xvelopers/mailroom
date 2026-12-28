import type { Contact, Enrollment, EventType } from '../env';
import type { listTopics } from '../services/templates';
import { ago, StatusPill } from './feedback';
import { contactPath } from './contact-timeline';
import { projectPath } from './shell';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { DataTable } from './ui/data-table';

export type ContactRow = Contact & { updated_at: number };
export type EnrollmentRow = Pick<Enrollment, 'id' | 'status' | 'exit_reason' | 'enrolled_at' | 'next_run_at' | 'waiting_event'> & {
  email: string;
  sent_count: number;
};
type EventRow = EventType & { starts: string[]; stops: string[] };
type Topic = Awaited<ReturnType<typeof listTopics>>[number];

export function ContactsTable({ rows, slug, filtered }: { rows: ContactRow[]; slug: string; filtered: boolean }) {
  return (
    <DataTable label="Contacts" data={rows} empty={filtered ? 'No contacts match your search.' : 'No contacts yet.'} columns={[
      {
        header: 'Email', id: 'email', cell: ({ row: { original: contact } }) => (
          <a href={contactPath(slug, contact.id)} className="font-medium underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-current">{contact.email}</a>
        ),
      },
      { header: 'User ID', id: 'user-id', cell: ({ row }) => <span className="font-mono text-xs">{row.original.external_id || '—'}</span> },
      { header: 'Language', id: 'language', cell: ({ row }) => row.original.locale || '—' },
      {
        header: 'Attributes', id: 'attributes', cell: ({ row: { original: contact } }) => contact.attributes === '{}'
          ? '—' : <span className="block max-w-64 font-mono text-xs wrap-anywhere whitespace-normal">{contact.attributes}</span>,
      },
      {
        header: 'Updates', id: 'updates', cell: ({ row }) => row.original.unsubscribed_all
          ? <Badge variant="destructive">unsubscribed</Badge> : <Badge variant="success">subscribed</Badge>,
      },
      { header: 'Updated', id: 'updated', cell: ({ row }) => <span className="text-xs text-muted-foreground">{ago(row.original.updated_at)}</span> },
    ]} />
  );
}

export function EventsTable({ rows, slug }: { rows: EventRow[]; slug: string }) {
  const action = projectPath(slug, 'events');
  const sequenceBase = projectPath(slug, 'sequences');
  return (
    <DataTable label="Events" data={rows} empty="No events declared yet." columns={[
      {
        header: 'Event', id: 'event', cell: ({ row: { original: event } }) => (
          <div className="min-w-32 whitespace-normal">
            <strong className="font-mono text-xs">{event.name}</strong>
            {event.description && <div className="small muted">{event.description}</div>}
            {event.properties !== '{}' && <div className="small muted font-mono">{event.properties}</div>}
          </div>
        ),
      },
      {
        header: 'Flows', id: 'sequences', cell: ({ row: { original: { starts, stops } } }) => (
          <div className="small whitespace-normal">
            {starts.map((key) => <div key={key}>Starts <a href={`${sequenceBase}/${encodeURIComponent(key)}`}>{key}</a></div>)}
            {stops.map((key) => <div key={key}>Stops <a href={`${sequenceBase}/${encodeURIComponent(key)}`}>{key}</a></div>)}
            {!starts.length && !stops.length && <span className="muted">Attributes only</span>}
          </div>
        ),
      },
      {
        header: 'Received', id: 'received', cell: ({ row: { original: event } }) => (
          <div className="small tabular-nums">{event.received_count}<div className="muted">{ago(event.last_received_at)}</div></div>
        ),
      },
      {
        header: () => <span className="sr-only">Actions</span>, id: 'actions',
        cell: ({ row: { original: event } }) => !event.starts.length && !event.stops.length && (
          <form method="post" action={`${action}/${encodeURIComponent(event.name)}/delete`} data-confirm="Remove this event? The app will get errors if it still sends it.">
            <Button type="submit" variant="destructive" size="sm">Remove</Button>
          </form>
        ),
      },
    ]} />
  );
}

export function TopicsTable({ topics, action }: { topics: Topic[]; action: string }) {
  return (
    <DataTable label="Topics" data={topics} empty="No topics yet. Mailroom also creates a topic when a template names one." columns={[
      {
        header: 'Topic', id: 'topic', cell: ({ row: { original: topic } }) => (
          <div className="min-w-28 whitespace-normal">
            <strong className="font-medium">{topic.name}</strong>
            <div className="small muted font-mono">{topic.key}</div>
          </div>
        ),
      },
      {
        header: 'Description', id: 'description', cell: ({ row }) => (
          <span className="block max-w-80 whitespace-normal">{row.original.description || '—'}</span>
        ),
      },
      {
        header: 'Default', id: 'default', cell: ({ row }) => row.original.default_subscribed
          ? <Badge variant="success">On</Badge> : <Badge>Off</Badge>,
      },
      {
        header: () => <span className="sr-only">Actions</span>, id: 'actions', cell: ({ row: { original: topic } }) => (
          <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={`${action}?edit=${encodeURIComponent(topic.key)}#topic-form`} aria-label={`Edit ${topic.name}`}>
            Edit
          </a>
        ),
      },
    ]} />
  );
}

export function EnrollmentsTable({ rows, trigger, paused }: { rows: EnrollmentRow[]; trigger: string; paused: boolean }) {
  return (
    <DataTable label="Recent enrollments" data={rows} empty={paused
      ? 'No enrollments yet. Activate the flow to start enrolling contacts.'
      : trigger.startsWith('@') ? 'No enrollments yet. Waiting for the start trigger.'
      : `No enrollments yet. Send ${trigger} to POST /v1/events.`} columns={[
      { header: 'Email', accessorKey: 'email' },
      {
        header: 'Status', id: 'status', cell: ({ row: { original: enrollment } }) => (
          <div className="whitespace-normal">
            <StatusPill status={enrollment.status} /> {enrollment.exit_reason && <span className="small muted">{enrollment.exit_reason}</span>}
          </div>
        ),
      },
      { header: 'Emails sent', accessorKey: 'sent_count' },
      { header: 'Next step', id: 'next', cell: ({ row: { original: run } }) => {
        if (run.status !== 'active') return '—';
        if (paused) return 'Paused';
        return run.waiting_event ? (
          <div className="whitespace-normal wrap-anywhere">
            Waiting for {run.waiting_event}
            <div className="text-xs text-muted-foreground">Deadline {ago(run.next_run_at)}</div>
          </div>
        ) : ago(run.next_run_at);
      } },
      { header: 'Entered', id: 'entered', cell: ({ row }) => <span className="small muted">{ago(row.original.enrolled_at)}</span> },
    ]} />
  );
}
