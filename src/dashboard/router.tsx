import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  createRootRouteWithContext, createRoute, createRouter, Outlet, useLocation, useRouter, useRouterState,
  type ParsedLocation, type RouterHistory,
} from '@tanstack/react-router';
import type { DashboardPage } from './page-data';
import { DashboardSkeleton } from './loading';
import { MailWorkspace } from './mail-workspace';
import { DashboardContent, DashboardShell, type DashboardPreferences, type ShellProps } from './shell';
import { Button } from './ui/button';

type DashboardRouterContext = {
  initialShell: ShellProps;
  loadPage: (href: string, signal: AbortSignal) => Promise<DashboardPage>;
  /** `refresh` reloads the current page's data in place (no navigation, scroll kept). */
  mountPage?: (content: HTMLDivElement, refresh: () => Promise<void>, navigate: (href: string) => void) => () => void;
  updateTitle?: (title: string) => void;
  getLinkDestination?: (event: MouseEvent<HTMLDivElement>) => string | undefined;
  preferences?: DashboardPreferences;
};

const rootRoute = createRootRouteWithContext<DashboardRouterContext>()({ component: DashboardLayout });
const pageOptions = {
  validateSearch: (search: Record<string, unknown>) => search,
  loaderDeps: ({ search }: { search: Record<string, unknown> }) => search,
  shouldReload: ({ cause }: { cause: string }) => cause === 'enter',
  loader: ({ location, context, abortController }: {
    location: ParsedLocation;
    context: DashboardRouterContext;
    abortController: AbortController;
  }) => context.loadPage(location.href, abortController.signal),
  pendingComponent: DashboardRouteLoading,
  errorComponent: DashboardRouteError,
};
const overview = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  ...pageOptions,
  component: function OverviewRoute() {
    return <DashboardRouteContent page={overview.useLoaderData()} />;
  },
});
const documentation = createRoute({
  getParentRoute: () => rootRoute,
  path: '/docs/$guide',
  ...pageOptions,
  component: function DocumentationRoute() {
    return <DashboardRouteContent page={documentation.useLoaderData()} />;
  },
});
const project = createRoute({
  getParentRoute: () => rootRoute,
  path: '/p/$',
  ...pageOptions,
  component: function ProjectRoute() {
    return <DashboardRouteContent page={project.useLoaderData()} />;
  },
});
// Keep the successful match mounted during folder, search, history and reader transitions.
// The inbox renders its own busy indicator while its request is in flight.
const inbox = createRoute({
  getParentRoute: () => rootRoute,
  path: '/p/$slug/inbox/{-$messageId}',
  ...pageOptions,
  pendingMs: Infinity,
  component: function InboxRoute() {
    return <DashboardRouteContent page={inbox.useLoaderData()} />;
  },
});
const routeTree = rootRoute.addChildren([overview, inbox, project, documentation]);

function DashboardRouteLoading() {
  const { pathname, search } = useLocation();
  const [, , , section, record] = pathname.split('/');
  const view = typeof search.view === 'string' ? search.view : 'overview';
  if (pathname.startsWith('/docs/') || section === 'docs') return <DashboardSkeleton section="docs" />;
  if (section === 'inbox' && (record === 'delivery' || view === 'setup' || search.review_mx)) {
    return <DashboardSkeleton section="settings" />;
  }
  return <DashboardSkeleton section={section || view} record={Boolean(record)} />;
}

function DashboardRouteContent({ page }: { page: DashboardPage }) {
  const { mountPage } = rootRoute.useRouteContext();
  const router = useRouter();
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (content.current) return mountPage?.(content.current, () => router.invalidate(), (href: string) => {
      if (href !== router.state.location.href) void router.navigate({ href });
    });
  }, [mountPage, page, router]);

  if (page.mail) {
    return (
      <div ref={content} data-page-content className="page-body min-w-0 w-full detail-page">
        <MailWorkspace key={page.mail.view.slug} mail={page.mail} readerHtml={page.html} />
      </div>
    );
  }
  return <DashboardContent ref={content} detail={page.shell.detail} html={page.html} />;
}

function DashboardLayout() {
  const router = useRouter();
  const { initialShell, preferences, getLinkDestination, updateTitle } = rootRoute.useRouteContext();
  const page = useRouterState({ select: (state) => state.matches.at(-1)?.loaderData as DashboardPage | undefined });
  // Match the visible fallback, leaving fast requests and in-place refreshes alone.
  const loading = useRouterState({ select: (state) => state.matches.at(-1)?.status === 'pending'
    || (state.isLoading && state.location.href !== state.resolvedLocation?.href && state.location.pathname.split('/')[3] === 'inbox') });
  const [previousShell, setPreviousShell] = useState(initialShell);

  useEffect(() => {
    if (!page) return;
    setPreviousShell(page.shell);
    updateTitle?.(page.title);
  }, [page, updateTitle]);

  return (
    <DashboardShell
      {...(page?.shell ?? previousShell)}
      loading={loading}
      preferences={preferences}
      onLinkClick={(event) => {
        const href = getLinkDestination?.(event);
        if (!href) return;
        event.preventDefault();
        void router.navigate({ href });
      }}
    >
      <Outlet />
    </DashboardShell>
  );
}

function DashboardRouteError() {
  const router = useRouter();
  return (
    <div role="alert" className="section-header">
      <div>
        <h1 className="text-xl font-semibold">Couldn’t load this page</h1>
        <p className="mt-1 text-[13px] text-muted-foreground">Try opening the page again.</p>
      </div>
      <Button onClick={() => void router.invalidate()}>Try again</Button>
    </div>
  );
}

export function createDashboardRouter(context: DashboardRouterContext, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context,
    history,
    defaultPreload: false,
    defaultPendingMs: 160,
    defaultPendingMinMs: 0,
    defaultGcTime: 0,
    defaultStaleReloadMode: 'blocking',
    scrollToTopSelectors: ['#main'],
  });
}
