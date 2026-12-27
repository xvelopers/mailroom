import type { ComponentProps } from 'react';
import { cn } from 'cn';

export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="skeleton" className={cn('h-3 max-w-full rounded-md bg-secondary motion-safe:animate-pulse', className)} {...props} />;
}
