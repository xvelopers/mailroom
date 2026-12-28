import { useEffect, useRef, useState } from 'react';
import { readTrigger, triggers, type FlowOptions, type TriggerKind } from '../lib/flow-trigger';
import { Button } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { SelectField } from './ui/select-field';

export type FlowStartProps = { options: FlowOptions; current?: string; project: string };
const keyPattern = '[a-zA-Z0-9][a-zA-Z0-9._\\-]*';

export function FlowStart({ options, current, project, changed }: FlowStartProps & { changed?: () => void }) {
  const root = useRef<HTMLDivElement & EventTarget>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const element = root.current;
    const show = () => setOpen(true);
    element?.addEventListener('edit-trigger', show);
    return () => element?.removeEventListener('edit-trigger', show);
  }, []);
  const initial = readTrigger(current || '@manual');
  const [kind, setKind] = useState(initial.kind);
  const [target, setTarget] = useState(initial.target);
  const initialDate = initial.time ? new Date(initial.time).toISOString().slice(0, 16) : '';
  const [date, setDate] = useState(initialDate);
  const [declare, setDeclare] = useState(false);
  const [preset, setPreset] = useState('blank');
  const [name, setName] = useState('');
  const [key, setKey] = useState<string>();
  const form = current ? 'seq-form' : undefined;
  const events = options.events.map(value => ({ value, label: value }));
  const templates = options.templates.map(t => ({ value: t.key, label: t.name }));
  const segment = kind === 'join' || kind === 'leave' || kind === 'date';
  const choices = segment ? options.segments.map(s => ({ value: s.id, label: s.name }))
    : kind === 'topic' ? options.topics.map(t => ({ value: t.key, label: t.name }))
    : kind === 'event' ? events : kind === 'opened' || kind === 'clicked' ? templates : null;
  const field = segment ? 'Segment' : kind === 'topic' ? 'Topic' : kind === 'event' ? 'Event' : 'Tracked template';
  const resource = segment ? 'segments' : kind === 'topic' ? 'topics' : 'templates';
  // Keep the API's sub-minute precision when editing unrelated settings.
  const scheduledAt = date === initialDate ? initial.time : date ? Date.parse(date + 'Z') : 0;
  const raw = kind === 'event' ? (target.startsWith('@') ? '' : target) : '@' + kind + (choices ? ':' + target : '') +
    (kind === 'date' ? ':' + scheduledAt : '');
  useEffect(() => { changed?.(); }, [raw, changed]);
  const missing = choices && !choices.some(option => option.value === target);
  const valid = (!choices || !missing || (declare && target.trim())) && (kind !== 'date' || date);
  return (
    <div ref={root} className="grid min-w-0 gap-4">
      {!current && <>
        <Field>
          <FieldLabel htmlFor="field-name" help="Give this flow a name your team can find. You can rename it later.">Flow name</FieldLabel>
          <Input id="field-name" name="name" required placeholder="Trial onboarding" value={name}
            onChange={event => setName((event.currentTarget as unknown as { value: string }).value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="field-key" help="This stable identifier is used in links, the API and integrations.">Key</FieldLabel>
          <Input id="field-key" name="key" placeholder="trial-onboarding" required pattern={keyPattern} maxLength={100}
            value={key ?? name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100)}
            onChange={event => setKey((event.currentTarget as unknown as { value: string }).value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="flow-preset" help="Start with a blank canvas or a set of editable steps. Every new flow starts paused.">Starting point</FieldLabel>
          <SelectField id="flow-preset" name="preset" value={preset} onValueChange={setPreset} options={[
            { value: 'blank', label: 'Blank flow' },
            { value: 'welcome', label: 'Send a welcome email', disabled: !templates.length },
            { value: 'followup', label: 'Follow up after 2 days', disabled: !templates.length },
            { value: 'reminder', label: 'Remind if an event is missing', disabled: !templates.length || !events.length },
          ]} />
          {!templates.length && <a className="text-xs underline" href={project + '/templates'}>Create an updates template to use a starter flow</a>}
        </Field>
        {preset === 'reminder' && <Field>
          <FieldLabel htmlFor="flow-watch" help="If this event does not arrive within a day, the reminder path runs.">Event to wait for</FieldLabel>
          <SelectField id="flow-watch" name="watch" options={events} required />
        </Field>}
        {preset !== 'blank' && <Field>
          <FieldLabel htmlFor="flow-mail">{preset === 'reminder' ? 'Reminder email' : 'First email'}</FieldLabel>
          <SelectField id="flow-mail" name="mail" options={templates} required />
        </Field>}
        {preset === 'followup' && <Field>
          <FieldLabel htmlFor="flow-second">Follow-up email</FieldLabel>
          <SelectField id="flow-second" name="second" options={templates} required />
        </Field>}
      </>}
      <Field>
        <FieldLabel htmlFor="sequence-trigger" help={current ? triggers[kind][1] : 'Choose how people enter the flow. Changing this affects future enrollments.'}>Start when</FieldLabel>
        <SelectField id="sequence-trigger" open={open} onOpenChange={setOpen} value={kind} onValueChange={value => {
          setKind(value as TriggerKind);
          setTarget('');
          setDeclare(value === 'event' && !events.length);
        }} options={Object.entries(triggers).map(([value, [label]]) => ({ value, label }))} />
        {!current && <p className="text-xs leading-relaxed text-muted-foreground">{triggers[kind][1]}</p>}
      </Field>
      {choices && <Field>
        <FieldLabel htmlFor="flow-source">{declare ? 'New event name' : field}</FieldLabel>
        {declare ? <>
          <Input id="flow-source" form={form} name="declare_event" required maxLength={100} pattern={keyPattern}
            placeholder="user.signed_up" value={target} onChange={event => setTarget((event.currentTarget as unknown as { value: string }).value)} />
          {events.length > 0 && <Button type="button" className="justify-self-start" variant="link" size="sm"
            onClick={() => { setDeclare(false); setTarget(''); }}>Use existing event</Button>}
        </> : <>
          <SelectField id="flow-source" value={target} onValueChange={value => {
            if (value === '@new') { setTarget(''); setDeclare(true); } else setTarget(value);
          }} options={[{ value: '', label: 'Choose ' + field.toLowerCase() + '…' }, ...choices,
            ...(kind === 'event' ? [{ value: '@new', label: '+ Declare new event' }] : [])]} />
          {!choices.length && kind !== 'event' && <a className="text-xs underline" href={project + '/' + resource}>Manage {resource}</a>}
        </>}
      </Field>}
      {kind === 'date' && <Field>
        <FieldLabel htmlFor="flow-date" help="The scheduler checks UTC times once a minute. Only contacts matching the segment when it runs can enter.">Start time (UTC)</FieldLabel>
        <Input form={form} id="flow-date" type="datetime-local" value={date} required onChange={event => setDate((event.currentTarget as unknown as { value: string }).value)} />
      </Field>}
      <input type="hidden" form={form} name="trigger_event" value={raw} data-incomplete={!valid || undefined} />
      {!current && <Button type="submit" className="justify-self-start" disabled={!valid}>Create flow</Button>}
    </div>
  );
}
