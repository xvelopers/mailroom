import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { buttonVariants } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { DetailPanes } from './detail-panes';

export type DetailLayoutProps = {
  metadata?: ReactNode;
  updated?: ReactNode;
  notice?: ReactNode;
  sidebar?: ReactNode;
  sidebarLabel?: string;
  wideSidebar?: boolean;
  children: ReactNode;
};

export function DetailLayout({ metadata, updated, notice, sidebar, sidebarLabel, wideSidebar, children }: DetailLayoutProps) {
  return (
    <div className="detail-layout">
      {(metadata || updated) && (
        <div className="detail-metadata">
          {metadata && <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">{metadata}</div>}
          {updated && <div className="text-xs">{updated}</div>}
        </div>
      )}
      {notice && <div className="detail-notice">{notice}</div>}
      {sidebar ? (
        <div className="detail-panes" data-detail-panes={wideSidebar ? 'wide' : 'regular'}>
          <DetailPanes primary={renderToString(children)} sidebar={renderToString(sidebar)} sidebarLabel={sidebarLabel} wideSidebar={wideSidebar} />
        </div>
      ) : <div className="detail-primary detail-stack">{children}</div>}
    </div>
  );
}

export function DetailBlock({ title, id, icon, children }: { title: string; id?: string; icon?: LucideIcon; children: ReactNode }) {
  return (
    <Card id={id} tabIndex={id ? -1 : undefined} className="space-y-3 scroll-mt-24 md:scroll-mt-16">
      <CardTitle icon={icon}>{title}</CardTitle>
      {children}
    </Card>
  );
}

export function DetailJumpLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'detail-sidebar-jump')}>{children}</a>;
}
