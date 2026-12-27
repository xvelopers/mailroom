import type { ComponentProps } from 'react';
import { Check } from 'lucide-react';
import { cn } from 'cn';

// Keep native form submission and keyboard controls on server-rendered pages.
export function Checkbox({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  return (
    <span className="relative inline-grid size-4 shrink-0 place-items-center align-middle">
      <input {...props} type="checkbox" data-slot="checkbox" className={cn(
        'peer size-4 cursor-pointer appearance-none rounded-[5px] border border-input bg-background outline-none transition-colors checked:border-primary checked:bg-primary focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )} />
      <Check aria-hidden="true" strokeWidth={3} className="pointer-events-none absolute hidden size-3 text-primary-foreground peer-checked:block" />
    </span>
  );
}
