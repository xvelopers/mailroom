import type { ComponentProps } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from 'cn';

// Server-rendered page fragments still submit if the client script is unavailable.
// The page runtime replaces the whole fallback with the same SelectField used in live React views.
export function FormSelect({ className, ...props }: ComponentProps<'select'>) {
  return (
    <div data-form-select className={cn('relative min-w-0 max-w-full', className)}>
      <select className="h-9 w-full min-w-0 appearance-none rounded-lg border border-input bg-background pr-7 pl-2.5 text-sm" {...props} />
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}
