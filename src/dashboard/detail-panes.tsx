import { useEffect, useRef, useState } from 'react';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './ui/resizable';

type DetailPanesProps = {
  primary: string;
  sidebar: string;
  sidebarLabel?: string;
  wideSidebar?: boolean;
  observeStacking?: (group: HTMLDivElement, divider: HTMLDivElement, update: (stacked: boolean) => void) => () => void;
};

export function DetailPanes({ primary, sidebar, sidebarLabel, wideSidebar, observeStacking }: DetailPanesProps) {
  const group = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);

  useEffect(() => {
    const element = group.current;
    const divider = handle.current;
    if (element && divider && observeStacking) return observeStacking(element, divider, setStacked);
  }, [observeStacking]);

  return (
    <ResizablePanelGroup
      id="detail-panes"
      orientation="horizontal"
      className="detail-columns"
      elementRef={group}
      disabled={stacked}
      style={{ height: 'auto', overflow: 'visible' }}
    >
      <ResizablePanel id="detail-main-pane" defaultSize={wideSidebar ? '60%' : '67%'} minSize="24rem" style={{ overflow: 'visible' }}>
        <div className="detail-primary detail-stack" dangerouslySetInnerHTML={{ __html: primary }} />
      </ResizablePanel>
      <ResizableHandle id="detail-pane-divider" aria-label="Resize detail panes" elementRef={handle} />
      <ResizablePanel id="detail-sidebar-pane" defaultSize={wideSidebar ? '40%' : '33%'} minSize="16rem" style={{ overflow: 'visible' }}>
        <aside className="detail-sidebar" aria-label={sidebarLabel} dangerouslySetInnerHTML={{ __html: sidebar }} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
