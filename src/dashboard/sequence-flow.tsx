import { useEffect, useRef, useState, type ComponentType, type FormEvent } from 'react';
import { History, Play, Redo2, Undo2 } from 'lucide-react';
import type { sequenceGoal } from '../services/sequences';
import { EnrollmentsTable, type EnrollmentRow } from './detail-tables';
import { maxBranchDepth, operators, type StepInput } from '../lib/automation';
import { formatDelay, parseDelay } from '../lib/util';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { InfoTip } from './ui/info-tip';
import { AutomationEditor, type StepKind } from './automation-editor';

import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { triggerName, type FlowOptions } from '../lib/flow-trigger';
import { canMove, depth, duplicateStep, slotKey, spliceTree, stepsAt, type Slot } from './flow-tree';
import { FlowTest } from './flow-test';

export type FlowCanvasProps = {
  flow: SequenceFlowProps;
  steps: StepInput[];
  title: string;
  onEdit: (slot: Slot, button: HTMLElement, step?: StepInput) => void;
  onDuplicate: (slot: Slot) => void;
  onMove: (from: Slot, to: Slot) => void;
};

export type ObserveSequenceSettings = (update: (trigger: string, exits: string, changed: boolean) => void) => () => void;

export type SequenceFlowProps = {
  options: FlowOptions;
  active: boolean;
  recent: EnrollmentRow[];
  stats: Record<string, number>;
  goal: Awaited<ReturnType<typeof sequenceGoal>>;
  enrolled: number;
  converted?: number;
  stepsReached: Record<string, { reached: number; converted: number }>;
  action: string;
  revision: number;
  templatesUrl: string;
  trigger: string;
  exitEvents: string[];
  events: string[];
  templates: { key: string; name: string; variants: string | null }[];
  steps: StepInput[];
  sent: Record<string, number>;
  outcomes: Record<string, number>;
};

function emailCount(steps: StepInput[]): number {
  return steps.reduce((total, step) => total + (step.template ? 1 : emailCount(step.then ?? []) + emailCount(step.else ?? [])), 0);
}

function conflictingWait(steps: StepInput[], exits: string[]): string | undefined {
  for (const step of steps) {
    if (step.wait_for && exits.includes(step.wait_for.event)) return step.wait_for.event;
    if (step.template) continue;
    const conflict = conflictingWait(step.then ?? [], exits) ?? conflictingWait(step.else ?? [], exits);
    if (conflict) return conflict;
  }
}

export function stepTitle(step: StepInput, template?: string) {
  if (step.wait_for) return `Wait for ${step.wait_for.event} · up to ${formatDelay(parseDelay(step.wait_for.timeout))}`;
  if (!step.condition) return template || step.template;
  const { source, field, operator, value } = step.condition;
  return `If ${source === 'event' ? 'event' : 'contact'}.${field} ${operators[operator]}${value == null ? '' : ' ' + value}`;
}

type Editor = { key: string; kind: StepKind; slot: Slot; step?: StepInput };
type FocusTarget = HTMLElement & { focus?: () => void };

export function SequenceFlow(props: SequenceFlowProps & {
  observeSettings?: ObserveSequenceSettings;
  Canvas?: ComponentType<FlowCanvasProps>;
  unavailable?: boolean;
}) {
  const [ready, setReady] = useState(false);
  const Canvas = ready ? props.Canvas : undefined;
  const [settingsChanged, setSettingsChanged] = useState(false);
  const [activity, setActivity] = useState(false);
  const [testing, setTesting] = useState(false);
  const [history, update] = useState({ items: [props.steps], index: 0 });
  const steps = history.items[history.index];
  function setSteps(items: StepInput[]) {
    const stack = [...history.items.slice(0, history.index + 1), items].slice(-60);
    update({ items: stack, index: stack.length - 1 });
    setError('');
  }
  useEffect(() => { setReady(true); }, []);
  function duplicate(slot: Slot) {
    const step = stepsAt(steps, slot.path)[slot.index];
    setSteps(spliceTree(steps, undefined, { ...slot, index: slot.index + 1 }, duplicateStep(step)));
  }
  function move(from: Slot, to: Slot) {
    if (canMove(steps, from, to)) setSteps(spliceTree(steps, from, to, stepsAt(steps, from.path)[from.index]));
  }
  const [trigger, setTrigger] = useState(props.trigger);
  const [exits, setExits] = useState(props.exitEvents.join(', '));
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState('');
  const opener = useRef<FocusTarget | null>(null);
  const flow = useRef<HTMLDivElement & FocusTarget | null>(null);
  const exitEvents = exits.split(',').map((event) => event.trim()).filter(Boolean);
  const count = emailCount(steps);
  const title = triggerName(trigger, props.options);
  const conflict = conflictingWait(steps, exitEvents);

  useEffect(() => props.observeSettings?.((trigger, exits, changed) => {
    setSettingsChanged(changed);
    setTrigger(trigger);
    setExits(exits);
  }), [props.observeSettings]);

  useEffect(() => {
    if (editor || !opener.current) return;
    // The add button becomes focusable again only after React removes the editor.
    opener.current.focus?.();
    opener.current = null;
  }, [editor]);

  function close(removed = false) {
    setError('');
    if (removed) opener.current = flow.current;
    setEditor(null);
  }

  function validate(event: FormEvent<HTMLFormElement>) {
    const field = (event.currentTarget as unknown as { elements: { namedItem(key: string): { dataset?: { incomplete?: string } } | null } }).elements.namedItem('trigger_event');
    if (field?.dataset?.incomplete || !trigger) {
      event.preventDefault();
      setError('Complete the start trigger in Flow settings.');
      return;
    }
    if (editor || conflict) {
      event.preventDefault();
      if (editor) setError('Finish or cancel the open step before saving the flow.');
      flow.current?.focus?.();
    }
  }

  const slot = editor?.slot;
  const changed = steps !== props.steps || settingsChanged;
  const { goal, stats } = props;
  return (
    <form className="h-full" method="post" action={props.action} id="seq-form" onSubmit={validate} data-unsaved={changed || !!editor || undefined}>
      <input type="hidden" name="flow_steps" value={JSON.stringify(steps)} />
      <input type="hidden" name="revision" value={props.revision} />
      <div ref={flow} tabIndex={-1} className="relative isolate h-full min-w-0">
        <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Flow tools" className="pointer-events-auto flex items-center gap-0.5 rounded-lg border bg-background p-1">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Undo step change" title="Undo"
              disabled={!!editor || !history.index} onClick={() => update({ ...history, index: history.index - 1 })}><Undo2 /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Redo step change" title="Redo"
              disabled={!!editor || history.index === history.items.length - 1} onClick={() => update({ ...history, index: history.index + 1 })}><Redo2 /></Button>
            <span className="mx-1 h-4 border-l" />
            <Button type="button" variant="ghost" size="sm" disabled={!!editor || !steps.length} onClick={() => setTesting(true)}><Play /> Test</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setActivity(true)}><History /> Activity</Button>
            <span className="px-1.5"><InfoTip label="Editing a flow" text="Select a step to edit it. Use + to insert a step, or drag a step’s grip to a + to move it with its branches. Conversions count runs that reached the step and met the goal." /></span>
          </div>
          {changed && <span role="status" className="rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground">Unsaved</span>}
          {(error || conflict || !props.templates.length || !count || (ready && props.unavailable)) &&
            <div className="pointer-events-auto w-full max-w-sm">
              {ready && props.unavailable ? <Alert>Could not load the canvas. Reload the page to try again.</Alert>
                : error || conflict ? <Alert className="text-destructive">{error || 'Remove ' + conflict + ' from stop events or change its wait step before saving.'}</Alert>
                : !props.templates.length ? <Alert>Create an <a className="underline" href={props.templatesUrl}>updates template</a> to add emails.</Alert>
                : <Alert>Use + to add your first email, then save before activating.</Alert>}
            </div>}
        </div>
        {Canvas ? <Canvas flow={props} steps={steps} title={title} onMove={move} onDuplicate={duplicate}
          onEdit={(slot, button, step) => {
            opener.current = button;
            setError('');
            const kind = step?.wait_for ? 'wait' : step?.condition || (!step && !props.templates.length && depth(slot.path) < maxBranchDepth) ? 'condition' : 'email';
            setEditor({ key: slotKey(slot), kind, slot, step });
          }} /> : <div className="h-full animate-pulse bg-muted/40" aria-label="Loading canvas" />}
        {activity && <Sheet open onOpenChange={setActivity}>
          <SheetContent side="left" className="w-full gap-0 overflow-y-auto sm:max-w-2xl">
            <SheetHeader className="border-b"><SheetTitle>Flow activity</SheetTitle></SheetHeader>
            <dl className="grid grid-cols-3 divide-x border-b">
              {Object.entries({ 'In progress': stats.active, Completed: stats.completed, Exited: stats.exited }).map(([label, total]) => (
                <div key={label} className="p-4"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-xl font-semibold tabular-nums">{total}</dd></div>
              ))}
            </dl>
            {goal && <div className="space-y-1 border-b p-4 text-sm">
              <h3 className="font-medium">Goal conversions · {goal.event}</h3>
              <p>{goal.converted} of {goal.enrolled} enrollments reached this goal within {goal.window_days} days of entry{goal.rate !== null && ' (' + Number((goal.rate * 100).toFixed(1)) + '%)'}.</p>
              <p className="text-xs text-muted-foreground">Includes ongoing runs and conversions after the last email. Only runs that started with this goal count.</p>
            </div>}
            <h3 className="p-4 text-sm font-medium">Recent enrollments <InfoTip label="Recent enrollments" text="The 25 most recently updated runs. Email totals include messages currently marked sent or delivered." /></h3>
            <EnrollmentsTable rows={props.recent} trigger={props.trigger} paused={!props.active} />
          </SheetContent>
        </Sheet>}
        {(testing || (slot && editor)) && <Sheet open onOpenChange={open => {
          if (!open) { setTesting(false); close(); }
        }}>
          <SheetContent side="left" className="w-full gap-0 overflow-y-auto sm:max-w-md">
            <SheetHeader className="border-b"><SheetTitle>{testing ? 'Test flow' : editor?.step ? 'Step settings' : 'Insert step'}</SheetTitle></SheetHeader>
            {testing ? <div className="pt-4"><FlowTest steps={steps} trigger={title} /></div> : slot && editor &&
              <AutomationEditor id={editor.key} initialKind={editor.kind} step={editor.step}
                events={props.events} exits={exitEvents} templates={props.templates} templatesUrl={props.templatesUrl}
                initialDelay={slot.index === 0 ? '0' : '1d'} canBranch={depth(slot.path) < maxBranchDepth}
                onCancel={() => close()} onApply={value => {
                  setSteps(spliceTree(steps, editor.step ? slot : undefined, slot, value));
                  close();
                }} onRemove={() => { setSteps(spliceTree(steps, slot)); close(true); }} />}
          </SheetContent>
        </Sheet>}
      </div>
    </form>
  );
}
