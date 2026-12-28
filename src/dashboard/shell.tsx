import { useEffect, useState, type MouseEventHandler, type ReactNode, type Ref } from 'react';
import { cn } from 'cn';
import {
  BookOpen, Boxes, Check, ChevronRight, ChevronsUpDown, CircleDot,
  FileText, Globe2, Inbox, LayoutDashboard, ListChecks, ListFilter, LogOut,
  Menu, Moon, PanelLeft, Pencil, Plus, Server, Settings, Users, Workflow, Megaphone, ListFilterPlus, ChartNoAxesCombined, MessagesSquare, Plug, UserRoundCog,
} from 'lucide-react';
import { Input } from './ui/input';
import { Button, buttonVariants } from './ui/button';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle } from './ui/sheet';
import { docs, docsPath } from './docs-catalog';
import { DocsNav } from './docs-nav';
import { QuickJump } from './quick-jump';

export type Workspace = { slug: string; name: string; domain: string; logoUrl?: string | null };
export type DashboardPreferences = {
  isRail(): boolean;
  setRail(rail: boolean): void;
  isDark(): boolean;
  setDark(dark: boolean): void;
  onThemeChange(update: (dark: boolean) => void): () => void;
};
export type ShellProps = {
  email: string;
  restricted?: boolean;
  role?: 'viewer' | 'support' | 'editor';
  workspaces: Workspace[];
  workspace?: Workspace;
  section: string;
  guide?: string;
  detail?: boolean;
  detailHeader?: { title: string; flowId?: string; back?: { href: string; label: string }; actionsHtml?: string };
};

const links = [
  { section: 'overview', label: 'Overview', icon: LayoutDashboard },
  { section: 'inbox', label: 'Inbox', icon: Inbox },
  { section: 'chat', label: 'Live chat', icon: MessagesSquare },
  { section: 'campaigns', label: 'Campaigns', icon: Megaphone },
  { section: 'segments', label: 'Segments', icon: ListFilterPlus },
  { section: 'reports', label: 'Reports', icon: ChartNoAxesCombined },
  { section: 'integrations', label: 'Integrations', icon: Plug },
  { section: 'team', label: 'Team', icon: UserRoundCog },
  { section: 'templates', label: 'Templates', icon: FileText },
  { section: 'sequences', label: 'Flows', icon: Workflow },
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
        className="dark:invert"
        width={compact ? 32 : 144}
        height={32}
      />
    </a>
  );
}

export function WorkspaceAvatar({ workspace, compact = false }: { workspace?: Workspace; compact?: boolean }) {
  const [unavailableUrl, setUnavailableUrl] = useState<string>();
  const logoUrl = workspace?.logoUrl;
  return (
    <span aria-hidden="true" className={cn(
      'grid shrink-0 place-items-center overflow-hidden font-semibold text-foreground',
      compact ? 'size-5 rounded-[5px] text-[11px]' : 'size-8 rounded-md text-sm',
      workspace ? ['bg-success-soft text-success', 'bg-accent', 'bg-warning-soft text-warning'][workspace.slug.charCodeAt(workspace.slug.length - 1) % 3] : 'bg-muted',
    )}>
      {logoUrl && logoUrl !== unavailableUrl ? (
        <img src={logoUrl} alt="" referrerPolicy="no-referrer" className="size-full bg-white object-contain" onError={() => setUnavailableUrl(logoUrl)} />
      ) : (
        workspace ? workspace.name.slice(0, 1).toUpperCase() : <Boxes className="size-4" />
      )}
    </span>
  );
}

function WorkspaceSwitcher({ workspace, workspaces, section, restricted, guide }: ShellProps) {
  const name = workspace?.name ?? 'All projects';
  if (restricted) return <span className="truncate font-medium">{name}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Switch workspace"
        className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        <WorkspaceAvatar workspace={workspace} compact />
        <span className="max-w-40 truncate">{name}</span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" sideOffset={7} className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
          <DropdownMenuItem render={<a href="/" />} nativeButton={false} className="gap-2 px-2 py-2">
            <Boxes /> <span className="flex-1">All projects</span> {!workspace && <Check className="text-foreground" />}
          </DropdownMenuItem>
          {workspaces.map((item) => (
            <DropdownMenuItem
              key={item.slug}
              render={<a href={guide ? docsPath(item.slug) + guide : projectPath(item.slug, workspace ? section : 'overview')} />}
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

const globalPages = [
  { label: 'Overview', href: '/', icon: LayoutDashboard, section: 'overview' },
  { label: 'New project', href: '/?view=new', icon: Plus, section: 'new' },
  { label: 'Platform settings', href: '/?view=settings', icon: Server, section: 'platform' },
];

const available = (role: ShellProps['role'], key: string, restricted?: boolean) => {
  if (!role) return key !== 'team' || !restricted;
  if (role === 'support') return ['inbox','chat'].includes(key);
  if (['contacts','messages','segments','campaigns','reports'].includes(key)) return true;
  return role === 'editor' && ['templates','sequences','topics','events'].includes(key);
};

function Sidebar({ workspace, workspaces, section, guide, email, rail, restricted, role, dark, onDarkChange }: ShellProps & {
  rail: boolean;
  dark: boolean;
  onDarkChange: (dark: boolean) => void;
}) {
  const row = cn(
    'flex h-9 min-w-0 items-center gap-2.5 rounded-md text-[13px] text-foreground/85 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground',
    rail ? 'justify-center' : 'px-2.5',
  );
  const link = ({ section: target, label, icon: Icon }: typeof links[number], href: string) => (
    <a key={target} href={href} aria-current={section === target ? 'page' : undefined}
      title={rail ? label : undefined} aria-label={rail ? label : undefined} className={row}>
      <Icon className="size-4 shrink-0" strokeWidth={1.7} />{!rail && <span className="truncate">{label}</span>}
    </a>
  );
  const group = (title: string, items: string[]) => !items.some(key => available(role,key,restricted)) ? null : (
    <div>
      {!rail && <p className="mb-1 px-2.5 text-xs text-muted-foreground">{title}</p>}
      {items.filter(key => available(role,key,restricted)).map((key) => link(links.find(item => item.section === key)!, workspace ? projectPath(workspace.slug, key) : '/'))}
    </div>
  );
  return (
    <>
      {guide ? <DocsNav guide={guide} slug={workspace?.slug} row={row} /> : (
      <nav aria-label="Main navigation" className={cn('flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pt-4 pb-2', rail ? 'px-2' : 'px-2.5')}>
        {group('Workspace', workspace ? ['overview', 'inbox', 'chat', 'contacts', 'reports', 'messages'] : ['overview'])}
        {workspace ? (
          <>
            {group('Marketing', ['campaigns', 'segments', 'templates', 'sequences', 'events', 'topics'])}
            {group('Settings', ['team', 'integrations', 'domains', 'settings'])}
          </>
        ) : (
          <div>
            {!rail && <p className="mb-1 flex justify-between px-2.5 text-xs text-muted-foreground">Projects <span>{workspaces.length}</span></p>}
            {workspaces.map(item => (
              <a key={item.slug} className={row} href={projectPath(item.slug)} aria-label={item.name} title={rail ? item.name : item.domain}>
                <WorkspaceAvatar compact workspace={item} />
                {!rail && <span className="truncate">{item.name}</span>}
              </a>
            ))}
            {(!workspaces.length || section === 'new') && link(globalPages[1], globalPages[1].href)}
          </div>
        )}
        <div className="mt-auto">
          {!restricted && link(globalPages[2], globalPages[2].href)}
          <a href={docsPath(workspace?.slug) + 'start'} aria-label="Documentation" title="Documentation and integration guide" className={row}>
            <BookOpen className="size-4" />{!rail && 'Documentation'}
          </a>
        </div>
      </nav>)}
      <div className={cn('shrink-0 pb-[max(1rem,env(safe-area-inset-bottom))]', rail ? 'px-2' : 'px-2.5')}>
        <div className="border-t pt-3">
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Account menu" className={cn('flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring', rail && 'justify-center px-0')}>
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-xs font-medium uppercase">{email.slice(0, 1)}</span>
              {!rail && (
                <>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate text-[13px] font-medium">{restricted ? 'Project access' : 'Administrator'}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">{email}</span>
                  </span>
                  <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
                </>
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent side={rail ? 'right' : 'top'} className="w-56">
              <DropdownMenuGroup><DropdownMenuLabel className="truncate">{email}</DropdownMenuLabel></DropdownMenuGroup>
              <DropdownMenuSeparator />
              {!restricted && <DropdownMenuItem render={<a href="/?view=settings" />} nativeButton={false}><Settings /> Platform settings</DropdownMenuItem>}
              <DropdownMenuCheckboxItem checked={dark} onCheckedChange={onDarkChange} closeOnClick={false}>
                <Moon aria-hidden="true" /> Dark theme
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem render={<button type="submit" form="sign-out" />} nativeButton><LogOut /> Sign out</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </>
  );
}

export function DashboardContent({ detail, html, ref }: { detail?: boolean; html: string; ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      data-page-content
      className={cn('page-body min-w-0 w-full', detail && 'detail-page')}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function DashboardShell({ children, loading = false, onLinkClick, preferences, ...props }: ShellProps & {
  children: ReactNode;
  loading?: boolean;
  onLinkClick?: MouseEventHandler<HTMLDivElement>;
  preferences?: DashboardPreferences;
}) {
  const [workspaceRail, setRail] = useState(false);
  const [docsHidden, setDocsHidden] = useState(false);
  const guide = docs.find(item => item.id === props.guide);
  const rail = guide ? docsHidden : workspaceRail;
  const [menu, setMenu] = useState(false);
  const [dark, setDark] = useState(false);
  useEffect(() => {
    if (!preferences) return;
    setRail(preferences.isRail());
    setDark(preferences.isDark());
    return preferences.onThemeChange(setDark);
  }, [preferences]);
  function onDarkChange(value: boolean) {
    preferences?.setDark(value);
    setDark(value);
  }
  const { workspace, section, detailHeader } = props;
  const flowId = detailHeader?.flowId;
  useEffect(() => {
    setMenu(false);
  }, [loading, section, workspace?.slug, guide]);
  function toggleRail() {
    if (guide) return setDocsHidden(!docsHidden);
    preferences?.setRail(!rail);
    setRail(!rail);
  }
  const crumb = guide?.label ?? [...links, ...globalPages].find(item => item.section === section)?.label;
  const pages = workspace
    ? [...links.filter(item => available(props.role,item.section,props.restricted)).map(item => ({ label: item.label, href: projectPath(workspace.slug, item.section) })),
       ...(props.restricted ? [] : [{ label: 'All projects', href: '/' }, ...globalPages.slice(1)])]
    : globalPages;
  const destinations = [...pages, ...docs.map(doc => ({
    label: 'Docs · ' + doc.label, href: docsPath(workspace?.slug) + doc.id,
  }))];
  return (
    <div className={cn('flex min-h-dvh flex-col bg-background md:h-dvh md:overflow-hidden', flowId && 'h-dvh overflow-hidden')}
      onClick={event => {
        if (menu && (event.target as { closest?: (selector: string) => unknown }).closest?.('a[href]')) setMenu(false);
        onLinkClick?.(event);
      }}>
      <a href="#main" className="sr-only z-50 focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:rounded-lg focus:bg-background focus:p-2">Skip to content</a>
      <Sheet open={menu} onOpenChange={setMenu}>
        <SheetContent side="left" className="max-h-dvh w-72 gap-0 bg-sidebar p-0">
          <SheetTitle className="sr-only">Mailroom navigation</SheetTitle>
          <div className="flex h-13 shrink-0 items-center border-b px-4"><Brand /></div>
          {workspace && <div className="flex min-w-0 border-b px-2.5 py-2"><WorkspaceSwitcher {...props} /></div>}
          <Sidebar {...props} rail={false} dark={dark} onDarkChange={onDarkChange} />
        </SheetContent>
      </Sheet>
      <form id="sign-out" action="/logout" method="post" hidden />
      <header className={cn('sticky top-0 z-20 flex min-w-0 shrink-0 items-center gap-x-2 gap-y-2 border-b bg-background px-3 sm:px-4',
        detailHeader?.actionsHtml ? 'min-h-14 flex-wrap py-2' : 'h-14')}>
        <Button className="md:hidden" variant="ghost" size="icon-sm" aria-label="Open menu" onClick={() => setMenu(true)}><Menu /></Button>
        <div className="hidden shrink-0 items-center gap-2.5 md:flex">
          <Button className="text-muted-foreground" variant="ghost" size="icon-sm" aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleRail}><PanelLeft /></Button>
          <div className="flex items-center [&_img]:w-[7.25rem]"><Brand /></div>
          <span className="text-muted-foreground/60" aria-hidden="true">/</span>
        </div>
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <div className={cn('flex min-w-0 items-center gap-2', detailHeader && 'hidden lg:flex')}>
            <WorkspaceSwitcher {...props} />
            <span className="mr-1 text-muted-foreground/60" aria-hidden="true">/</span>
          </div>
          {guide && <a className="hidden shrink-0 items-center gap-2 text-muted-foreground hover:text-foreground sm:flex" href={docsPath(workspace?.slug) + 'start'}>
            Documentation <ChevronRight className="size-3.5" />
          </a>}
          {detailHeader?.back && (
            <>
              <a href={detailHeader.back.href} aria-label={detailHeader.back.label} className="shrink-0 text-muted-foreground hover:text-foreground">{crumb}</a>
              <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/60" />
            </>
          )}
          {flowId && detailHeader ? (
            <label aria-current="page" className="group flex min-w-0 items-center gap-1" title="Rename flow">
              <Input key={flowId} form="seq-form" id="sequence-name" name="name" aria-label="Flow name"
                defaultValue={detailHeader.title} disabled={loading} required pattern=".*\S.*"
                className="h-8 w-auto min-w-12 max-w-full field-sizing-content truncate rounded-md border-transparent bg-transparent px-1.5 font-medium shadow-none hover:bg-muted focus-visible:border-input focus-visible:ring-1 md:text-[13px] dark:bg-transparent"
                onKeyDown={event => {
                  if (event.key !== 'Enter' && event.key !== 'Escape') return;
                  event.preventDefault();
                  const input = event.currentTarget as unknown as { value: string; blur(): void };
                  if (event.key === 'Escape') input.value = detailHeader.title;
                  input.blur();
                }} />
              <Pencil aria-hidden="true" className="size-3 shrink-0 cursor-text text-muted-foreground group-focus-within:hidden" />
            </label>
          ) : detailHeader
            ? <span aria-current="page" className="min-w-0 truncate font-medium" title={detailHeader.title}>{detailHeader.title}</span>
            : <span aria-current="page" className="min-w-0 truncate font-medium">{crumb}</span>}
        </nav>
        {!detailHeader && <>
          <QuickJump workspaces={props.workspaces} workspace={workspace} pages={destinations} />
          {!guide && !props.restricted && section !== 'new' && (
            <a href="/?view=new" aria-label="New project" className={buttonVariants({className: 'h-8 w-8 rounded-md sm:w-auto'})}>
              <Plus className="size-4" /><span className="hidden sm:inline">New project</span>
            </a>
          )}
        </>}
        {detailHeader?.actionsHtml && (
          <div
            data-header-actions
            inert={loading || undefined}
            className={cn('ml-auto flex flex-wrap items-center justify-end gap-2', detailHeader.back && 'w-full sm:w-auto', loading && 'invisible')}
            dangerouslySetInnerHTML={{ __html: detailHeader.actionsHtml }}
          />
        )}
        <span className="sr-only" role="status" data-route-status>{loading ? 'Loading page…' : ''}</span>
        <div className="absolute inset-x-0 bottom-0 h-0.5 bg-muted" data-route-progress aria-hidden="true" hidden={!loading}>
          <div className="h-full w-1/3 rounded-full bg-primary motion-safe:animate-pulse" />
        </div>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1">
        <aside className={cn('hidden min-h-0 shrink-0 flex-col border-r bg-sidebar transition-[width] motion-reduce:transition-none md:flex', guide ? (docsHidden ? 'md:hidden' : 'w-60') : rail ? 'w-[3.75rem]' : 'w-[13.5rem]')}>
          <Sidebar {...props} rail={rail} dark={dark} onDarkChange={onDarkChange} />
        </aside>
        <div className="dashboard-surface flex min-h-0 min-w-0 flex-1 flex-col md:overflow-hidden">
          <main id="main" className={cn('min-w-0 flex-1 md:overflow-y-auto', flowId && 'min-h-0 overflow-hidden md:overflow-hidden')} aria-busy={loading || undefined}>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
