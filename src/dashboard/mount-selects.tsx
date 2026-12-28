import { createRoot, type Root } from 'react-dom/client';
import { SelectField } from './ui/select-field';

// Static dashboard fragments can be reused during in-place navigation. Swap a
// dedicated host in and out so an old React root cannot unmount the next field.
export function mountSelects(element: HTMLElement, roots: Root[], signal: AbortSignal) {
  for (const fallback of element.querySelectorAll<HTMLElement>('[data-form-select]')) {
    const source = fallback.querySelector('select');
    if (!source) continue;
    const host = document.createElement('div');
    host.className = fallback.className;
    const insert = source.hasAttribute('data-insert');
    const options = Array.from(source.options, (option, index) => ({
      value: insert && index ? String(index) : option.value,
      label: option.label,
      disabled: option.disabled,
    }));
    const root = createRoot(host);
    roots.push(root);
    fallback.replaceWith(host);
    signal.addEventListener(
      'abort',
      () => {
        if (!insert) source.value = host.querySelector('input')?.value ?? source.value;
        host.replaceWith(fallback);
      },
      { once: true },
    );
    root.render(
      <SelectField
        id={source.id || undefined}
        name={source.name || undefined}
        form={source.getAttribute('form') ?? undefined}
        aria-label={source.getAttribute('aria-label') ?? undefined}
        required={source.required}
        disabled={source.disabled}
        options={options}
        defaultValue={source.value}
        {...(insert && {
          // Saved replies can have identical bodies. Keep the picker on its prompt
          // so choosing the same item again inserts it a second time.
          value: '',
          onValueChange: (choice: string) => {
            if (!choice) return;
            source.selectedIndex = Number(choice);
            source.dispatchEvent(new Event('change'));
          },
        })}
      />,
    );
  }
}
