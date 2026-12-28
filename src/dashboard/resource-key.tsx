import { ChevronRight } from 'lucide-react';
import type { ResourceKind } from '../lib/resource-key';
import { Button } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';

export function KeySettings({ kind, taken, initial = '' }: { kind: ResourceKind; taken: string[]; initial?: string }) {
  const project = kind === 'project';
  const id = project ? 'project-slug' : 'field-key';
  return (
    <details className="group min-w-0 text-sm" open={initial ? true : undefined}
      data-auto-key={kind} data-used-keys={JSON.stringify(taken)}>
      <summary className="flex items-center gap-1.5 text-[13px]">
        <ChevronRight className="size-3.5 group-open:rotate-90" />Advanced settings
      </summary>
      <Field className="mt-3">
        <FieldLabel htmlFor={id} help="Links and integrations use this identifier. It stays the same when you rename the resource.">
          {project ? 'Project slug' : 'Key'} (optional)
        </FieldLabel>
        <Input id={id} name={project ? 'slug' : 'key'} defaultValue={initial} autoComplete="off" spellCheck={false}
          placeholder="Generated from name" maxLength={100} pattern={'[a-zA-Z0-9][a-zA-Z0-9._\\-]*'} />
        <p className="text-xs leading-relaxed text-muted-foreground">Leave blank to generate from the name. Duplicate names get a number.</p>
      </Field>
    </details>
  );
}

export function ResourceKey({ kind, value }: { kind: ResourceKind; value: string }) {
  const id = 'resource-' + kind + '-' + value;
  const label = kind === 'project' ? 'project slug' : kind + ' key';
  return (
    <span className="inline-flex max-w-full items-center gap-1 text-xs text-muted-foreground">
      <code id={id} className="min-w-0 truncate" title={value}>{value}</code>
      <Button type="button" size="xs" variant="ghost" className="shrink-0" data-copy={id} aria-label={'Copy ' + label}>Copy</Button>
    </span>
  );
}
