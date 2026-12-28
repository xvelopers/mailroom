import { Info } from 'lucide-react';
import { buttonVariants } from './button';

// The same trigger works in server-rendered forms and interactive editors.
export function InfoTip({ label, text }: { label: string; text: string }) {
  return (
    <button
      type="button"
      data-slot="info-tip"
      data-info-tip={text}
      data-info-label={label}
      aria-label={`About ${label}`}
      aria-description={text}
      className={buttonVariants({
        variant: 'ghost',
        size: 'icon-xs',
        className: 'size-5 rounded-full align-middle text-muted-foreground hover:text-foreground [&_svg]:size-3.5 pointer-coarse:size-7',
      })}
    >
      <Info aria-hidden="true" className="size-3.5" />
    </button>
  );
}
