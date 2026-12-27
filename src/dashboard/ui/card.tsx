import type { ComponentProps } from 'react';
import { cn } from 'cn';
import type { LucideIcon } from 'lucide-react';

export function Card({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="card" className={cn('min-w-0 rounded-xl border bg-card p-4 text-card-foreground', className)} {...props} />;
}

export function CardTitle({ className, icon: Icon, children, ...props }: ComponentProps<'h2'> & { icon?: LucideIcon }) {
  return (
    <h2 data-slot="card-title" className={cn('mb-3 text-base leading-snug font-semibold tracking-tight', Icon && 'flex items-center gap-2', className)} {...props}>
      {Icon ? <><Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />{children}</> : children}
    </h2>
  );
}
