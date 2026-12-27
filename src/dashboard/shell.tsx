import { useEffect, useState, type MouseEventHandler, type ReactNode, type Ref } from 'react';
import { cn } from 'cn';
import {
  ArrowUpRight, Boxes, Check, ChevronRight, ChevronsUpDown, CircleDot,
  FileText, Globe2, Inbox, LayoutDashboard, ListChecks, ListFilter, LogOut,
  Menu, PanelLeft, Plus, Server, Settings, Users, Workflow,
} from 'lucide-react';
import { Button, buttonVariants } from './ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle } from './ui/sheet';

export type Workspace = { slug: string; name: string; domain: string; logoUrl?: string | null };
export type ShellProps = {
  email: string;
  workspaces: Workspace[];
  workspace?: Workspace;
  section: string;
  detail?: boolean;
  detailHeader?: { title: string; back?: { href: string; label: string }; actionsHtml?: string };
};

const links = [
  { section: 'overview', label: 'Overview', icon: LayoutDashboard },
  { section: 'inbox', label: 'Inbox', icon: Inbox },
  { section: 'templates', label: 'Templates', icon: FileText },
  { section: 'sequences', label: 'Sequences', icon: Workflow },
  { section: 'events', label: 'Events', icon: CircleDot },
  { section: 'topics', label: 'Topics', icon: ListChecks },
  { section: 'contacts', label: 'Contacts', icon: Users },
  { section: 'messages', label: 'Delivery logs', icon: ListFilter },
  { section: 'domains', label: 'Sending domains', icon: Globe2 },
  { section: 'settings', label: 'Project settings', icon: Settings },
];

export function projectPath(slug: string, section = 'overview') {
  const base = `/p/${encodeURIComponent(slug)}`;
  if (section === 'overview') return base;
  if (section === 'domains' || section === 'settings') return `${base}?view=${section}`;
  return `${base}/${section}`;
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <a href="/" className="inline-flex min-w-0 items-center" aria-label="Mailroom home">
      <img
        src={compact ? '/assets/mailroom.svg' : '/assets/mailroom-logo.svg'}
        alt="Mailroom"
        width={compact ? 32 : 144}
        height={32}
      />
    </a>
  );
}

function WorkspaceAvatar({ workspace, compact = false }: { workspace?: Workspace; compact?: boolean }) {
  const [unavailableUrl, setUnavailableUrl] = useState<string>();
  const logoUrl = workspace?.logoUrl;
  return (
    <span aria-hidden="true" className={cn(
      'grid shrink-0 place-items-center overflow-hidden border bg-muted font-semibold text-foreground',
      compact ? 'size-6 rounded-md text-xs' : 'size-8 rounded-lg text-sm',
    )}>
      {logoUrl && logoUrl !== unavailableUrl ? (
        <img src={logoUrl} alt="" referrerPolicy="no-referrer" className="size-full bg-white object-contain" onError={() => setUnavailableUrl(logoUrl)} />
      ) : (
        workspace ? workspace.name.slice(0, 1).toUpperCase() : <Boxes className="size-4" />
      )}
    </span>
  );
}

function WorkspaceSwitcher({ workspace, workspaces, section, rail }: ShellProps & { rail: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Switch workspace"
        title={rail ? 'Switch workspace' : undefined}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-xl border bg-background p-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
          rail && 'justify-center border-transparent bg-transparent',
        )}
      >
        <WorkspaceAvatar workspace={workspace} />
        {!rail && (
          <>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-semibold">{workspace?.name ?? 'All projects'}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{workspace?.domain ?? 'Workspace'}</span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side={rail ? 'right' : 'bottom'} sideOffset={7} className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
          <DropdownMenuItem render={<a href="/" />} nativeButton={false} className="gap-2 px-2 py-2">
            <Boxes /> <span className="flex-1">All projects</span> {!workspace && <Check className="text-foreground" />}
          </DropdownMenuItem>
          {workspaces.map((item) => (
            <DropdownMenuItem
              key={item.slug}
              render={<a href={projectPath(item.slug, workspace ? section : 'overview')} />}
              nativeButton={false}
              className="gap-2 px-2 py-2"
            >
              <WorkspaceAvatar workspace={item} compact />
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              {workspace?.slug === item.slug && <Check className="text-foreground" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<a href="/?view=new" />} nativeButton={false} className="gap-2 px-2 py-2">
          <Plus /> New project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Sidebar(props: ShellProps & { rail: boolean }) {
  const { workspace, section, email, rail } = props;
  const nav = workspace ? links : links.slice(0, 1);
  const global = { section: 'platform', label: 'Platform settings', icon: Server };
  const link = ({ section: target, label, icon: Icon }: typeof links[number], href: string) => (
    <a
      key={target}
      href={href}
      aria-current={section === target ? 'page' : undefined}
      title={rail ? label : undefined}
      aria-label={rail ? label : undefined}
      className={cn(
        'flex h-9 min-w-0 items-center gap-2.5 rounded-lg text-sm text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        rail ? 'justify-center' : 'px-2.5',
        section === target && 'bg-accent font-medium text-foreground hover:bg-accent',
      )}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.8} />{!rail && <span className="truncate">{label}</span>}
    </a>
  );

  return (
    <nav aria-label="Main navigation" className={cn('flex h-full flex-col gap-5 overflow-y-auto py-4', rail ? 'px-2' : 'px-3')}>
      <div className={cn('flex h-9 items-center', rail ? 'justify-center' : 'px-1.5')}><Brand compact={rail} /></div>
      <div className="space-y-2.5">
        <WorkspaceSwitcher {...props} />
        <a
          href="/?view=new"
          title={rail ? 'New project' : undefined}
          aria-label={rail ? 'New project' : undefined}
          className={buttonVariants({ size: rail ? 'icon-lg' : 'lg', className: 'w-full' })}
        >
          <Plus />{!rail && 'New project'}
        </a>
      </div>
      <div className="space-y-1">
        {!rail && <p className="pb-1 pl-2.5 text-xs font-semibold text-muted-foreground">{workspace ? 'Project' : 'Workspace'}</p>}
        {nav.filter((item) => item.section !== 'domains' && item.section !== 'settings').map((item) => link(item, workspace ? projectPath(workspace.slug, item.section) : '/'))}
      </div>
      <div className="space-y-1">
        {!rail && <p className="pb-1 pl-2.5 text-xs font-semibold text-muted-foreground">Settings</p>}
        {workspace
          ? nav.slice(-2).map((item) => link(item, projectPath(workspace.slug, item.section)))
          : link(global, '/?view=settings')}
      </div>
      <div className="mt-auto space-y-2 border-t pt-3">
        {!rail && (
          <a href="/llms.txt" target="_blank" rel="noreferrer" className="flex items-center justify-between rounded-lg px-2.5 py-2 text-sm text-muted-foreground hover:bg-background/80 hover:text-foreground">
            Integration guide <ArrowUpRight className="size-3.5" />
          </a>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger aria-label="Account menu" className={cn('flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left outline-none hover:bg-background/80 focus-visible:ring-2 focus-visible:ring-ring', rail && 'justify-center px-0')}>
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-xs font-semibold text-primary-foreground uppercase">{email.slice(0, 1)}</span>
            {!rail && (
              <>
                <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-sm font-semibold">Your account</span><span className="mt-0.5 block truncate text-xs text-muted-foreground">{email}</span></span>
                <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
              </>
            )}
          </DropdownMenuTrigger>
          <DropdownMenuContent side={rail ? 'right' : 'top'} className="w-56">
            <DropdownMenuGroup><DropdownMenuLabel className="truncate">{email}</DropdownMenuLabel></DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem render={<a href="/?view=settings" />} nativeButton={false}><Settings /> Platform settings</DropdownMenuItem>
            <DropdownMenuItem render={<button type="submit" form="sign-out" />} nativeButton><LogOut /> Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </nav>
  );
}

export function DashboardContent({ detail, html, ref }: { detail?: boolean; html: string; ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      data-page-content
      className={cn('page-body w-full', detail ? 'detail-page' : 'mx-auto max-w-[86rem] px-4 py-6 sm:px-6 sm:py-7 lg:px-8')}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function DashboardShell({ children, loading = false, onLinkClick, preferences, ...props }: ShellProps & {
  children: ReactNode;
  loading?: boolean;
  onLinkClick?: MouseEventHandler<HTMLDivElement>;
  preferences?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}) {
  const [rail, setRail] = useState(false);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    setRail(preferences?.getItem('mailroom.sidebar') === 'rail');
  }, [preferences]);
  const { workspace, section, detailHeader } = props;
  useEffect(() => {
    setMenu(false);
  }, [loading, section, workspace?.slug]);
  function toggleRail() {
    preferences?.setItem('mailroom.sidebar', rail ? 'full' : 'rail');
    setRail(!rail);
  }
  const crumb = section === 'platform' ? 'Platform settings' : section === 'new' ? 'New project' : links.find((item) => item.section === section)?.label;
  return (
    <div className="flex min-h-dvh bg-sidebar md:h-dvh md:overflow-hidden" onClick={onLinkClick}>
      <a href="#main" className="sr-only z-50 focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:rounded-lg focus:bg-background focus:p-2">Skip to content</a>
      <aside className={cn('hidden shrink-0 transition-[width] motion-reduce:transition-none md:block', rail ? 'w-[4.25rem]' : 'w-[15rem]')}>
        <Sidebar {...props} rail={rail} />
      </aside>
      <Sheet open={menu} onOpenChange={setMenu}>
        <SheetContent side="left" className="w-72 bg-sidebar p-0">
          <SheetTitle className="sr-only">Mailroom navigation</SheetTitle>
          <Sidebar {...props} rail={false} />
        </SheetContent>
      </Sheet>
      <form id="sign-out" action="/logout" method="post" hidden />
      <div className="flex min-w-0 flex-1 md:py-2 md:pr-2">
        <div className="dashboard-surface flex min-h-0 min-w-0 flex-1 flex-col bg-background md:overflow-hidden md:rounded-xl md:border">
          <header className={cn('sticky top-0 z-20 flex shrink-0 items-center gap-x-3 gap-y-2 border-b bg-background/95 px-3 backdrop-blur sm:px-4',
            detailHeader?.actionsHtml ? 'min-h-13 flex-wrap py-2' : 'h-13')}>
            <Button className="md:hidden" variant="ghost" size="icon-sm" aria-label="Open menu" onClick={() => setMenu(true)}><Menu /></Button>
            <Button className="hidden text-muted-foreground md:inline-flex" variant="ghost" size="icon-sm" aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleRail}><PanelLeft /></Button>
            <span className="h-4 w-px bg-border" aria-hidden="true" />
            <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-2 text-sm">
              <a href={workspace ? projectPath(workspace.slug) : '/'} className={cn('truncate text-muted-foreground hover:text-foreground', detailHeader?.back && 'hidden lg:inline')}>{workspace?.name ?? 'Workspace'}</a>
              <ChevronRight aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground/60', detailHeader?.back && 'hidden lg:block')} />
              {detailHeader?.back && (
                <>
                  <a href={detailHeader.back.href} aria-label={detailHeader.back.label} className="shrink-0 text-muted-foreground hover:text-foreground">{crumb}</a>
                  <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/60" />
                </>
              )}
              {detailHeader
                ? <h1 aria-current="page" className="min-w-0 text-sm leading-tight font-medium wrap-anywhere sm:truncate" title={detailHeader.title}>{detailHeader.title}</h1>
                : <span aria-current="page" className="shrink-0 font-medium">{crumb}</span>}
            </nav>
            {detailHeader?.actionsHtml && (
              <div
                data-header-actions
                inert={loading || undefined}
                className={cn('ml-auto flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto', loading && 'invisible')}
                dangerouslySetInnerHTML={{ __html: detailHeader.actionsHtml }}
              />
            )}
            <span className="sr-only" role="status" data-route-status>{loading ? 'Loading page…' : ''}</span>
            <div className="absolute inset-x-0 bottom-0 h-0.5 bg-muted" data-route-progress aria-hidden="true" hidden={!loading}>
              <div className="h-full w-1/3 rounded-full bg-primary motion-safe:animate-pulse" />
            </div>
          </header>
          <main id="main" className="min-w-0 flex-1 md:overflow-y-auto" aria-busy={loading || undefined}>
            <div className="contents" hidden={loading}>{children}</div>
            <div data-route-skeleton aria-hidden="true" hidden={!loading} className="mx-auto w-full max-w-[86rem] px-4 py-6 sm:px-6 sm:py-7 lg:px-8">
              <div className="motion-safe:animate-pulse">
                <div className="h-8 w-40 max-w-full rounded-lg bg-muted" />
                <div className="mt-3 h-3.5 w-72 max-w-full rounded bg-muted" />
                <div className="mt-7 min-w-0 overflow-hidden rounded-xl border">
                  <div className="flex items-center justify-between gap-6 border-b bg-muted/40 px-4 py-4 sm:px-6">
                    <div className="h-4 w-28 rounded bg-secondary" />
                    <div className="h-7 w-20 rounded-lg bg-secondary" />
                  </div>
                  {[0, 1, 2, 3].map((row) => (
                    <div key={row} className="grid grid-cols-2 items-center gap-6 border-b px-4 py-5 last:border-0 sm:grid-cols-3 sm:px-6">
                      <div className="h-3.5 w-3/4 rounded bg-muted" />
                      <div className="hidden h-3.5 w-2/3 rounded bg-muted sm:block" />
                      <div className="h-3.5 w-1/2 justify-self-end rounded bg-muted" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
