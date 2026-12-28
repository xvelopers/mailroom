import { useEffect, useRef, useState } from 'react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from './select';

type Choice = { value: string; label: string; disabled?: boolean };
type Props = {
  id?: string;
  name?: string;
  form?: string;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  'aria-label'?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (next: string) => void;
  options: Choice[];
  group?: { label: string; options: Choice[] };
};

function items(options: Choice[]) {
  return options.map((option) => (
    <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
      {option.label}
    </SelectItem>
  ));
}

export function SelectField({
  options,
  group,
  id,
  autoFocus,
  value,
  defaultValue,
  onValueChange,
  'aria-label': label,
  ...field
}: Props) {
  const [local, setLocal] = useState(defaultValue ?? options[0]?.value ?? '');
  const selected = value ?? local;
  const input = useRef<HTMLInputElement & EventTarget>(null);
  const previous = useRef(selected);

  // The inbox and sequence editor read FormData. Notify them only after the
  // Base UI input has committed the new value and only for a user change.
  useEffect(() => {
    if (previous.current === selected) return;
    previous.current = selected;
    if (field.name && value === undefined) {
      input.current?.dispatchEvent(new CustomEvent('mailroom-select', { bubbles: true }));
    }
  }, [selected, field.name, value]);

  return (
    <Select<string>
      {...field}
      inputRef={input}
      items={group ? [...options, ...group.options] : options}
      value={selected}
      onValueChange={(next) => {
        if (next === null) return;
        if (value === undefined) setLocal(next);
        onValueChange?.(next);
      }}
    >
      <SelectTrigger id={id} autoFocus={autoFocus} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>{items(options)}</SelectGroup>
        {group && (
          <SelectGroup>
            <SelectLabel>{group.label}</SelectLabel>
            {items(group.options)}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
}
