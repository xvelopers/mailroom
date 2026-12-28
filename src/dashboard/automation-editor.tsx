import { useState, type KeyboardEvent } from 'react';
import { duration, operators, validateCondition, type Condition, type StepInput } from '../lib/automation';
import { isKey } from '../lib/util';
import { Alert } from './ui/alert';
import { Button, buttonVariants } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { SelectField } from './ui/select-field';

export type StepKind = 'email' | 'condition' | 'wait';
type EditorProps = {
  id: string;
  step?: StepInput;
  initialKind: StepKind;
  initialDelay: string;
  canBranch: boolean;
  events: string[];
  exits: string[];
  templates: { key: string; name: string }[];
  templatesUrl: string;
  onCancel: () => void;
  onApply: (value: StepInput) => void;
  onRemove: () => void;
};

function value(event: { currentTarget: EventTarget }) {
  return (event.currentTarget as EventTarget & { value: string }).value;
}

export function AutomationEditor({ id, step, initialKind, initialDelay, canBranch, events, exits,
  templates, templatesUrl, onCancel, onApply, onRemove }: EditorProps) {
  const [kind, setKind] = useState(initialKind);
  const [template, setTemplate] = useState(step?.template ?? '');
  const [variant, setVariant] = useState(step?.variant_from ?? '');
  const [delay, setDelay] = useState(String(step?.delay ?? (kind === 'email' ? initialDelay : '0')));
  const [source, setSource] = useState<Condition['source']>(step?.condition?.source ?? 'contact');
  const [field, setField] = useState(step?.condition?.field ?? '');
  const [operator, setOperator] = useState<Condition['operator']>(step?.condition?.operator ?? 'equals');
  const [expected, setExpected] = useState(String(step?.condition?.value ?? ''));
  const [event, setEvent] = useState(step?.wait_for?.event ?? '');
  const [timeout, setTimeoutValue] = useState(String(step?.wait_for?.timeout ?? '1d'));
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const selectedTemplate = templates.some((t) => t.key === template);

  function apply() {
    try {
      const base = { id: step?.id, delay: duration(delay) };
      if (kind === 'email') {
        if (!selectedTemplate) throw new Error('Choose an updates template.');
        if (variant.trim() && !isKey(variant.trim())) throw new Error('Use a valid user attribute for the template version.');
        onApply({ ...base, template, variant_from: variant.trim() || null });
      } else {
        const branches = { ...base, then: step?.then ?? [], else: step?.else ?? [] };
        if (kind === 'condition') {
          const condition = validateCondition({ source, field: field.trim(), operator, value: expected });
          onApply({ ...branches, condition });
        } else {
          if (!events.includes(event)) throw new Error('Choose a declared event.');
          if (exits.includes(event)) throw new Error('This event stops the sequence. Remove it from stop events first.');
          const minutes = duration(timeout);
          if (!minutes) throw new Error('Wait for at least one minute.');
          onApply({ ...branches, wait_for: { event, timeout: minutes } });
        }
      }
    } catch (issue) {
      setError((issue as Error).message);
    }
  }

  function handleKey(event: KeyboardEvent<HTMLElement>) {
    const target = event.target as { closest?: (selector: string) => unknown };
    if (event.defaultPrevented || target.closest?.('[role=listbox], [aria-expanded=true]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter' && (event.target as { tagName?: string }).tagName === 'INPUT') {
      event.preventDefault();
      apply();
    }
  }

  const label = kind === 'condition' ? 'condition' : kind === 'wait' ? 'event wait' : 'email';
  return (
    <section id={id} aria-labelledby={id + '-heading'} className="mt-2 grid min-w-0 gap-3 border-y bg-muted/40 p-3" onKeyDown={handleKey}>
      <h3 id={id + '-heading'}>{step ? 'Edit' : 'Add'} {label}</h3>
      {!step && canBranch && (
        <Field>
          <FieldLabel htmlFor="sequence-kind">Step type</FieldLabel>
          <SelectField id="sequence-kind" autoFocus value={kind} onValueChange={next => {
            setKind(next as StepKind);
            setError('');
          }} options={[
            { value: 'email', label: 'Send email' },
            { value: 'condition', label: 'If / else' },
            { value: 'wait', label: 'Wait for event' },
          ]} />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="sequence-email-delay">Delay before this step</FieldLabel>
        <Input id="sequence-email-delay" value={delay} onChange={(e) => setDelay(value(e))} placeholder="1d" />
        <span className="text-xs text-muted-foreground">Use 0 for immediately, or a delay like 30m, 2h, or 1d.</span>
      </Field>
      {kind === 'email' && <>
        <Field>
          <FieldLabel htmlFor="sequence-email-template">Email template</FieldLabel>
          <SelectField id="sequence-email-template" autoFocus={!!step || !canBranch} value={selectedTemplate ? template : ''}
            onValueChange={setTemplate} options={[
              { value: '', label: 'Choose a template…' },
              ...templates.map(t => ({ value: t.key, label: t.name + ' (' + t.key + ')' })),
            ]} />
          {selectedTemplate && <a className={buttonVariants({ variant: 'link', size: 'xs', className: 'h-auto justify-self-start px-0 whitespace-normal underline' })}
            target="_blank" rel="noopener" href={templatesUrl + '/' + encodeURIComponent(template)}>Open template in a new tab</a>}
        </Field>
        <Field>
          <FieldLabel htmlFor="sequence-email-variant">Version from a contact attribute (optional)</FieldLabel>
          <Input id="sequence-email-variant" value={variant} onChange={(e) => setVariant(value(e))} placeholder="onboarding_state" />
        </Field>
      </>}
      {kind === 'condition' && <>
        <Field>
          <FieldLabel htmlFor="rule-source">Compare</FieldLabel>
          <SelectField id="rule-source" autoFocus={!!step} value={source}
            onValueChange={next => setSource(next as Condition['source'])} options={[
              { value: 'contact', label: 'Current contact attribute' },
              { value: 'event', label: 'Trigger event property' },
            ]} />
        </Field>
        <Field>
          <FieldLabel htmlFor="rule-field">Field name</FieldLabel>
          <Input id="rule-field" placeholder="plan" value={field} onChange={(e) => setField(value(e))} />
        </Field>
        <Field>
          <FieldLabel htmlFor="rule-test">Comparison</FieldLabel>
          <SelectField id="rule-test" value={operator} onValueChange={next => setOperator(next as Condition['operator'])}
            options={Object.entries(operators).map(([value, label]) => ({ value, label }))} />
        </Field>
        {operator !== 'exists' && operator !== 'not_exists' && (
          <Field>
            <FieldLabel htmlFor="rule-value">Value</FieldLabel>
            <Input id="rule-value" placeholder="pro" value={expected} onChange={(e) => setExpected(value(e))} />
          </Field>
        )}
      </>}
      {kind === 'wait' && <>
        <Field>
          <FieldLabel htmlFor="wait-event">Wait for this contact to trigger</FieldLabel>
          <SelectField id="wait-event" autoFocus={!!step} value={event} onValueChange={setEvent}
            options={[
              { value: '', label: 'Choose a declared event…' },
              ...events.map(name => ({ value: name, label: name, disabled: exits.includes(name) })),
            ]} />
        </Field>
        <Field>
          <FieldLabel htmlFor="wait-timeout">Time limit</FieldLabel>
          <Input id="wait-timeout" value={timeout} onChange={(e) => setTimeoutValue(value(e))} placeholder="2d" />
          <span className="text-xs text-muted-foreground">If the event never arrives, follow the timed out path.</span>
        </Field>
      </>}
      {error && <Alert className="text-destructive">{error}</Alert>}
      {confirm && <Alert>Removing this decision also removes both paths and their emails.</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        {step && <Button type="button" variant="destructive" className="mr-auto"
          onClick={() => !confirm && (step.then?.length || step.else?.length) ? setConfirm(true) : onRemove()}>
          {confirm ? 'Remove both paths' : 'Remove ' + label}
        </Button>}
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="button" onClick={apply}>{step ? 'Apply changes' : 'Add ' + label}</Button>
      </div>
    </section>
  );
}
