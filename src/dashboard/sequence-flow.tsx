import { useEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from 'react';
import { Copy, List, Play, Redo2, Undo2, ArrowDown, ArrowUp, Check, ChevronDown, Clock3, GitBranch, Mail, Plus, Workflow, Zap } from 'lucide-react';
import { cn } from 'cn';
import { maxBranchDepth, operators, type StepInput } from '../lib/automation';
import { formatDelay, parseDelay } from '../lib/util';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardTitle } from './ui/card';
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

export type ObserveSequenceSettings = (update: (trigger: string, exits: string) => void) => () => void;

export type SequenceFlowProps = {
  options: FlowOptions;
  active: boolean;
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

type Editor = { key: string; kind: StepKind; slot?: Slot; step?: StepInput };
type FocusTarget = HTMLElement & { focus?: () => void };

export function SequenceFlow(props: SequenceFlowProps & {
  observeSettings?: ObserveSequenceSettings;
  Canvas?: ComponentType<FlowCanvasProps>;
  desktop?: () => boolean;
}) {
  const [ready, setReady] = useState(false);
  const Canvas = ready ? props.Canvas : undefined;
  const [view, setView] = useState<'list' | 'canvas'>('list');
  const [testing, setTesting] = useState(false);
  const [history, update] = useState({ items: [props.steps], index: 0 });
  const steps = history.items[history.index];
  function setSteps(items: StepInput[]) {
    const stack = [...history.items.slice(0, history.index + 1), items].slice(-60);
    update({ items: stack, index: stack.length - 1 });
    setError('');
  }
  useEffect(() => {
    setReady(true);
    if (props.Canvas && props.desktop?.()) setView('canvas');
  }, [props.Canvas, props.desktop]);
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
  const flow = useRef<FocusTarget | null>(null);
  const templates = new Map(props.templates.map((template) => [template.key, template]));
  const exitEvents = exits.split(',').map((event) => event.trim()).filter(Boolean);
  const count = emailCount(steps);
  const title = triggerName(trigger, props.options);
  const conflict = conflictingWait(steps, exitEvents);

  useEffect(() => props.observeSettings?.((trigger, exits) => {
    setTrigger(trigger);
    setExits(exits);
  }), [props.observeSettings]);

  useEffect(() => {
    if (editor || !opener.current) return;
    // The add button becomes focusable again only after React removes the editor.
    opener.current.focus?.();
    opener.current = null;
  }, [editor]);

  function open(key: string, kind: StepKind, button: HTMLElement) {
    opener.current = button;
    setError('');
    setEditor({ key, kind });
  }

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

  function lane(items: StepInput[], change: (next: StepInput[]) => void, path = 'flow', depth = 0): ReactNode {
    function modify(index: number, remove: number, ...insert: StepInput[]) {
      const updated = [...items];
      updated.splice(index, remove, ...insert);
      change(updated);
    }
    function edit(index: number, step?: StepInput) {
      const key = `${path}-${index}-${step ? 'edit' : 'add'}`;
      if (editor?.key !== key) return null;
      return <AutomationEditor key={key} id={key} step={step} initialKind={editor.kind}
        events={props.events} exits={exitEvents} templates={props.templates} templatesUrl={props.templatesUrl}
        initialDelay={index === 0 ? '0' : '1d'} canBranch={depth < maxBranchDepth}
        onCancel={() => close()} onApply={(updated) => { modify(index, step ? 1 : 0, updated); close(); }}
        onRemove={() => { modify(index, 1); close(true); }} />;
    }
    function add(index: number, kind: StepKind, label: string) {
      const key = `${path}-${index}-add`;
      return (
        <Button type="button" size="sm" variant="outline" className="border-dashed"
          disabled={!!editor || (kind === 'email' && !templates.size && (depth >= maxBranchDepth || index === items.length))}
          aria-expanded={editor?.key === key && editor.kind === kind} aria-controls={key}
          onClick={(event) => open(key, kind, event.currentTarget)}>
          <Plus aria-hidden="true" /> {label}
        </Button>
      );
    }
    let elapsed = 0;
    let linear = depth === 0;
    return (
      <div className="min-w-0">
        <ol className="space-y-3">
          {items.map((step, index) => {
            const id = `${path}-${index}`;
            const name = `${index + 1}`;
            const kind = step.condition ? 'condition' : step.wait_for ? 'wait' : 'email';
            const Icon = step.condition ? GitBranch : step.wait_for ? Clock3 : Mail;
            const template = templates.get(step.template ?? '');
            const title = stepTitle(step, template?.name);
            const delay = parseDelay(step.delay ?? 0);
            elapsed += delay;
            if (kind !== 'email') linear = false;
            const expanded = editor?.key === id + '-edit';
            return (
              <li key={step.id || id} className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Clock3 className="size-3.5" aria-hidden="true" />
                  <span>{delay ? `Wait ${formatDelay(delay)}` : 'Immediately'} after {index ? 'the previous step' : depth ? 'the decision' : 'entry'}</span>
                  {add(index, !templates.size && depth < maxBranchDepth ? 'condition' : 'email', 'Insert step')}
                </div>
                {edit(index)}
                <Card className="min-w-0 rounded-none p-0">
                  <div className="flex flex-wrap items-center gap-1 pr-1">
                    <Button type="button" variant="ghost" className="h-auto min-w-0 flex-1 justify-start gap-2 rounded-none px-3 py-3 text-left whitespace-normal"
                      disabled={!!editor && !expanded} aria-expanded={expanded} aria-controls={id + '-edit'}
                      aria-label={`Edit ${kind} ${name}: ${title}`}
                      onClick={(event) => expanded ? close() : open(id + '-edit', kind, event.currentTarget)}>
                      <Icon aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold wrap-anywhere">{title}</span>
                        {step.template && <span className="mt-1 block text-xs font-normal wrap-anywhere text-muted-foreground">
                          {linear && (elapsed ? formatDelay(elapsed) + ' from entry · ' : 'At entry · ')}
                          {step.id && `${props.sent[step.id] ?? 0} sent · `}
                          {step.variant_from ? 'Version from ' + step.variant_from : template?.variants || step.template}
                        </span>}
                      </span>
                      <ChevronDown className={cn('text-muted-foreground', expanded && 'rotate-180')} aria-hidden="true" />
                    </Button>
                    <div className="flex">
                      <Button type="button" variant="ghost" size="icon-sm" disabled={!!editor}
                        aria-label={`Duplicate ${kind} ${name}`} title="Duplicate step" onClick={() => duplicate({ path, index })}><Copy /></Button>
                      <Button type="button" variant="ghost" size="icon-sm" disabled={!!editor || !index}
                        aria-label={`Move ${kind} ${name} up`} title="Move up" onClick={() => modify(index - 1, 2, step, items[index - 1])}><ArrowUp /></Button>
                      <Button type="button" variant="ghost" size="icon-sm" disabled={!!editor || index === items.length - 1}
                        aria-label={`Move ${kind} ${name} down`} title="Move down" onClick={() => modify(index, 2, items[index + 1], step)}><ArrowDown /></Button>
                    </div>
                  </div>
                  {edit(index, step)}
                  {kind !== 'email' && (
                    <div className="@container">
                      <div className="grid min-w-0 grid-cols-1 border-t @min-[38rem]:grid-cols-2">
                        {(['then', 'else'] as const).map((branch) => {
                          const label = step.wait_for ? (branch === 'then' ? 'Event received' : 'Timed out') : (branch === 'then' ? 'Yes' : 'No');
                          const key = id + '-' + branch;
                          const runs = props.outcomes[step.id + '/' + branch] ?? 0;
                          return (
                            <section key={branch} aria-labelledby={key} className="min-w-0 p-2.5 even:border-t @min-[38rem]:even:border-t-0 @min-[38rem]:even:border-l">
                              <h3 id={key} className="mb-2 flex flex-wrap items-center justify-between gap-1 text-xs">
                                {label}
                                {step.id && <Badge>{runs} {runs === 1 ? 'run' : 'runs'}</Badge>}
                              </h3>
                              {lane(step[branch] ?? [], (children) => modify(index, 1, { ...step, [branch]: children }), key, depth + 1)}
                            </section>
                          );
                        })}
                      </div>
                      <p className="border-t bg-muted/50 px-3 py-2 text-center text-xs text-muted-foreground">Both paths rejoin here. Empty paths continue immediately.</p>
                    </div>
                  )}
                </Card>
              </li>
            );
          })}
        </ol>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {add(items.length, 'email', items.length || depth ? 'Add email' : 'Add first email')}
          {depth < maxBranchDepth && <>
            {add(items.length, 'condition', 'If / else')}
            {add(items.length, 'wait', 'Wait for event')}
          </>}
        </div>
        {edit(items.length)}
      </div>
    );
  }

  const slot = editor?.slot;
  const canvas = view === 'canvas' && Canvas;
  return (
    <form method="post" action={props.action} id="seq-form" onSubmit={validate} data-unsaved={steps !== props.steps || !!editor || undefined}>
      <input type="hidden" name="flow_steps" value={JSON.stringify(steps)} />
      <input type="hidden" name="revision" value={props.revision} />
      <div ref={flow} tabIndex={-1} className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="sequence-flow-title" icon={Workflow} className="mb-0">Flow builder
            <InfoTip label="Editing a flow" text="Saving updates the remaining steps for current runs. Completed steps and previous path choices stay in place. Moving or removing a decision also affects both paths." />
          </CardTitle>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Undo step change" title="Undo"
              disabled={!!editor || !history.index} onClick={() => update({ ...history, index: history.index - 1 })}><Undo2 /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Redo step change" title="Redo"
              disabled={!!editor || history.index === history.items.length - 1} onClick={() => update({ ...history, index: history.index + 1 })}><Redo2 /></Button>
            {Canvas && <div role="group" aria-label="Flow view" className="flex rounded-lg border p-0.5">
              <Button type="button" disabled={!!editor} size="xs" variant={canvas ? 'secondary' : 'ghost'} aria-pressed={!!canvas} onClick={() => setView('canvas')}><Workflow /> Canvas</Button>
              <Button type="button" disabled={!!editor} size="xs" variant={canvas ? 'ghost' : 'secondary'} aria-pressed={!canvas} onClick={() => setView('list')}><List /> List</Button>
            </div>}
            <Button type="button" variant="outline" size="sm" disabled={!!editor || !steps.length} onClick={() => setTesting(true)}><Play /> Test</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
            <Badge>{count} {count === 1 ? 'email' : 'emails'}</Badge>
            <InfoTip label="Flow counts" text="The total includes emails on all paths. Each run follows one path per decision. Conversions count runs that reached the step and met the current goal. Several steps can share one conversion." />
        <p className="text-xs text-muted-foreground" role="status">
          {steps !== props.steps ? 'Unsaved changes. Choose Save flow to keep your edits.'
            : count === 0 ? 'Add and save at least one email before activating.'
            : canvas ? 'Select a step to edit it. Drag the grip to a + to move it.' : 'Select a step to edit it. Use the arrows to reorder.'}
        </p>
        </div>
        {error && <Alert className="text-destructive">{error}</Alert>}
        {conflict && <Alert className="text-destructive wrap-anywhere">Remove {conflict} from stop events or change its wait step before saving.</Alert>}
        {!templates.size && <p className="text-sm text-muted-foreground">Create an <a className="underline" href={props.templatesUrl}>updates template</a> to add emails.</p>}
        {exitEvents.length > 0 && (
          <Alert role="note" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-warning/15 bg-warning-soft text-warning">
            <span className="font-medium">Stops at any point on</span>
            {exitEvents.map((event, index) => <code key={index} className="wrap-anywhere">{event}</code>)}
          </Alert>
        )}
        {canvas ? <Canvas flow={props} steps={steps} title={title} onMove={move} onDuplicate={duplicate}
          onEdit={(slot, button, step) => {
            opener.current = button;
            setError('');
            const kind = step?.wait_for ? 'wait' : step?.condition || (!step && !props.templates.length && depth(slot.path) < maxBranchDepth) ? 'condition' : 'email';
            setEditor({ key: slotKey(slot), kind, slot, step });
          }} /> : <>
          <div className="flex flex-wrap items-center gap-2"><Zap className="size-4" /> Starts on <span className="wrap-anywhere">{title}</span></div>
          {lane(steps, setSteps)}
          <div className="flex items-center gap-2 text-sm"><Check className="size-4" /> Flow ends</div>
        </>}
        {(testing || (slot && editor)) && <Sheet open onOpenChange={open => {
          if (!open) { setTesting(false); close(); }
        }}>
          <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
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
