import { useState } from 'react';
import { matchesCondition, type StepInput } from '../lib/automation';
import { formatDelay, parseDelay } from '../lib/util';
import { Button } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { Textarea } from './ui/textarea';
import { Input } from './ui/input';

function object(raw: string) {
  const parsed = JSON.parse(raw || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
  return parsed;
}

export function FlowTest({ steps, trigger }: { steps: StepInput[]; trigger: string }) {
  const [lines, trace] = useState<string[]>([]);
  const [contact, setContact] = useState('{"plan":"trial","first_name":"Alex"}');
  const [properties, setProperties] = useState('{}');
  const [events, setEvents] = useState('');
  function simulate() {
    try {
      const attrs = object(contact), data = object(properties);
      const arrivals = events.split(',').map(name => name.trim()).filter(Boolean);
      const result = ['Start · ' + trigger];
      function run(items: StepInput[]) {
        for (const step of items) {
          const delay = parseDelay(step.delay ?? 0);
          if (delay) result.push('Delay · ' + formatDelay(delay));
          if (step.template) result.push('Email · ' + step.template);
          else {
            const wait = step.wait_for;
            const index = wait ? arrivals.indexOf(wait.event) : -1;
            const yes = wait ? index >= 0 : matchesCondition(step.condition!, attrs, data);
            if (index >= 0) arrivals.splice(index, 1);
            result.push(wait ? wait.event + (yes ? ' · Received' : ' · Timed out after ' + formatDelay(parseDelay(wait.timeout)))
              : step.condition!.field + (yes ? ' · Yes' : ' · No'));
            run((yes ? step.then : step.else) ?? []);
          }
        }
      }
      run(steps);
      trace([...result, 'End']);
    } catch { trace(['Enter valid JSON objects for the contact and event.']); }
  }
  return <div className="space-y-4 p-4 pt-0" onChange={() => trace([])}>
    <p className="text-sm text-muted-foreground">Preview a path from entry with fictional values. This skips delivery and enrollment checks. No email will be sent.</p>
    <Field>
      <FieldLabel htmlFor="sample-contact">Contact attributes (JSON)</FieldLabel>
      <Textarea id="sample-contact" value={contact} onChange={e => setContact((e.currentTarget as unknown as { value: string }).value)} />
    </Field>
    <Field>
      <FieldLabel htmlFor="sample-event">Trigger properties (JSON)</FieldLabel>
      <Textarea id="sample-event" value={properties} onChange={e => setProperties((e.currentTarget as unknown as { value: string }).value)} />
    </Field>
    <Field>
      <FieldLabel htmlFor="sample-events" help="List events to simulate during wait steps, separated by commas. Other waits time out.">Events received during waits</FieldLabel>
      <Input id="sample-events" placeholder="workspace.created" value={events} onChange={e => setEvents((e.currentTarget as unknown as { value: string }).value)} />
    </Field>
    <Button type="button" onClick={simulate}>Preview path</Button>
    <ol aria-live="polite" className="divide-y text-sm">{lines.map((line, i) => <li className="py-2 wrap-anywhere" key={i}>{line}</li>)}</ol>
  </div>;
}
