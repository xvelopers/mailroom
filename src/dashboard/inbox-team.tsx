import { Clock, Mail, MessageSquare, Star, Tag, X } from 'lucide-react';
import type { InboxMessage } from '../services/inbox';
import type { Note } from '../services/inboxTools';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { InfoTip } from './ui/info-tip';
import { FormSelect } from './form-select';
import { Textarea } from './ui/textarea';

export function TeamTools({ m, action, members, labels, notes }: {
  m: InboxMessage; action: string; members: string[]; labels: string[]; notes: Note[];
}) {
  const snoozed = !!m.snoozed_until && m.snoozed_until > Date.now();
  return (
    <div className="space-y-2 border-b px-(--page-gutter) py-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <form action={action} method="post">
          <Button type="submit" name="action" value={m.starred_at ? 'unstar' : 'star'} variant="ghost" size="sm">
            <Star className={m.starred_at ? 'fill-current text-warning' : ''} />{m.starred_at ? 'Unstar' : 'Star'}
          </Button>
        </form>
        <form action={action} method="post">
          <Button type="submit" name="action" value="unread" variant="ghost" size="sm"><Mail /> Mark unread</Button>
        </form>
        <details className="min-w-0 open:w-full">
          <summary className="cursor-pointer rounded-md px-2 py-1.5 hover:bg-muted">
            <MessageSquare className="mr-1 inline size-3.5" />Team &amp; labels{notes.length > 0 && ' · ' + notes.length + (notes.length === 1 ? ' note' : ' notes')}
          </summary>
          <div className="space-y-3 rounded-lg border p-3">
            <form action={action} method="post" className="flex items-center gap-2">
              <FormSelect className="flex-1" name="assignee" aria-label="Assign to" defaultValue={m.assignee || ''}>
                <option value="">Unassigned</option>
                {members.map(email => <option value={email} key={email}>{email}</option>)}
              </FormSelect>
              <Button type="submit" size="sm" variant="outline" name="action" value="assign">Assign</Button>
              <InfoTip label="Assignment" text="Choose who should handle this message. It appears in that person’s Assigned to me folder and stays visible to the team. No email notification is sent." />
            </form>
            {m.status === 'inbox' && !m.trashed_at && <form action={action} method="post" className="flex items-center gap-2">
              <FormSelect className="flex-1" name="hours" aria-label="Snooze duration" defaultValue={snoozed ? '0' : '24'}>
                {snoozed && <option value="0">Return to inbox now</option>}
                <option value="1">One hour</option><option value="4">Four hours</option>
                <option value="24">One day</option><option value="72">Three days</option><option value="168">One week</option>
              </FormSelect>
              <Button type="submit" size="sm" variant="outline" name="action" value="snooze"><Clock /> {snoozed ? 'Update' : 'Snooze'}</Button>
              <InfoTip label="Snooze" text="Move this message to Snoozed for the whole team. It returns to Inbox automatically after the selected interval. You can bring it back early." />
            </form>}
            <form action={action} method="post" className="flex items-center gap-2">
              <Input name="label" aria-label="Label" placeholder="Label name" required maxLength={40} />
              <Button type="submit" size="sm" variant="outline" name="action" value="label"><Tag /> Add label</Button>
              <InfoTip label="Message labels" text="Add one shared label at a time. Select a label in the folder list to filter messages. Removing it here leaves other messages unchanged." />
            </form>
            {notes.map(note => <div key={note.id} className="rounded-md bg-muted p-3 wrap-anywhere">
              <p className="font-medium">{note.author} · {new Date(note.created_at).toUTCString()}</p>
              <p className="mt-1 whitespace-pre-wrap">{note.body}</p>
            </div>)}
            <form action={action} method="post" className="space-y-2">
              <Textarea name="note" aria-label="Internal note" placeholder="Internal note visible to the team only" rows={3} maxLength={4000} required />
              <Button type="submit" size="sm" name="action" value="note">Add internal note</Button>
            </form>
          </div>
        </details>
      </div>
      {(m.assignee || snoozed || labels.length > 0) && <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
        {m.assignee && <span className="wrap-anywhere">Assigned to {m.assignee}</span>}
        {snoozed && <span>Returns {new Date(m.snoozed_until!).toUTCString()}</span>}
        {labels.map(label => <form method="post" action={action} key={label}>
          <input type="hidden" name="label" value={label} />
          <Button type="submit" name="action" value="unlabel" size="xs" variant="secondary" aria-label={'Remove ' + label}>{label}<X /></Button>
        </form>)}
      </div>}
    </div>
  );
}
