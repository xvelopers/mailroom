import type { ReactNode } from 'react';
import {
  ArrowLeft, ArrowRight, Bell, ChevronDown, ChevronUp, CornerDownLeft, Mail, MailOpen, Search, Settings2, X,
} from 'lucide-react';
import { InboxFolders, InboxList, inboxPath, mailLink, type MailView } from './inbox-views';
import { Button, buttonVariants } from './ui/button';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';

function MailToolbar({ view, enabled, restricted }: { view: MailView; enabled: boolean; restricted: boolean }) {
  const { slug, domain, mailbox, q, unread, status, addresses } = view;
  const base = inboxPath(slug);
  const delivery = restricted ? 'Notifications' : 'Notifications & forwarding';
  return (
    <div className="mail-toolbar">
      <div className="mail-domain min-w-0 items-center gap-2 text-sm font-medium">
        <Mail className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate" title={domain}>{domain}</span>
      </div>
      <form className="mail-search" method="get" action={base} role="search">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input name="q" type="search" defaultValue={q} aria-label="Search by sender or subject"
            placeholder="Search mail" className="h-9 border-transparent bg-muted pr-10 pl-9 text-[13px] focus-visible:bg-background" />
          <Button type="submit" variant="ghost" size="icon-sm" className="absolute top-1 right-1 text-muted-foreground" aria-label="Search mail">
            <CornerDownLeft />
          </Button>
        </div>
        {q && (
          <a className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
            href={mailLink({ ...view, q: undefined })} aria-label="Clear search" title="Clear search"><X className="size-4" /></a>
        )}
        {unread && <input type="hidden" name="unread" value="1" />}
        <div className="mail-filters">
          <NativeSelect aria-label="Folder" name="status" defaultValue={status}>
            <option value="inbox">Inbox</option>
            <option value="archived">Archived</option>
            <option value="spam">Spam</option>
          </NativeSelect>
          <NativeSelect aria-label="Address" name="mailbox" defaultValue={mailbox || ''}>
            <option value="">All addresses</option>
            {addresses.map((local) => <option key={local} value={local}>{local}@{domain}</option>)}
          </NativeSelect>
        </div>
      </form>
      <div className="mail-tools ml-auto flex shrink-0 items-center gap-1">
        {enabled && (
          <a className={buttonVariants({ variant: 'ghost', size: 'sm' })} href={base + '/delivery'} aria-label={delivery} title={delivery}>
            <Bell /><span>{delivery}</span>
          </a>
        )}
        <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={inboxPath(slug, { view: 'setup' })}
          aria-label="Inbox settings" title="Inbox settings">
          <Settings2 /><span>Inbox settings</span>
        </a>
      </div>
    </div>
  );
}

function EmptyReader({ view, enabled }: { view: MailView; enabled: boolean }) {
  const first = view.rows[0];
  return (
    <div className="grid h-full place-items-center px-6 py-10 text-center">
      <div className="flex flex-col items-center gap-2">
        <MailOpen aria-hidden="true" strokeWidth={1.2} className="mb-2 size-10 text-muted-foreground" />
        <h2>{first ? 'Select a message' : 'No messages'}</h2>
        <p className="max-w-xs text-[13px] text-muted-foreground">
          {first ? 'Choose an email from the list to read it here.' : view.empty}
        </p>
        {first ? (
          <a href={mailLink(view, first.id)} className={buttonVariants({ variant: 'outline', size: 'sm', className: 'mt-2' })}>
            Open latest <ArrowRight />
          </a>
        ) : !enabled && (
          <a href={inboxPath(view.slug, { view: 'setup' })} className={buttonVariants({ size: 'sm', className: 'mt-2' })}>Set up inbox</a>
        )}
      </div>
    </div>
  );
}

export function ReadingTools({ view, children }: { view: MailView; children: ReactNode }) {
  const index = view.rows.findIndex(row => row.id === view.selected);
  return (
    <div className="mail-reading-tools flex min-h-14 flex-wrap items-center gap-1 border-b bg-background px-3 py-2">
      <a className={buttonVariants({ size: 'icon-sm', variant: 'ghost' })} href={mailLink(view)}
        aria-label="Back to messages" title="Back to messages"><ArrowLeft /></a>
      <span className="mx-1 h-4 border-l" />
      {children}
      <div className="ml-auto flex gap-0.5">
        {([[-1, 'Newer message', ChevronUp], [1, 'Older message', ChevronDown]] as const).map(([offset, label, Icon]) => {
          const next = index === -1 ? undefined : view.rows[index + offset];
          return next ? (
            <a key={label} aria-label={label} title={label} href={mailLink(view, next.id)}
              className={buttonVariants({ size: 'icon-sm', variant: 'ghost' })}><Icon /></a>
          ) : <Button key={label} size="icon-sm" variant="ghost" disabled aria-label={label}><Icon /></Button>;
        })}
      </div>
    </div>
  );
}

export function MailWorkspace({ view, enabled, restricted, stamp, notice, children }: {
  view: MailView;
  enabled: boolean;
  restricted: boolean;
  stamp?: string;
  notice: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="mail-workspace" data-reading={view.selected || undefined} data-list-url={mailLink(view)}
      data-inbox-live={stamp ? inboxPath(view.slug, { stamp: '1' }) : undefined} data-stamp={stamp}>
      <MailToolbar view={view} enabled={enabled} restricted={restricted} />
      {notice}
      <div className="mail-columns">
        <InboxFolders {...view} />
        <InboxList {...view} />
        <section className="mail-reader" aria-label="Reading pane">
          {children ?? <EmptyReader view={view} enabled={enabled} />}
        </section>
      </div>
    </div>
  );
}
