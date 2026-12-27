import { cn } from 'cn';
import { Card } from './ui/card';
import { Skeleton } from './ui/skeleton';

function Rows({ count = 5 }: { count?: number }) {
  return (
    <Card className="divide-y p-0">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-3.5">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={i % 2 ? 'w-2/3' : 'w-1/2'} />
            <Skeleton className="h-2.5 w-3/4 bg-muted" />
          </div>
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      ))}
    </Card>
  );
}

function Fields({ expanded = false }: { expanded?: boolean }) {
  return (
    <Card className="space-y-5">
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
    </Card>
  );
}

function Overview() {
  return (
    <>
      <div className="grid grid-cols-2 gap-4 @min-[49rem]/detail:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="space-y-3">
            <Skeleton className="w-20" />
            <Skeleton className="h-6 w-12" />
            <Skeleton className="h-2.5 w-24 bg-muted" />
          </Card>
        ))}
      </div>
      <div className="grid gap-4 @min-[49rem]/detail:grid-cols-[minmax(0,1.8fr)_minmax(19rem,1fr)]">
        <Card>
          <Skeleton className="h-4 w-32" />
          <div className="mt-8 flex h-44 items-end justify-around gap-3">
            {['h-1/3', 'h-1/2', 'h-2/3', 'h-1/2', 'h-3/4', 'h-2/3', 'h-full'].map((height, i) => (
              <Skeleton key={i} className={cn('max-w-16 flex-1', height)} />
            ))}
          </div>
        </Card>
        <Rows count={4} />
      </div>
      <Rows count={3} />
    </>
  );
}

type SkeletonProps = { section: string; record?: boolean };

function PagePanels({ section, record }: SkeletonProps) {
  if (section === 'overview') return <Overview />;
  if (section === 'new') return <Fields expanded />;
  if (section === 'settings') {
    return <div className="grid items-start gap-4 @min-[56rem]/detail:grid-cols-2"><Fields /><Fields /></div>;
  }
  if (section === 'messages' || section === 'domains') return <Rows count={8} />;
  return (
    <div className="grid items-start gap-4 @min-[52rem]/detail:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      {record ? <Card className="space-y-4"><Skeleton className="w-36" /><Skeleton className="h-72 bg-muted" /></Card> : <Rows count={7} />}
      <Fields />
    </div>
  );
}

export function DashboardSkeleton({ section, record }: SkeletonProps) {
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
      <div className="card-grid"><PagePanels section={section} record={record} /></div>
    </div>
  );
}
