import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, Clock3, GitBranch, Mail, Plus, SlidersHorizontal, Zap } from 'lucide-react';
import type { SequenceFlowProps } from './sequence-flow';
import { ResourceKey } from './resource-key';
import { FlowStart } from './flow-start';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { InfoTip } from './ui/info-tip';
import { Input } from './ui/input';
import { SelectField } from './ui/select-field';

const panels = {
  flow: ['Flow settings', SlidersHorizontal],
  start: ['Trigger settings', Zap],
  email: ['Email settings', Mail],
  condition: ['Condition settings', GitBranch],
  wait: ['Wait settings', Clock3],
  insert: ['Insert step', Plus],
  end: ['End settings', Check],
} as const;

export type FlowSettings = { trigger: string; exits: string; goal: string; entry: string; after: string };

export function FlowInspector({ flow, panel, selected, values, update, back, children }: {
  flow: SequenceFlowProps;
  panel: keyof typeof panels;
  selected: string;
  values: FlowSettings;
  update: (key: keyof FlowSettings, value: string) => void;
  back: () => void;
  children?: ReactNode;
}) {
  const [title, Icon] = panels[panel];
  const changeTrigger = useCallback((value: string) => update('trigger', value), [update]);
  const body = useRef<HTMLDivElement & { scrollTop: number }>(null);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [selected]);
  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-t bg-background @min-[38rem]/detail:border-t-0 @min-[38rem]/detail:border-l" aria-labelledby="sequence-settings">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        {panel !== 'flow' && <Button type="button" className="-ml-2" size="icon-sm" variant="ghost"
          aria-label="Back to flow settings" title="Flow settings" onClick={back}><ArrowLeft /></Button>}
        <Icon className="size-4 text-muted-foreground" />
        <h2 className="text-sm! font-medium! tracking-normal!" id="sequence-settings" aria-live="polite">{title}</h2>
        {panel === 'flow' && <InfoTip label="Saving and activation" text="Select a node for its settings. Save before activating. Saving an active flow can change remaining steps for current runs. Pausing stops new runs and sends. Wait deadlines keep running and stop events still apply." />}
      </div>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {/* Keep all saved form controls mounted as the inspector changes selection. */}
        <div hidden={panel !== 'flow'}>
          <div className="grid gap-4 p-4">
            {flow.notice.ok && <Alert role="status" className="border-success/15 bg-success-soft text-success">{flow.notice.ok}</Alert>}
            {flow.notice.err && <Alert className="text-destructive">{flow.notice.err}</Alert>}
            <Field>
              <FieldLabel htmlFor="sequence-exits" help="Separate event names with commas. Any of these events ends a run, even while paused. Choose different events for wait steps.">Stops on events</FieldLabel>
              <Input id="sequence-exits" form="seq-form" name="exit_events" value={values.exits}
                onChange={event => update('exits', (event.currentTarget as unknown as { value: string }).value)}
                placeholder="user.upgraded" list="sequence-events" />
              <datalist id="sequence-events">{flow.events.map(event => <option key={event} value={event} />)}</datalist>
            </Field>
            <Field>
              <FieldLabel htmlFor="sequence-goal" help="Track one conversion per enrollment within 30 days. Each run keeps its original goal. Add the event to stop events to end the flow too.">Conversion goal</FieldLabel>
              <SelectField id="sequence-goal" form="seq-form" name="goal_event" value={values.goal} onValueChange={value => update('goal', value)}
                options={[{ value: '', label: 'No goal' }, ...flow.events.map(value => ({ value, label: value }))]} />
            </Field>
            <Field>
              <FieldLabel htmlFor="sequence-entry" help="Once keeps one run per contact unless you allow a restart. Every time starts a separate run for each trigger, so emails can overlap.">Runs</FieldLabel>
              <SelectField id="sequence-entry" form="seq-form" name="entry" value={values.entry} onValueChange={value => update('entry', value)}
                options={[{ value: 'once', label: 'Once per contact' }, { value: 'every_time', label: 'Every time the trigger fires' }]} />
            </Field>
          </div>
        </div>
        <div hidden={panel !== 'end' && panel !== 'flow'} className="px-4 pb-4">
          {panel === 'end' && <p className="py-4 text-xs leading-relaxed text-muted-foreground">A run finishes here after its final step. Choose what happens if you extend this flow or the contact qualifies again.</p>}
          <Field>
            <FieldLabel htmlFor="sequence-after" help="Continuing can send newly added emails to contacts who already finished. Restart applies only to Once per contact.">After finishing</FieldLabel>
            <SelectField id="sequence-after" form="seq-form" name="after" value={values.after} onValueChange={value => update('after', value)}
              options={[
                { value: 'none', label: 'Keep completed runs closed' },
                { value: 'resume', label: 'Continue with steps added later' },
                { value: 'reenroll', label: 'Restart on the next trigger' },
              ]} />
          </Field>
        </div>
        <div data-trigger-settings="" hidden={panel !== 'start'} className="p-4">
          <FlowStart options={flow.options} project={flow.project} current={flow.trigger} changed={changeTrigger} />
          {values.trigger === '@manual' && <div className="mt-4 space-y-3 border-t pt-4">
            <h3>Enroll a contact <InfoTip label="Enroll a contact" text="Only existing contacts can enter. The saved flow and subscription rules apply." /></h3>
            {flow.active && flow.trigger === '@manual' ? (
              <form method="post" action={flow.action + '/enroll'} className="grid gap-3" data-confirm="Enroll this contact in the live flow? This can send real emails.">
                <Input type="email" name="email" aria-label="Contact email" placeholder="Contact email" required />
                <Button type="submit" variant="outline">Enroll contact</Button>
              </form>
            ) : <p className="text-xs text-muted-foreground">Save and activate this flow to enroll contacts manually.</p>}
          </div>}
        </div>
        {children}
        {panel === 'flow' && <div className="flex flex-wrap justify-between gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
          <ResourceKey kind="flow" value={flow.flowKey} />
          <time dateTime={new Date(flow.revision).toISOString()}>Updated {flow.updated}</time>
        </div>}
      </div>
    </aside>
  );
}
