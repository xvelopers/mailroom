import { useRef, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Button } from './ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from './ui/sheet';

type Options = { title: string; edit?: boolean; open?: boolean; returnTo?: string; wide?: boolean };

// Inert until the sheet opens. New and edit forms can share field IDs, and
// inputs in closed sheets never participate in validation or page hydration.
export function ResourceSheet({ children, ...options }: Options & { children: ReactNode }) {
  return (
    <div data-resource-sheet={JSON.stringify(options)}>
      <Button type="button" size="sm" variant={options.edit ? 'outline' : 'default'} aria-haspopup="dialog">
        {!options.edit && <Plus />}{options.title}
      </Button>
      <template>{children}</template>
    </div>
  );
}

export function ResourceDialog({ options, navigate, mount, firstField }: {
  options: Options;
  navigate: (href: string) => void;
  mount: (element: HTMLDivElement) => () => void;
  firstField: (element: HTMLDivElement) => HTMLElement | null;
}) {
  const { title, edit, open, returnTo, wide } = options;
  const body = useRef<HTMLDivElement | null>(null);
  return (
    <Sheet defaultOpen={open} onOpenChangeComplete={visible => { if (!visible && returnTo) navigate(returnTo); }}>
      <SheetTrigger render={<Button type="button" size="sm" variant={edit ? 'outline' : 'default'} />}>
        {!edit && <Plus />}{title}
      </SheetTrigger>
      <SheetContent side="right"
        initialFocus={type => type === 'touch' ? false : body.current && firstField(body.current)}
        className={'gap-0 shadow-none data-[side=right]:w-full ' +
          (wide ? 'data-[side=right]:sm:max-w-xl' : 'data-[side=right]:sm:max-w-md')}>
        <SheetHeader className="shrink-0 border-b px-5 pr-14">
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5" ref={element => {
          body.current = element;
          if (element) return mount(element);
        }} />
      </SheetContent>
    </Sheet>
  );
}
