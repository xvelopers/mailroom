import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, Clock3, GitBranch, Mail, Plus, Workflow, Zap } from 'lucide-react';
import { cn } from 'cn';
import { maxBranchDepth, operators, type StepInput } from '../lib/automation';
import { formatDelay, parseDelay } from '../lib/util';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { InfoTip } from './ui/info-tip';
import { AutomationEditor, type StepKind } from './automation-editor';

export type ObserveSequenceSettings = (update: (trigger: string, exits: string) => void) => () => void;

export type SequenceFlowProps = {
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

function stepTitle(step: StepInput, template?: string) {
  if (step.wait_for) return `Wait for ${step.wait_for.event} · up to ${formatDelay(parseDelay(step.wait_for.timeout))}`;
  if (!step.condition) return template || step.template;
  const { source, field, operator, value } = step.condition;
  return `If ${source === 'event' ? 'event' : 'contact'}.${field} ${operators[operator]}${value == null ? '' : ' ' + value}`;
}

type Editor = { key: string; kind: StepKind };
type FocusTarget = HTMLElement & { focus?: () => void };

export function SequenceFlow(props: SequenceFlowProps & { observeSettings?: ObserveSequenceSettings }) {
  const [steps, setSteps] = useState(props.steps);
  const [trigger, setTrigger] = useState(props.trigger);
  const [exits, setExits] = useState(props.exitEvents.join(', '));
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState('');
  const opener = useRef<FocusTarget | null>(null);
  const flow = useRef<FocusTarget | null>(null);
  const templates = new Map(props.templates.map((template) => [template.key, template]));
  const exitEvents = exits.split(',').map((event) => event.trim()).filter(Boolean);
  const count = emailCount(steps);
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
    if (editor || conflict) {
      event.preventDefault();
      if (editor) setError('Finish or cancel the open step before saving the sequence.');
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

  return (
    <form method="post" action={props.action} id="seq-form" onSubmit={validate}>
      <input type="hidden" name="flow_steps" value={JSON.stringify(steps)} />
      <input type="hidden" name="revision" value={props.revision} />
      <div ref={flow} tabIndex={-1} className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="sequence-flow-title" icon={Workflow} className="mb-0">Sequence flow
            <InfoTip label="Editing a sequence" text="Saving updates the remaining steps for current runs. Completed steps and previous path choices stay in place. Moving or removing a decision also affects both paths." />
          </CardTitle>
          <div className="flex items-center gap-1">
            <Badge>{count} {count === 1 ? 'email' : 'emails'}</Badge>
            <InfoTip label="Sequence counts" text="The total includes emails on all paths. Each run follows one path per decision. Path counts include all runs that chose that path." />
          </div>
        </div>
        <p className="text-xs text-muted-foreground" role="status">
          {steps !== props.steps ? 'Unsaved changes. Choose Save sequence to keep your edits.'
            : count === 0 ? 'Add and save at least one email before activating.'
            : 'Select a step to edit it. Use the arrows to move it with its delay.'}
        </p>
        {error && <Alert className="text-destructive">{error}</Alert>}
        {conflict && <Alert className="text-destructive wrap-anywhere">Remove {conflict} from stop events or change its wait step before saving.</Alert>}
        {!templates.size && <p className="text-sm text-muted-foreground">Create an <a className="underline" href={props.templatesUrl}>updates template</a> to add emails.</p>}
        {exitEvents.length > 0 && (
          <Alert role="note" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-warning/15 bg-warning-soft text-warning">
            <span className="font-medium">Stops at any point on</span>
            {exitEvents.map((event, index) => <code key={index} className="wrap-anywhere">{event}</code>)}
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-2"><Zap className="size-4" /> Starts on <code className="wrap-anywhere">{trigger}</code></div>
        {lane(steps, setSteps)}
        <div className="flex items-center gap-2 text-sm"><Check className="size-4" /> Sequence ends</div>
      </div>
    </form>
  );
}
