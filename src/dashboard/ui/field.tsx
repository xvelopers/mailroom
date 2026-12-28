import type { ComponentProps } from 'react';
import { cn } from 'cn';
import { InfoTip } from './info-tip';

export function Field({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field" className={cn('grid min-w-0 gap-1.5', className)} {...props} />;
}

export function FieldLabel({ className, help, helpLabel, ...props }: ComponentProps<'label'> & { help?: string; helpLabel?: string }) {
  const label = <label data-slot="field-label" className={cn('text-sm font-medium', className)} {...props} />;
  if (!help) return label;
  const name = helpLabel ?? (typeof props.children === 'string' ? props.children : 'this field');
  return <div className="flex min-w-0 items-center gap-1">{label}<InfoTip label={name} text={help} /></div>;
}
