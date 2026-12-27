import { cn } from 'cn';
import { Paperclip, Reply, Send } from 'lucide-react';
import type { InboundMessage, InboxStatus } from '../env';
import { attachmentsOf } from '../services/inbox';
import { MAX_REPLY_LENGTH, type InboxReply, type prepareReply } from '../services/inboxReplies';
import { ago, StatusPill } from './feedback';
import { DetailBlock } from './detail-layout';
import { projectPath } from './shell';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Alert } from './ui/alert';
import { Field, FieldLabel } from './ui/field';
import { Textarea } from './ui/textarea';
import { DataTable } from './ui/data-table';

export const inboxPath = (slug: string, query: Record<string, string | undefined> = {}) => {
  const q = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => !!e[1])).toString();
  return `${projectPath(slug, 'inbox')}${q ? `?${q}` : ''}`;
};

export const messagePath = (slug: string, id: string) => `${projectPath(slug, 'inbox')}/${encodeURIComponent(id)}`;

export function ReplyComposer({ action, target, region, sender }: {
  action: string;
  target: Awaited<ReturnType<typeof prepareReply>>;
  region: string;
  sender: string;
}) {
  return (
    <DetailBlock title="Reply" icon={Reply} id="reply">
      {!('token' in target) ? <Alert>{target.error}</Alert> : (
        <form method="post" action={action} className="space-y-4">
          {target.token
            ? <input type="hidden" name="reply_token" value={target.token} />
            : <Alert>Configure Amazon SES credentials to enable replies.</Alert>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">From</dt><dd>{target.from}</dd>
            <dt className="text-muted-foreground">To</dt><dd>{target.to}</dd>
            <dt className="text-muted-foreground">Subject</dt><dd>{target.subject}</dd>
          </dl>
          {target.to !== sender && <Alert>Check the recipient. This message uses a different Reply-To address.</Alert>}
          <Field>
            <FieldLabel htmlFor="reply-body">Your reply</FieldLabel>
            <Textarea name="body" id="reply-body" required disabled={!target.token} maxLength={MAX_REPLY_LENGTH} rows={6} placeholder="Write a reply…" />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-44 flex-1 text-xs leading-relaxed text-muted-foreground">
              Verify {target.from} in Amazon SES ({region}) before sending. The auth and updates subdomains don’t cover this mailbox.
            </p>
            <Button type="submit" disabled={!target.token}><Send aria-hidden="true" /> Send reply</Button>
          </div>
        </form>
      )}
    </DetailBlock>
  );
}

export function ReplyEntry({ reply }: { reply: InboxReply }) {
  return (
    <li id={reply.id} className="space-y-2 py-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Reply aria-hidden="true" className="size-4 text-muted-foreground" />
        <strong className="font-medium">{reply.from_email}</strong>
        <span className="text-muted-foreground">to {reply.to_email}</span>
        <StatusPill status={reply.status} />
        <time title={new Date(reply.created_at).toUTCString()} className="ml-auto text-muted-foreground">{ago(reply.created_at)}</time>
      </div>
      <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">{reply.body}</p>
      {reply.error && <Alert>{reply.error}</Alert>}
      {reply.status === 'suppressed' && <Alert>The address is on the suppression list. This reply was not sent.</Alert>}
    </li>
  );
}

export function InboxTabs({ slug, status, mailbox, counts }: {
  slug: string;
  status: InboxStatus;
  mailbox?: string;
  counts: Record<InboxStatus, { total: number; unread: number }>;
}) {
  const tabs: { status: InboxStatus; label: string }[] = [
    { status: 'inbox', label: 'Inbox' },
    { status: 'archived', label: 'Archived' },
    { status: 'spam', label: 'Spam' },
  ];
  return (
    <nav aria-label="Folders" className="flex flex-wrap gap-1">
      {tabs.map((tab) => (
        <a
          key={tab.status}
          href={inboxPath(slug, { status: tab.status === 'inbox' ? undefined : tab.status, mailbox })}
          aria-current={tab.status === status ? 'page' : undefined}
          className={cn(
            buttonVariants({ variant: tab.status === status ? 'secondary' : 'ghost' }),
            tab.status === status ? 'font-semibold' : 'text-muted-foreground',
          )}
        >
          {tab.label}
          {counts[tab.status].unread > 0
            ? <Badge className="bg-primary text-primary-foreground tabular-nums">{counts[tab.status].unread}<span className="sr-only"> unread</span></Badge>
            : counts[tab.status].total > 0 && <Badge className="tabular-nums">{counts[tab.status].total}<span className="sr-only"> total</span></Badge>}
        </a>
      ))}
    </nav>
  );
}

export function InboxTable({ rows, slug, empty }: { rows: InboundMessage[]; slug: string; empty: string }) {
  return (
    <DataTable label="Messages" data={rows} empty={empty} columns={[
      {
        header: 'From', id: 'from', cell: ({ row: { original: m } }) => (
          <a href={messagePath(slug, m.id)} className={cn('block max-w-56 truncate text-foreground', !m.read_at && 'font-semibold')} title={m.from_email}>
            {!m.read_at && <span className="mr-1.5 inline-block size-1.5 rounded-full bg-primary align-middle" aria-label="Unread" />}
            {m.from_name || m.from_email}
          </a>
        ),
      },
      {
        header: 'Subject', id: 'subject', cell: ({ row: { original: m } }) => (
          <a href={messagePath(slug, m.id)} className="block max-w-xl min-w-48 truncate text-foreground">
            <span className={cn(!m.read_at && 'font-semibold')}>{m.subject || '(no subject)'}</span>
            {m.snippet && <span className="text-muted-foreground"> — {m.snippet}</span>}
          </a>
        ),
      },
      {
        header: 'To', id: 'to', cell: ({ row: { original: m } }) => (
          <span className="inline-flex items-center gap-1.5">
            <Badge>{m.mailbox}@</Badge>
            {attachmentsOf(m).length > 0 && <Paperclip className="size-3.5 text-muted-foreground" aria-label="Has attachments" />}
          </span>
        ),
      },
      {
        header: 'Received', id: 'received', cell: ({ row: { original: m } }) => (
          <span className="text-xs text-muted-foreground" title={new Date(m.received_at).toISOString()}>{ago(m.received_at)}</span>
        ),
      },
    ]} />
  );
}

/** Pass/fail chips from Cloudflare's own check of the sender. */
export function AuthChecks({ m }: { m: InboundMessage }) {
  const chip = (label: string, value: string | null) => (
    <Badge key={label} variant={value === 'pass' ? 'success' : value === 'fail' ? 'destructive' : 'secondary'}>
      {label} {value ?? 'unknown'}
    </Badge>
  );
  return <div className="flex flex-wrap gap-1.5">{chip('SPF', m.spf)}{chip('DKIM', m.dkim)}{chip('DMARC', m.dmarc)}</div>;
}

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
