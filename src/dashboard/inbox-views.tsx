import { cn } from 'cn';
import { Inbox, Mail, MailOpen, Paperclip, Reply, Send } from 'lucide-react';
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
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-[13px] leading-5">
            <dt className="text-muted-foreground">From</dt><dd className="wrap-anywhere">{target.from}</dd>
            <dt className="text-muted-foreground">To</dt><dd className="font-medium wrap-anywhere">{target.to}</dd>
            <dt className="text-muted-foreground">Subject</dt><dd className="wrap-anywhere">{target.subject}</dd>
          </dl>
          {target.to !== sender && <Alert>Check the recipient. This message uses a different Reply-To address.</Alert>}
          <Field>
            <FieldLabel htmlFor="reply-body">Your reply</FieldLabel>
            <Textarea name="body" id="reply-body" required disabled={!target.token} maxLength={MAX_REPLY_LENGTH} rows={5} className="p-3 dark:bg-background" placeholder="Write a reply…" />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-44 flex-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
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
    <li id={reply.id} className="space-y-2 py-3.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <Reply aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <strong className="font-medium wrap-anywhere">{reply.from_email}</strong>
        <span className="wrap-anywhere text-muted-foreground">to {reply.to_email}</span>
        <StatusPill status={reply.status} />
        <time dateTime={new Date(reply.created_at).toISOString()} title={new Date(reply.created_at).toUTCString()} className="ml-auto whitespace-nowrap text-muted-foreground">{ago(reply.created_at)}</time>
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
    <nav aria-label="Folders" className="flex items-center gap-4 overflow-x-auto border-b bg-background px-4 sm:gap-6 sm:px-5 dark:bg-card">
      {tabs.map((tab) => {
        const current = tab.status === status;
        const { unread, total } = counts[tab.status];
        return (
          <a
            key={tab.status}
            href={inboxPath(slug, { status: tab.status === 'inbox' ? undefined : tab.status, mailbox })}
            aria-current={current ? 'page' : undefined}
            className={buttonVariants({
              variant: 'ghost',
              className: cn(
                'h-11 gap-1.5 rounded-none border-0 border-b-2 px-0 text-[13px] hover:bg-transparent focus-visible:ring-inset',
                current ? 'border-foreground font-semibold text-foreground' : 'border-transparent text-muted-foreground',
              ),
            })}
          >
            {tab.label}
            {total > 0 && (
              <Badge className={cn('min-w-5 justify-center rounded-md px-1.5 py-0.5 text-[11px] leading-4 tabular-nums', unread > 0 && 'bg-primary text-primary-foreground dark:bg-foreground/20 dark:text-foreground')}>
                {unread || total}<span className="sr-only">{unread ? ' unread' : ' total'}</span>
              </Badge>
            )}
          </a>
        );
      })}
    </nav>
  );
}

export function InboxTable({ rows, slug, empty }: { rows: InboundMessage[]; slug: string; empty: string }) {
  if (!rows.length) {
    return (
      <div role="status" className="flex min-h-64 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
        <span className="mb-1 grid size-10 place-items-center rounded-lg border bg-muted/50">
          <Inbox aria-hidden="true" className="size-5 text-muted-foreground" />
        </span>
        <h3 className="text-sm font-semibold">No messages</h3>
        <p className="max-w-xs text-[13px] leading-5 wrap-anywhere text-muted-foreground">{empty}</p>
      </div>
    );
  }
  return (
    <ul aria-label="Messages" className="divide-y border-b bg-background">
      {rows.map((m) => {
        const Envelope = m.read_at ? MailOpen : Mail;
        const received = new Date(m.received_at);
        const attachments = attachmentsOf(m).length;
        return (
          <li key={m.id}>
            <a
              href={messagePath(slug, m.id)}
              className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 px-4 py-3 text-foreground transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5 dark:hover:bg-foreground/5 dark:focus-visible:bg-foreground/5"
            >
              <span className={cn('relative mt-0.5 grid size-8 place-items-center rounded-lg bg-muted', m.read_at && 'text-muted-foreground')}>
                <Envelope aria-hidden="true" className="size-4" />
                {!m.read_at && (
                  <>
                    <span className="absolute -end-0.5 -top-0.5 size-2.5 rounded-full border-2 border-background bg-primary dark:border-card dark:bg-foreground" />
                    <span className="sr-only">Unread</span>
                  </>
                )}
              </span>
              <span className="grid min-w-0 gap-0.5">
                <span className="flex items-center gap-2">
                  <span className={cn('min-w-0 flex-1 truncate text-sm leading-5', m.read_at ? 'font-medium' : 'font-semibold')}>
                    {m.subject || '(no subject)'}
                  </span>
                  {attachments > 0 && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label={`${attachments} ${attachments === 1 ? 'attachment' : 'attachments'}`} />}
                  <time dateTime={received.toISOString()} title={received.toUTCString()} className="shrink-0 text-xs tabular-nums text-muted-foreground">{ago(m.received_at)}</time>
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs leading-4">
                  <span className="truncate font-medium" title={m.from_email}>{m.from_name || m.from_email}</span>
                  <span className="max-w-[45%] shrink-0 truncate text-muted-foreground" title={m.to_address}>to {m.to_address}</span>
                </span>
                {m.snippet && <span className="truncate text-[13px] leading-5 text-muted-foreground">{m.snippet}</span>}
              </span>
            </a>
          </li>
        );
      })}
    </ul>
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
