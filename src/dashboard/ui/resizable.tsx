import type { ComponentProps } from 'react';
import { GripVertical } from 'lucide-react';
import { cn } from 'cn';
import { Group, Panel, Separator } from 'react-resizable-panels';

export function ResizablePanelGroup(props: ComponentProps<typeof Group>) {
  return <Group data-slot="resizable-panel-group" {...props} />;
}

export function ResizablePanel(props: ComponentProps<typeof Panel>) {
  return <Panel data-slot="resizable-panel" {...props} />;
}

export function ResizableHandle({ className, ...props }: ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn('relative flex w-px cursor-col-resize items-start justify-center bg-border outline-none focus-visible:bg-ring focus-visible:ring-2 focus-visible:ring-ring data-[separator=active]:bg-ring', className)}
      {...props}
    >
      <div className="sticky top-24 z-10 mt-24 flex h-6 w-3 items-center justify-center rounded-full border bg-background text-muted-foreground">
        <GripVertical aria-hidden="true" className="size-3" />
      </div>
    </Separator>
  );
}
