import {
  Archive, ArrowLeft, ArrowRight, Bell, ChevronDown, ChevronUp, CornerDownLeft, Forward, Inbox, Mail, MailOpen,
  Reply, Search, Settings2, ShieldAlert, SquarePen, Trash2, Undo2, X,
} from 'lucide-react';
import { folders, InboxFolders, InboxList, inboxPath, mailLink, mailQuery, messagePath, type InboxStatus, type MailView } from './inbox-views';
import { Flash } from './feedback';
import { Button, buttonVariants } from './ui/button';
import { Input } from './ui/input';
import { SelectField } from './ui/select-field';

export type MailData = {
  view: MailView;
  enabled: boolean;
  restricted: boolean;
  support?: boolean;
  stamp: string;
  notice: { ok?: string; err?: string };
  canReply?: boolean;
  canForward?: boolean;
};

function MailToolbar({ view, enabled, restricted, support }: MailData) {
  const { slug, domain, mailbox, q, unread, status, addresses } = view;
  const base = inboxPath(slug);
  const folder = view.label ? 'label:' + view.label : status;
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
          <Input key={q ?? ''} name="q" type="search" defaultValue={q} aria-label="Search addresses, subjects and message text"
            placeholder="Search mail" className="h-9 border-transparent bg-muted pr-10 pl-9 text-[13px] focus-visible:bg-background" />
          <Button type="submit" variant="ghost" size="icon-sm" className="absolute top-1 right-1 text-muted-foreground" aria-label="Search mail">
            <CornerDownLeft />
          </Button>
        </div>
        {q && (
          <a className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
            href={mailLink({ ...view, q: undefined, page: undefined })} aria-label="Clear search" title="Clear search"><X className="size-4" /></a>
        )}
        {unread && <input type="hidden" name="unread" value="1" />}
        <div className="mail-filters">
          <SelectField aria-label="Folder" name="status" key={folder} defaultValue={folder}
            options={Object.entries(folders).map(([value, item]) => ({ value, label: item.label }))}
            group={view.labels?.length ? {
              label: 'Inbox labels',
              options: view.labels.map(label => ({ value: 'label:' + label, label })),
            } : undefined}
          />
          <SelectField aria-label="Address" name="mailbox" key={'address-' + mailbox} defaultValue={mailbox || ''}
            options={[
              { value: '', label: 'All addresses' },
              ...addresses.map(local => ({ value: local, label: local + '@' + domain })),
            ]}
          />
        </div>
      </form>
      <div className="mail-tools ml-auto flex shrink-0 items-center gap-1">
        <a className={buttonVariants({ size: 'sm' })} href={base + '/compose'} aria-label="Compose" title="Compose">
          <SquarePen /><span>Compose</span>
        </a>
        {enabled && !support && (
          <a className={buttonVariants({ variant: 'ghost', size: 'sm' })} href={base + '/delivery'} aria-label={delivery} title={delivery}>
            <Bell /><span>{delivery}</span>
          </a>
        )}
        {!support && <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={inboxPath(slug, { view: 'setup' })}
          aria-label="Inbox settings" title="Inbox settings">
          <Settings2 /><span>Inbox settings</span>
        </a>}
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

function ReadingTools({ view, canReply, canForward }: MailData) {
  const { slug, selected, status, mailbox, q, unread } = view;
  const index = view.rows.findIndex(row => row.id === view.selected);
  const action = messagePath(slug, selected!) + '/status' + mailQuery({ mailbox, q, unread, page: view.page, label: view.label, status });
  const move = (destination: InboxStatus | 'restore', label: string, Icon: typeof Archive) => (
    <form method="post" action={action} data-mail-move className="inline-flex">
      <input type="hidden" name="status" value={destination} />
      <Button type="submit" variant="ghost" size="sm" title={label} aria-label={label}>
        <Icon /><span>{label}</span>
      </Button>
    </form>
  );
  return (
    <div className="mail-reading-tools flex min-h-14 flex-wrap items-center gap-1 border-b bg-background px-3 py-2">
      <a className={buttonVariants({ size: 'icon-sm', variant: 'ghost' })} href={mailLink(view)}
        aria-label="Back to messages" title="Back to messages"><ArrowLeft /></a>
      <span className="mx-1 h-4 border-l" />
      {canReply && <a className={buttonVariants({ size: 'sm', variant: 'ghost' })} href="#reply" title="Reply" aria-label="Reply">
        <Reply /><span>Reply</span>
      </a>}
      {canForward && <a className={buttonVariants({ size: 'sm', variant: 'ghost' })} href="#forward" title="Forward" aria-label="Forward">
        <Forward /><span>Forward</span>
      </a>}
      {status === 'trash' ? move('restore', 'Restore', Undo2) : status !== 'sent' && status !== 'drafts' && <>
        {status !== 'inbox' && move('inbox', 'Move to inbox', Inbox)}
        {status === 'inbox' && move('archived', 'Archive', Archive)}
        {status !== 'spam' && move('spam', 'Spam', ShieldAlert)}
        {move('trash', 'Trash', Trash2)}
      </>}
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

export function MailWorkspace({ mail, readerHtml }: { mail: MailData; readerHtml: string }) {
  const { view, enabled, stamp, notice } = mail;
  return (
    <div className="mail-workspace" data-reading={view.selected || undefined} data-list-url={mailLink(view)}
      data-inbox-live={!view.selected ? inboxPath(view.slug, { stamp: '1' }) : undefined} data-stamp={stamp}>
      <MailToolbar {...mail} />
      <Flash {...notice} />
      <div className="mail-columns">
        <InboxFolders {...view} />
        <InboxList {...view} />
        <section className="mail-reader" aria-label="Reading pane">
          {view.selected ? <>
            <ReadingTools {...mail} />
            <p role="alert" data-mail-error hidden className="border-b px-4 py-2 text-sm text-destructive" />
            <div key={view.selected} data-reader-content dangerouslySetInnerHTML={{ __html: readerHtml }} />
          </> : <EmptyReader view={view} enabled={enabled || !!mail.support} />}
        </section>
      </div>
    </div>
  );
}
