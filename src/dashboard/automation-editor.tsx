import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { duration, operators, validateCondition, type Condition, type StepInput } from '../lib/automation';
import { formatDelay, isKey } from '../lib/util';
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
  onDirty: (dirty: boolean) => void;
  onCancel: () => void;
  onApply: (value: StepInput) => void;
  onRemove: () => void;
};

function value(event: { currentTarget: EventTarget }) {
  return (event.currentTarget as EventTarget & { value: string }).value;
}

function displayDuration(value: string | number) {
  const minutes = duration(value);
  return minutes ? formatDelay(minutes) : '0';
}

export function AutomationEditor({ id, step, initialKind, initialDelay, canBranch, events, exits,
  templates, templatesUrl, onDirty, onCancel, onApply, onRemove }: EditorProps) {
  const [kind, setKind] = useState(initialKind);
  const [template, setTemplate] = useState(step?.template ?? '');
  const [variant, setVariant] = useState(step?.variant_from ?? '');
  const [customDelay, setDelay] = useState(() => step ? displayDuration(step.delay ?? 0) : undefined);
  const delay = customDelay ?? (kind === 'email' ? initialDelay : '0');
  const [source, setSource] = useState<Condition['source']>(step?.condition?.source ?? 'contact');
  const [field, setField] = useState(step?.condition?.field ?? '');
  const [operator, setOperator] = useState<Condition['operator']>(step?.condition?.operator ?? 'equals');
  const [expected, setExpected] = useState(String(step?.condition?.value ?? ''));
  const [event, setEvent] = useState(step?.wait_for?.event ?? '');
  const [timeout, setTimeoutValue] = useState(() => displayDuration(step?.wait_for?.timeout ?? '1d'));
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const selectedTemplate = templates.some((t) => t.key === template);
  const numeric = operator === 'gt' || operator === 'lt';
  const draft = JSON.stringify([kind, template, variant, delay, source, field, operator, expected, event, timeout]);
  const initial = useRef(draft);
  useEffect(() => onDirty(initial.current !== draft), [draft, onDirty]);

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
          if (exits.includes(event)) throw new Error('This event stops the flow. Remove it from stop events first.');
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
    <section id={id} aria-labelledby={id + '-heading'} className="grid min-w-0 gap-4 p-4" onKeyDown={handleKey}>
      <h3 id={id + '-heading'} className="sr-only">{step ? 'Edit' : 'Add'} {label}</h3>
      {!step && canBranch && (
        <Field>
          <FieldLabel htmlFor="sequence-kind" help="Send an email, choose a path based on a field, or wait for an event. Both paths rejoin at the next step.">Step type</FieldLabel>
          <SelectField id="sequence-kind" autoFocus value={kind} onValueChange={next => {
            setKind(next as StepKind);
            setError('');
          }} options={[
            { value: 'email', label: 'Send email', disabled: !templates.length },
            { value: 'condition', label: 'If / else' },
            { value: 'wait', label: 'Wait for event' },
          ]} />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="sequence-email-delay" help={kind === 'wait'
          ? 'The wait starts after this delay. Events received during the delay do not count.'
          : 'Time starts at enrollment or when the previous step finishes on this path. Mailroom checks for due steps each minute.'}>Delay before this step</FieldLabel>
        <Input id="sequence-email-delay" value={delay} onChange={(e) => setDelay(value(e))} placeholder="1d" aria-describedby="sequence-delay-hint" />
        <span id="sequence-delay-hint" className="text-xs text-muted-foreground">Use 0 for no delay, or enter 30m, 2h, 1d or 1w.</span>
      </Field>
      {kind === 'email' && <>
        <Field>
          <FieldLabel htmlFor="sequence-email-template" help="Flows use updates templates. Mailroom checks the contact’s preferences and delivery blocks before sending.">Email template</FieldLabel>
          <SelectField id="sequence-email-template" autoFocus={!!step || !canBranch} value={selectedTemplate ? template : ''}
            onValueChange={setTemplate} options={[
              { value: '', label: 'Choose a template…' },
              ...templates.map(t => ({ value: t.key, label: t.name + ' (' + t.key + ')' })),
            ]} />
          {selectedTemplate && <a className={buttonVariants({ variant: 'link', size: 'xs', className: 'h-auto justify-self-start px-0 whitespace-normal underline' })}
            target="_blank" rel="noopener" href={templatesUrl + '/' + encodeURIComponent(template)}>Open template in a new tab</a>}
        </Field>
        <Field>
          <FieldLabel htmlFor="sequence-email-variant" help="Enter an attribute name, such as plan. If its value is pro at send time, Mailroom looks for the pro version first. Leave blank to prefer the default.">Version from attribute (optional)</FieldLabel>
          <Input id="sequence-email-variant" value={variant} onChange={(e) => setVariant(value(e))} placeholder="onboarding_state" />
        </Field>
      </>}
      {kind === 'condition' && <>
        <Field>
          <FieldLabel htmlFor="rule-source" help="Contact attributes reflect the latest data when this step runs. Event properties come from the event that started this run.">Compare</FieldLabel>
          <SelectField id="rule-source" autoFocus={!!step} value={source}
            onValueChange={next => setSource(next as Condition['source'])} options={[
              { value: 'contact', label: 'Current contact attribute' },
              { value: 'event', label: 'Trigger event property' },
            ]} />
        </Field>
        <Field>
          <FieldLabel htmlFor="rule-field" help="Enter the exact field key, such as plan. A dot is part of the key and does not look inside a nested object.">Field name</FieldLabel>
          <Input id="rule-field" placeholder="plan" value={field} onChange={(e) => setField(value(e))} />
        </Field>
        <Field>
          <FieldLabel htmlFor="rule-test" help="A match takes the Yes path. Missing or null fields match only “is missing”. Text comparisons are case-sensitive.">Comparison</FieldLabel>
          <SelectField id="rule-test" value={operator} onValueChange={next => setOperator(next as Condition['operator'])}
            options={Object.entries(operators).map(([value, label]) => ({ value, label }))} />
        </Field>
        {operator !== 'exists' && operator !== 'not_exists' && (
          <Field>
            <FieldLabel htmlFor="rule-value" help={numeric
              ? 'Enter a number. An equal value follows the No path.'
              : 'Enter the text exactly as it appears in the data, without quotation marks.'}>Value</FieldLabel>
            <Input id="rule-value" placeholder={numeric ? '10' : 'pro'} value={expected} onChange={(e) => setExpected(value(e))} />
          </Field>
        )}
      </>}
      {kind === 'wait' && <>
        <Field>
          <FieldLabel htmlFor="wait-event" help="The first new matching event from this contact selects Event received. Events that stop the flow are unavailable.">Wait for event</FieldLabel>
          <SelectField id="wait-event" autoFocus={!!step} value={event} onValueChange={setEvent}
            options={[
              { value: '', label: 'Choose a declared event…' },
              ...events.map(name => ({ value: name, label: exits.includes(name) ? name + ' (stop event)' : name, disabled: exits.includes(name) })),
            ]} />
        </Field>
        <Field>
          <FieldLabel htmlFor="wait-timeout" help="The next delay starts when the event arrives or when time runs out. An event at or after the deadline is too late.">Time limit</FieldLabel>
          <Input id="wait-timeout" value={timeout} onChange={(e) => setTimeoutValue(value(e))} placeholder="2d" aria-describedby="wait-timeout-hint" />
          <span id="wait-timeout-hint" className="text-xs text-muted-foreground">Allow at least 1m. If the event misses the deadline, the run follows the Timed out path.</span>
        </Field>
      </>}
      {error && <Alert className="text-destructive">{error}</Alert>}
      {confirm && <Alert>Removing this decision also removes both paths and their emails.</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="flex-1" onClick={apply}>{step ? 'Apply changes' : 'Add ' + label}</Button>
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
      {step && <Button type="button" variant={confirm ? 'destructive' : 'ghost'} className={confirm ? '' : 'text-destructive hover:text-destructive'}
        onClick={() => !confirm && (step.then?.length || step.else?.length) ? setConfirm(true) : onRemove()}>
        {confirm ? 'Remove both paths' : 'Remove ' + label}
      </Button>}
    </section>
  );
}
