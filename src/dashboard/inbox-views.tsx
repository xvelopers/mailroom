import { cn } from 'cn';
import { Archive, AtSign, Clock, FilePenLine, Forward, Inbox, Mail, Paperclip, Reply, Send, ShieldAlert, Star, Tag, Trash2, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { ago } from './feedback';
import { projectPath } from './shell';
import { Badge } from './ui/badge';
import { buttonVariants } from './ui/button';
import { InfoTip } from './ui/info-tip';

export function mailQuery(query: Record<string, string | undefined>) {
  const q = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => !!e[1])).toString();
  return q ? `?${q}` : '';
}

export const inboxPath = (slug: string, query: Record<string, string | undefined> = {}) =>
  projectPath(slug, 'inbox') + mailQuery(query);

export const messagePath = (slug: string, id: string) => `${projectPath(slug, 'inbox')}/${encodeURIComponent(id)}`;

export type InboxStatus = keyof typeof folders;

export type MailRow = {
  id: string;
  from_email: string;
  from_name: string | null;
  received_at: number;
  subject: string | null;
  snippet: string | null;
  read_at: number | null;
  attachmentCount: number;
  starred?: boolean;
  assignee?: string;
  labels?: string;
};

export type MailView = {
  slug: string;
  domain: string;
  status: InboxStatus;
  mailbox?: string;
  q?: string;
  unread?: string;
  page?: string;
  hasMore?: boolean;
  label?: string;
  labels?: string[];
  addresses: string[];
  counts: Record<InboxStatus, { total: number; unread: number }>;
  rows: MailRow[];
  now: number;
  selected?: string;
  empty: string;
};

export function mailLink(view: Pick<MailView, 'slug' | 'status' | 'mailbox' | 'q' | 'unread' | 'label' | 'page'>, id?: string) {
  const { slug, status, mailbox, q, unread, label, page } = view;
  const incoming = !['sent', 'drafts'].includes(status);
  const filters = { mailbox, q, unread: incoming ? unread : undefined, label: incoming ? label : undefined, page };
  return id ? messagePath(slug, id) + mailQuery({ ...filters, status: ['inbox', 'archived', 'spam'].includes(status) ? undefined : status })
    : inboxPath(slug, { status: status === 'inbox' ? undefined : status, ...filters });
}

export function MailComposer({ id, children, open }: { id: 'reply' | 'forward'; children: ReactNode; open?: boolean }) {
  const Icon = id === 'reply' ? Reply : Forward;
  return (
    <details id={id} open={open} className="min-w-0 open:w-full">
      <summary className={buttonVariants({ variant: 'outline', size: 'sm', className: 'gap-2 [&::-webkit-details-marker]:hidden' })}>
        <Icon aria-hidden="true" /> {id === 'reply' ? 'Reply' : 'Forward'}
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}

export const folders = {
  inbox: { label: 'Inbox', icon: Inbox },
  starred: { label: 'Starred', icon: Star },
  assigned: { label: 'Assigned to me', icon: UserRound },
  snoozed: { label: 'Snoozed', icon: Clock },
  drafts: { label: 'Drafts', icon: FilePenLine },
  sent: { label: 'Sent', icon: Send },
  archived: { label: 'Archived', icon: Archive },
  spam: { label: 'Spam', icon: ShieldAlert },
  trash: { label: 'Trash', icon: Trash2 },
} satisfies Record<string, { label: string; icon: typeof Inbox }>;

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
                <a className={folderLink(key === status)} href={mailLink({ ...view, status: key, page: undefined, label: undefined })} aria-current={key === status ? 'page' : undefined}>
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
            <a className={folderLink(!mailbox)} href={mailLink({ ...view, mailbox: undefined, page: undefined })} aria-current={!mailbox ? 'true' : undefined}>
              <Mail aria-hidden="true" className="size-4" />
              <span className="truncate">All addresses</span>
            </a>
          </li>
          {addresses.map((local) => {
            const address = `${local}@${domain}`;
            return (
              <li key={local}>
                <a title={address} className={folderLink(mailbox === local)} href={mailLink({ ...view, mailbox: local, page: undefined })}
                  aria-current={mailbox === local ? 'true' : undefined}>
                  <AtSign aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  <span className="truncate">{address}</span>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
      {!!view.labels?.length && status !== 'drafts' && status !== 'sent' && (
        <div className="mt-4 border-t px-2 pt-4">
          <p className="mb-2 px-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Labels</p>
          {view.labels.map(label => (
            <a key={label} className={folderLink(label === view.label)} title={label}
              href={mailLink({ ...view, label: label === view.label ? undefined : label, page: undefined })}>
              <Tag /><span className="truncate">{label}</span>
            </a>
          ))}
        </div>
      )}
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

export function SenderAvatar({ message }: { message: Pick<MailRow, 'from_name' | 'from_email'> }) {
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
  const filtered = !!(view.q || view.mailbox || view.label);
  const outgoing = status === 'sent' || status === 'drafts';
  const page = Number(view.page || 1);
  const count = filtered ? rows.length : unreadOnly ? counts[status].unread : counts[status].total;
  return (
    <section className="mail-list flex min-h-0 min-w-0 flex-col bg-card text-card-foreground" aria-label="Message list">
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-base font-semibold tracking-tight">{folders[status].label}</h1>
          <span className="text-xs tabular-nums text-muted-foreground">
            {count}<span className="sr-only">{filtered ? ' shown' : unreadOnly ? ' unread' : ' total'}</span>
          </span>
          <InfoTip label="Message filters" text={outgoing
            ? 'Use the address filter or search to narrow this folder. Clear the search to see the other messages again.'
            : 'Search by address, subject or message text. Choose Unread to hide opened messages. A folder count shows unread messages when there are any, otherwise it shows the total.'} />
        </div>
        {!outgoing && <nav aria-label="Read status" className="flex shrink-0 divide-x overflow-hidden rounded-md border">
          {(['All', 'Unread'] as const).map((label) => {
            const active = (label === 'Unread') === unreadOnly;
            return (
              <a key={label} href={mailLink({ ...view, unread: label === 'Unread' ? '1' : undefined, page: undefined })}
                aria-current={active ? 'true' : undefined}
                className={buttonVariants({
                  variant: 'ghost', size: 'sm',
                  className: cn('h-7 rounded-none px-2.5 text-xs focus-visible:ring-inset', active ? 'bg-accent hover:bg-accent' : 'text-muted-foreground'),
                })}>
                {label}
              </a>
            );
          })}
        </nav>}
      </header>
      {view.label && <a className="flex items-center gap-2 border-b px-4 py-2 text-xs hover:bg-muted"
        href={mailLink({ ...view, label: undefined, page: undefined })}><Tag className="size-3" />{view.label} ×</a>}
      <ul aria-label="Messages" data-message-list className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {rows.map((m) => {
          const active = m.id === selected;
          const received = new Date(m.received_at);
          const attachments = m.attachmentCount;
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
                      title={m.from_email}>{outgoing && 'To '}{m.from_name || m.from_email}</span>
                    {m.starred && <Star aria-label="Starred" className="size-3.5 fill-current text-warning" />}
                    {!m.read_at && <span className="size-1.5 shrink-0 rounded-full bg-foreground"><span className="sr-only">Unread</span></span>}
                    <time dateTime={received.toISOString()} title={received.toUTCString()} className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{ago(m.received_at, view.now)}</time>
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={cn('min-w-0 flex-1 truncate text-[13px] leading-[18px]', !m.read_at && 'font-semibold')}>
                      {m.subject || '(no subject)'}
                    </span>
                    {attachments > 0 && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label={`${attachments} ${attachments === 1 ? 'attachment' : 'attachments'}`} />}
                  </span>
                  {m.snippet && <span className="truncate text-xs leading-[18px] text-muted-foreground">{m.snippet}</span>}
                  {(m.assignee || m.labels) && <span className="truncate text-[11px] font-medium text-muted-foreground">
                    {[m.labels, m.assignee].filter(Boolean).join(' · ')}
                  </span>}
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
      {(page > 1 || view.hasMore) && <nav className="flex items-center justify-between border-t px-3 py-2 text-xs" aria-label="Message pages">
        {page > 1 ? <a className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          href={mailLink({ ...view, page: page === 2 ? undefined : String(page - 1) })}>Newer</a> : <span />}
        <span className="text-muted-foreground">Page {page}</span>
        {view.hasMore ? <a className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          href={mailLink({ ...view, page: String(page + 1) })}>Older</a> : <span />}
      </nav>}
    </section>
  );
}

/** Pass/fail chips from Cloudflare's own check of the sender. */
export function AuthChecks({ m }: { m: Record<'spf' | 'dkim' | 'dmarc', string | null> }) {
  const chip = (label: string, value: string | null) => (
    <Badge key={label} variant={value === 'pass' ? 'success' : value === 'fail' ? 'destructive' : 'secondary'}>
      {label} {value ?? 'unknown'}
    </Badge>
  );
  return <div className="flex flex-wrap gap-1.5">{chip('SPF', m.spf)}{chip('DKIM', m.dkim)}{chip('DMARC', m.dmarc)}</div>;
}

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
