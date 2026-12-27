import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Autocomplete } from '@base-ui/react/autocomplete';
import { Dialog } from '@base-ui/react/dialog';
import { ArrowRight, Boxes, FileText, Search, X } from 'lucide-react';
import type { Workspace } from './shell';
import { Button } from './ui/button';
import { Input } from './ui/input';

type Result = { label: string; href: string; domain?: string };

export function QuickJump({ workspaces, workspace, pages }: {
  workspaces: Workspace[];
  workspace?: Workspace;
  pages: { label: string; href: string }[];
}) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // This component also renders in a Worker, which has no DOM typings.
    const target = globalThis as EventTarget;
    function shortcut(event: Event) {
      const { key, ctrlKey, metaKey, altKey, repeat } = event as Event & KeyboardEvent;
      if (event.defaultPrevented || altKey || !(ctrlKey || metaKey) || key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (!repeat) setOpen((value) => !value);
    }
    target.addEventListener('keydown', shortcut);
    return () => target.removeEventListener('keydown', shortcut);
  }, []);

  const groups = [
    { label: workspace ? `Pages in ${workspace.name}` : 'Pages', items: pages },
    { label: 'Projects', items: workspaces.map(({ slug, name, domain }) => ({
      label: name, domain, href: `/p/${encodeURIComponent(slug)}`,
    })) },
  ].filter((group) => group.items.length > 0);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        aria-label="Find a page or project"
        aria-keyshortcuts="Control+k Meta+k"
        render={<Button variant="outline" size="sm" className="h-8 w-48 gap-2 rounded-md font-normal text-muted-foreground max-lg:w-8 max-lg:px-0 lg:w-56" />}
      >
        <Search className="size-3.5" />
        <span className="hidden lg:inline">Find a page…</span>
        <kbd className="ml-auto hidden rounded border bg-muted/50 px-1 text-[10px] lg:inline">Ctrl K</kbd>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 dark:bg-black/50" />
        <Dialog.Popup initialFocus={input} className="fixed inset-x-3 top-[8dvh] z-50 mx-auto max-w-lg overflow-hidden rounded-xl border bg-popover text-sm text-popover-foreground outline-none sm:top-[15dvh]">
          <Dialog.Title className="sr-only">Find a page or project</Dialog.Title>
          <Autocomplete.Root
            inline open autoHighlight="always" keepHighlight items={groups}
            itemToStringValue={(item: Result) => item.domain ? `${item.label} ${item.domain}` : item.label}
          >
            <div className="flex items-center gap-2 border-b px-3 py-1.5">
              <Search className="size-4 shrink-0 text-muted-foreground" />
              <Autocomplete.Input ref={input} aria-label="Search pages and projects" placeholder="Search pages and projects…"
                render={<Input className="border-0 bg-transparent px-0 focus-visible:ring-0" />} />
              <Dialog.Close aria-label="Close search" render={<Button variant="ghost" size="icon-sm" />}><X /></Dialog.Close>
            </div>
            <Autocomplete.Empty className="text-center text-muted-foreground not-empty:py-8">No matching pages or projects.</Autocomplete.Empty>
            <Autocomplete.List className="max-h-[min(55dvh,23rem)] overflow-y-auto overscroll-contain p-1.5 empty:hidden">
              {(group: typeof groups[number]) => (
                <Autocomplete.Group key={group.label} items={group.items}>
                  <Autocomplete.GroupLabel className="truncate px-2.5 py-2 text-xs font-medium text-muted-foreground">{group.label}</Autocomplete.GroupLabel>
                  <Autocomplete.Collection>
                    {(item: Result) => (
                      <Autocomplete.Item key={item.href} value={item} render={<a href={item.href} />}
                        onClick={() => setOpen(false)}
                        className="group flex items-center gap-2.5 rounded-md px-2.5 py-2 outline-none data-highlighted:bg-muted">
                        {item.domain ? <Boxes className="size-4 shrink-0 text-muted-foreground" /> : <FileText className="size-4 shrink-0 text-muted-foreground" />}
                        <span className="truncate">{item.label}</span>
                        {item.domain && <span className="truncate text-xs text-muted-foreground">{item.domain}</span>}
                        <ArrowRight className="ml-auto size-3.5 shrink-0 text-muted-foreground opacity-0 group-data-highlighted:opacity-100" />
                      </Autocomplete.Item>
                    )}
                  </Autocomplete.Collection>
                </Autocomplete.Group>
              )}
            </Autocomplete.List>
          </Autocomplete.Root>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
