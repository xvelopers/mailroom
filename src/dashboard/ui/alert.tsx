import type { ComponentProps } from 'react';
import { cn } from 'cn';

export function Alert({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="alert" role="alert" className={cn('rounded-lg border px-3.5 py-2.5 text-sm', className)} {...props} />;
}
