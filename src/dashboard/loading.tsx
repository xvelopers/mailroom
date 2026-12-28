import { cn } from 'cn';
import { Skeleton } from './ui/skeleton';

function Rows({ count = 5 }: { count?: number }) {
  return (
    <div className="min-w-0 divide-y">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-(--page-gutter) py-3.5">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={i % 2 ? 'w-2/3' : 'w-1/2'} />
            <Skeleton className="h-2.5 w-3/4 bg-muted" />
          </div>
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}

function Fields({ expanded = false, className }: { expanded?: boolean; className?: string }) {
  return (
    <div className={cn('min-w-0 space-y-5 px-(--page-gutter) py-5', className)}>
      <Skeleton className="h-4 w-32" />
      <div className={cn('grid gap-4', expanded && '@min-[40rem]/detail:grid-cols-2')}>
        {Array.from({ length: expanded ? 4 : 3 }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="w-20" />
            <Skeleton className="h-9 bg-muted" />
          </div>
        ))}
      </div>
      <Skeleton className="h-8 w-24" />
    </div>
  );
}

function PanelHeading() {
  return <div className="flex min-h-13 items-center border-b px-(--page-gutter)"><Skeleton className="h-4 w-32" /></div>;
}

function Overview() {
  return (
    <>
      <div className="overview-metrics">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="space-y-3">
            <Skeleton className="w-20" />
            <Skeleton className="h-6 w-12" />
            <Skeleton className="h-2.5 w-24 bg-muted" />
          </div>
        ))}
      </div>
      <div className="overview-panels">
        <div className="min-w-0">
          <PanelHeading />
          <div className="mt-8 mb-5 flex h-48 items-end justify-around gap-3 px-(--page-gutter) @min-[49rem]/detail:h-56">
            {['h-1/3', 'h-1/2', 'h-2/3', 'h-1/2', 'h-3/4', 'h-2/3', 'h-full'].map((height, i) => (
              <Skeleton key={i} className={cn('max-w-16 flex-1', height)} />
            ))}
          </div>
        </div>
        <div className="min-w-0"><PanelHeading /><Rows count={4} /></div>
      </div>
      <PanelHeading />
      <div className="border-b"><Rows count={3} /></div>
    </>
  );
}

type SkeletonProps = { section: string; record?: boolean };

function InboxSkeleton({ record }: { record?: boolean }) {
  return (
    <div data-route-skeleton aria-hidden="true" data-reading={record || undefined} className="mail-workspace pointer-events-none">
      <div className="mail-toolbar">
        <Skeleton className="h-5 w-16 shrink-0" />
        <Skeleton className="h-8 min-w-0 max-w-md flex-1" />
        <div className="ml-auto flex shrink-0 gap-2">
          <Skeleton className="size-8" />
          <Skeleton className="size-8" />
        </div>
      </div>
      <div className="mail-columns">
        <div className="mail-folders">
          <div className="space-y-5 px-4 py-5">
            {['w-16', 'w-20', 'w-14'].map((width) => (
              <div key={width} className="flex items-center gap-2.5">
                <Skeleton className="size-4" />
                <Skeleton className={width} />
                <Skeleton className="ml-auto h-4 w-5" />
              </div>
            ))}
          </div>
        </div>
        <div className="mail-list">
          <div className="divide-y">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="flex gap-3 px-4 py-4">
                <Skeleton className="size-8 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center justify-between">
                    <Skeleton className={i % 2 ? 'w-1/3' : 'w-1/2'} />
                    <Skeleton className="h-2.5 w-9" />
                  </div>
                  <Skeleton className={i % 2 ? 'w-3/4' : 'w-2/3'} />
                  <Skeleton className="h-2.5 w-11/12 bg-muted" />
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="mail-reader">
          {record ? (
            <>
              <div className="flex items-center gap-2 border-b px-(--page-gutter) py-3">
                <Skeleton className="mr-auto h-5 w-1/2" />
                {[0, 1, 2].map((i) => <Skeleton key={i} className="size-7 shrink-0" />)}
              </div>
              <div className="space-y-7 px-(--page-gutter) py-5">
                <div className="flex items-center gap-3">
                  <Skeleton className="size-10 shrink-0 rounded-full" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="w-32" />
                    <Skeleton className="h-2.5 w-48" />
                  </div>
                </div>
                <div className="space-y-3">
                  {['w-1/4', 'w-11/12', 'w-full', 'w-5/6', 'w-3/5'].map((width) => <Skeleton key={width} className={width} />)}
                </div>
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3">
              <Skeleton className="h-8 w-10" />
              <Skeleton className="w-32" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PagePanels({ section, record }: SkeletonProps) {
  if (section === 'docs') return (
    <div className="space-y-4 px-(--page-gutter) py-7">
      <Skeleton className="h-4 w-4/5" /><Skeleton className="mt-8 h-5 w-56" />
      <Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
  if (section === 'overview') return <Overview />;
  if (section === 'new') return <Fields expanded className="border-b" />;
  if (section === 'settings') {
    return <div className="settings-panels"><Fields /><Fields className="@min-[56rem]/detail:border-l" /></div>;
  }
  if (!record && ['messages', 'domains', 'templates', 'sequences', 'events', 'topics', 'campaigns', 'segments'].includes(section)) {
    return <div className="border-b"><Rows count={8} /></div>;
  }
  return (
    <div className={cn('grid grid-cols-1 border-b', section === 'templates' && record
      ? '@min-[52rem]/detail:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'
      : '@min-[52rem]/detail:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')}>
      {record ? (
        <div className="min-w-0 space-y-4 px-(--page-gutter) py-5">
          <Skeleton className="w-36" />
          <Skeleton className="h-72 bg-muted" />
        </div>
      ) : <Rows count={7} />}
      <Fields className="border-t bg-muted/55 @min-[52rem]/detail:border-t-0 @min-[52rem]/detail:border-l" />
    </div>
  );
}

export function DashboardSkeleton({ section, record }: SkeletonProps) {
  if (section === 'inbox') return <InboxSkeleton record={record} />;
  return (
    <div data-route-skeleton aria-hidden="true" className="pointer-events-none w-full min-w-0">
      <div className="section-header">
        <div className="min-w-0 flex-1 space-y-2">
          {section === 'overview' && <Skeleton className="h-2.5 w-20" />}
          <Skeleton className="h-6 w-40" />
          <Skeleton className="w-72" />
        </div>
        <Skeleton className="hidden h-8 w-24 sm:block" />
      </div>
      <PagePanels section={section} record={record} />
    </div>
  );
}
