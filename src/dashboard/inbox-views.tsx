import { cn } from 'cn';
import { Archive, AtSign, Forward, Inbox, Mail, Paperclip, Reply, Send, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { InboundMessage, InboxStatus } from '../env';
import { attachmentsOf, type inboxCounts } from '../services/inbox';
import { MAX_REPLY_LENGTH, type InboxReply, type prepareReply } from '../services/inboxReplies';
import { ago, StatusPill } from './feedback';
import { projectPath } from './shell';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Alert } from './ui/alert';
import { Field, FieldLabel } from './ui/field';
import { Textarea } from './ui/textarea';

export function mailQuery(query: Record<string, string | undefined>) {
  const q = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => !!e[1])).toString();
  return q ? `?${q}` : '';
}

export const inboxPath = (slug: string, query: Record<string, string | undefined> = {}) =>
  projectPath(slug, 'inbox') + mailQuery(query);

export const messagePath = (slug: string, id: string) => `${projectPath(slug, 'inbox')}/${encodeURIComponent(id)}`;

export type MailView = {
  slug: string;
  domain: string;
  status: InboxStatus;
  mailbox?: string;
  q?: string;
  unread?: string;
  addresses: string[];
  counts: Awaited<ReturnType<typeof inboxCounts>>;
  rows: InboundMessage[];
  selected?: string;
  empty: string;
};

export function mailLink(view: Pick<MailView, 'slug' | 'status' | 'mailbox' | 'q' | 'unread'>, id?: string) {
  const { slug, status, mailbox, q, unread } = view;
  const filters = { mailbox, q, unread };
  return id ? messagePath(slug, id) + mailQuery(filters)
    : inboxPath(slug, { status: status === 'inbox' ? undefined : status, ...filters });
}

export function MailComposer({ id, children }: { id: 'reply' | 'forward'; children: ReactNode }) {
  const Icon = id === 'reply' ? Reply : Forward;
  return (
    <details id={id} className="min-w-0 open:w-full">
      <summary className={buttonVariants({ variant: 'outline', size: 'sm', className: 'gap-2 [&::-webkit-details-marker]:hidden' })}>
        <Icon aria-hidden="true" /> {id === 'reply' ? 'Reply' : 'Forward'}
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}

export function ReplyComposer({ action, target, region, sender }: {
  action: string;
  target: Awaited<ReturnType<typeof prepareReply>>;
  region: string;
  sender: string;
}) {
  return (
    <MailComposer id="reply">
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
    </MailComposer>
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

const folders = {
  inbox: { label: 'Inbox', icon: Inbox },
  archived: { label: 'Archived', icon: Archive },
  spam: { label: 'Spam', icon: ShieldAlert },
} satisfies Record<InboxStatus, { label: string; icon: typeof Inbox }>;

const folderLink = (active: boolean) => buttonVariants({
  variant: 'ghost',
  size: 'sm',
  className: cn(
    'flex h-8 w-full min-w-0 justify-start gap-2 rounded-md px-2 text-[13px]',
    active ? 'bg-accent font-semibold text-foreground hover:bg-accent' : 'font-normal text-foreground/80',
  ),
});

export function InboxFolders(view: MailView) {
  const { addresses, counts, domain, mailbox, status } = view;
  return (
    <nav className="mail-folders min-h-0 min-w-0 overflow-y-auto bg-sidebar py-4" aria-label="Mail folders">
      <div className="px-2">
        <p className="mb-2 px-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Folders</p>
        <ul className="space-y-0.5" aria-label="Folders">
          {(Object.keys(folders) as InboxStatus[]).map((key) => {
            const { label, icon: Icon } = folders[key];
            const { total, unread } = counts[key];
            return (
              <li key={key}>
                <a className={folderLink(key === status)} href={mailLink({ ...view, status: key })} aria-current={key === status ? 'page' : undefined}>
                  <Icon aria-hidden="true" className="size-4" />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <span className={cn('text-xs tabular-nums', unread ? 'font-semibold' : 'font-normal text-muted-foreground')}
                    title={`${unread} unread of ${total}`}>
                    {unread || total}<span className="sr-only">{unread ? ' unread' : ' total'}</span>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="mt-4 border-t px-2 pt-4">
        <p className="mb-2 px-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Addresses</p>
        <ul className="space-y-0.5" aria-label="Addresses">
          <li>
            <a className={folderLink(!mailbox)} href={mailLink({ ...view, mailbox: undefined })} aria-current={!mailbox ? 'true' : undefined}>
              <Mail aria-hidden="true" className="size-4" />
              <span className="truncate">All addresses</span>
            </a>
          </li>
          {addresses.map((local) => {
            const address = `${local}@${domain}`;
            return (
              <li key={local}>
                <a title={address} className={folderLink(mailbox === local)} href={mailLink({ ...view, mailbox: local })}
                  aria-current={mailbox === local ? 'true' : undefined}>
                  <AtSign aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  <span className="truncate">{address}</span>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}

const avatarColors = [
  'bg-success-soft text-success',
  'bg-violet-500/10 text-violet-800 dark:text-violet-300',
  'bg-warning-soft text-warning',
  'bg-secondary text-secondary-foreground',
  'bg-rose-500/10 text-rose-800 dark:text-rose-300',
];

export function SenderAvatar({ message }: { message: InboundMessage }) {
  const name = message.from_name?.trim() || message.from_email.split('@')[0];
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const initials = [words[0], words.length > 1 && words.at(-1)]
    .map((word) => word && Array.from(word)[0]).filter(Boolean).join('').toUpperCase();
  let tone = 0;
  for (const char of message.from_email) tone = (tone * 31 + char.charCodeAt(0)) % avatarColors.length;
  return (
    <span aria-hidden="true" className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-full text-xs font-medium', avatarColors[tone])}>
      {initials || <Mail className="size-4" />}
    </span>
  );
}

export function InboxList(view: MailView) {
  const { rows, counts, status, selected, empty } = view;
  const unreadOnly = view.unread === '1';
  const filtered = !!(view.q || view.mailbox);
  const count = filtered ? rows.length : unreadOnly ? counts[status].unread : counts[status].total;
  return (
    <section className="mail-list flex min-h-0 min-w-0 flex-col bg-card text-card-foreground" aria-label="Message list">
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="truncate text-base font-semibold tracking-tight">{folders[status].label}</h1>
          <span className="text-xs tabular-nums text-muted-foreground">
            {count}<span className="sr-only">{filtered ? ' shown' : unreadOnly ? ' unread' : ' total'}</span>
          </span>
        </div>
        <nav aria-label="Read status" className="flex shrink-0 divide-x overflow-hidden rounded-md border">
          {(['All', 'Unread'] as const).map((label) => {
            const active = (label === 'Unread') === unreadOnly;
            return (
              <a key={label} href={mailLink({ ...view, unread: label === 'Unread' ? '1' : undefined })}
                aria-current={active ? 'true' : undefined}
                className={buttonVariants({
                  variant: 'ghost', size: 'sm',
                  className: cn('h-7 rounded-none px-2.5 text-xs focus-visible:ring-inset', active ? 'bg-accent hover:bg-accent' : 'text-muted-foreground'),
                })}>
                {label}
              </a>
            );
          })}
        </nav>
      </header>
      <ul aria-label="Messages" data-message-list className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {rows.map((m) => {
          const active = m.id === selected;
          const received = new Date(m.received_at);
          const attachments = attachmentsOf(m).length;
          return (
            <li key={m.id} className="border-b">
              <a
                data-message-id={m.id}
                href={mailLink(view, m.id)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex min-w-0 items-start gap-3 px-4 py-3 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                  active ? 'bg-accent' : 'hover:bg-muted/70',
                )}
              >
                {active && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-foreground" />}
                <SenderAvatar message={m} />
                <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={cn('min-w-0 flex-1 truncate text-sm leading-5', m.read_at ? 'font-medium' : 'font-semibold')}
                      title={m.from_email}>{m.from_name || m.from_email}</span>
                    {!m.read_at && <span className="size-1.5 shrink-0 rounded-full bg-foreground"><span className="sr-only">Unread</span></span>}
                    <time dateTime={received.toISOString()} title={received.toUTCString()} className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{ago(m.received_at)}</time>
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={cn('min-w-0 flex-1 truncate text-[13px] leading-[18px]', !m.read_at && 'font-semibold')}>
                      {m.subject || '(no subject)'}
                    </span>
                    {attachments > 0 && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label={`${attachments} ${attachments === 1 ? 'attachment' : 'attachments'}`} />}
                  </span>
                  {m.snippet && <span className="truncate text-xs leading-[18px] text-muted-foreground">{m.snippet}</span>}
                </span>
              </a>
            </li>
          );
        })}
        {!rows.length && (
          <li className="flex min-h-52 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <Inbox aria-hidden="true" className="mb-1 size-6 text-muted-foreground" />
            <p className="text-sm font-semibold">{unreadOnly ? 'No unread messages' : 'No messages'}</p>
            <p role="status" className="max-w-xs text-[13px] leading-5 wrap-anywhere text-muted-foreground">{empty}</p>
          </li>
        )}
      </ul>
    </section>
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
