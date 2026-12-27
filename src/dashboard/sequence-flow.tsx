import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, Clock3, Mail, Plus, Workflow, Zap } from 'lucide-react';
import { cn } from 'cn';
import { formatDelay, isKey, parseDelay } from '../lib/util';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';

type SequenceStep = {
  id: string;
  delayMinutes: number;
  templateKey: string;
  variantFrom: string;
  sent: number;
};

type DraftStep = SequenceStep & { clientId: string };
type StepEditor = { position: number; step?: DraftStep };
export type ObserveSequenceSettings = (update: (trigger: string, exits: string) => void) => () => void;

export type SequenceFlowProps = {
  action: string;
  templatesUrl: string;
  trigger: string;
  exitEvents: string[];
  templates: { key: string; name: string; variants: string | null }[];
  steps: SequenceStep[];
};

function inputValue(event: { currentTarget: EventTarget }) {
  return (event.currentTarget as EventTarget & { value: string }).value;
}

function elapsedLabel(minutes: number) {
  if (minutes === 0) return 'At entry';
  const days = Math.floor(minutes / 1440);
  const remainder = minutes % 1440;
  if (remainder === 0) return `≈ Day ${days}`;
  const duration = days === 0 ? formatDelay(remainder) : `${days}d ${formatDelay(remainder)}`;
  return `≈ ${duration} from entry`;
}

export function SequenceFlow(props: SequenceFlowProps & { observeSettings?: ObserveSequenceSettings }) {
  const [steps, setSteps] = useState<DraftStep[]>(() => props.steps.map((step) => ({ ...step, clientId: step.id })));
  const [trigger, setTrigger] = useState(props.trigger);
  const [exits, setExits] = useState(props.exitEvents.join(', '));
  const [editor, setEditor] = useState<StepEditor | null>(null);
  const [savePrompt, setSavePrompt] = useState(false);
  const nextDraft = useRef(0);
  const editorOpener = useRef<(HTMLElement & { focus?: () => void }) | null>(null);
  const flow = useRef<(HTMLElement & { focus?: () => void }) | null>(null);
  const templates = new Map(props.templates.map((template) => [template.key, template]));
  const exitEvents = exits.split(',').map((event) => event.trim()).filter(Boolean);

  useEffect(() => props.observeSettings?.((trigger, exits) => {
    setTrigger(trigger);
    setExits(exits);
  }), [props.observeSettings]);

  function openEditor(next: StepEditor, opener: HTMLElement | null) {
    editorOpener.current = opener;
    setSavePrompt(false);
    setEditor(next);
  }

  function closeEditor(removed = false) {
    setEditor(null);
    setSavePrompt(false);
    (removed ? flow.current : editorOpener.current ?? flow.current)?.focus?.();
  }

  function moveEmail(from: number, to: number) {
    setSteps((current) => {
      const next = [...current];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }

  function applyEmail(position: number, existing: DraftStep | undefined, changes: Pick<DraftStep, 'delayMinutes' | 'templateKey' | 'variantFrom'>) {
    const step: DraftStep = {
      id: existing?.id ?? '',
      clientId: existing?.clientId ?? `draft-${nextDraft.current++}`,
      sent: existing?.sent ?? 0,
      ...changes,
    };
    setSteps((current) => {
      const next = [...current];
      next.splice(position, existing ? 1 : 0, step);
      return next;
    });
    closeEditor();
  }

  function validateSequence(event: FormEvent<HTMLFormElement>) {
    if (editor) {
      event.preventDefault();
      setSavePrompt(true);
      return;
    }
    const position = steps.findIndex((step) => !templates.has(step.templateKey));
    if (position === -1) return;
    event.preventDefault();
    openEditor({ position, step: steps[position] }, null);
  }

  function editorAt(position: number, step?: DraftStep) {
    if (editor?.position !== position || editor.step?.clientId !== step?.clientId) return null;
    return (
      <EmailEditor
        key={step?.clientId ?? `add-${position}`} id={`sequence-email-editor-${step?.clientId ?? `add-${position}`}`}
        position={position} step={step} templates={props.templates} templatesUrl={props.templatesUrl}
        savePrompt={savePrompt} onCancel={() => closeEditor()}
        onApply={(changes) => applyEmail(position, step, changes)}
        onRemove={() => {
          setSteps((current) => current.filter((_, index) => index !== position));
          closeEditor(true);
        }}
      />
    );
  }

  const addEmail = (position: number, label: string) => (
    <Button
      type="button" variant="outline" size="sm" disabled={templates.size === 0}
      aria-controls={`sequence-email-editor-add-${position}`} aria-expanded={editor?.position === position && !editor.step}
      onClick={(event) => editor?.position === position && !editor.step
        ? closeEditor()
        : openEditor({ position }, event.currentTarget)}
      aria-label={position < steps.length ? `Add email before email ${position + 1}` : label}
      className="self-start border-dashed"
    >
      <Plus aria-hidden="true" /> {label}
    </Button>
  );

  let elapsed = 0;
  return (
    <form method="post" action={props.action} id="seq-form" onSubmit={validateSequence}>
      <div ref={flow} tabIndex={-1}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="sequence-flow-title" icon={Workflow} className="mb-0">Sequence flow</CardTitle>
          <Badge>{steps.length} {steps.length === 1 ? 'email' : 'emails'}</Badge>
        </div>
        {exitEvents.length > 0 && (
          <Alert role="note" className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-warning/15 bg-warning-soft text-warning">
            <span className="font-medium">Stops at any point on</span>
            {exitEvents.map((event, index) => <code key={index} className="wrap-anywhere">{event}</code>)}
          </Alert>
        )}
        <ol className="relative isolate mx-auto max-w-2xl before:absolute before:inset-y-4 before:left-4 before:-z-10 before:w-px before:bg-border">
          <li className="sequence-node items-center pb-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground"><Zap className="size-4" aria-hidden="true" /></span>
            <span className="min-w-0 text-sm"><span className="mr-2 font-semibold">Starts on</span><code className="wrap-anywhere">{trigger}</code></span>
          </li>
          {steps.map((step, index) => {
            const template = templates.get(step.templateKey);
            elapsed += step.delayMinutes;
            return (
              <li key={step.clientId} className="sequence-node pb-3">
                <input type="hidden" name="step_id" value={step.id} />
                <input type="hidden" name="step_delay" value={step.delayMinutes} />
                <input type="hidden" name="step_template" value={step.templateKey} />
                <input type="hidden" name="step_variant_from" value={step.variantFrom} />
                <div className="col-start-2 mb-2 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Clock3 className="size-3.5 shrink-0" aria-hidden="true" />
                      {step.delayMinutes ? `Wait ${formatDelay(step.delayMinutes)}` : 'Immediately'} after {index === 0 ? 'entry' : `email ${index}`}
                    </span>
                    {addEmail(index, 'Add email')}
                  </div>
                  {editorAt(index)}
                </div>
                <Badge className="col-start-1 row-start-2 mt-3.5 size-7 justify-center self-start justify-self-center border bg-card p-0 tabular-nums">{index + 1}</Badge>
                <Card className="col-start-2 row-start-2 rounded-lg p-0">
                  <Button type="button" variant="ghost" className="h-auto w-full justify-start gap-2.5 px-2.5 py-3 text-left whitespace-normal sm:px-3"
                    onClick={(event) => editor?.step?.clientId === step.clientId ? closeEditor() : openEditor({ position: index, step }, event.currentTarget)}
                    aria-label={`Edit email ${index + 1}: ${template?.name ?? step.templateKey}`}
                    aria-expanded={editor?.step?.clientId === step.clientId} aria-controls={`sequence-email-editor-${step.clientId}`}>
                    <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><Mail aria-hidden="true" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block wrap-anywhere font-semibold">{template?.name ?? step.templateKey}</span>
                      <span className="mt-0.5 block wrap-anywhere text-xs font-normal text-muted-foreground">{elapsedLabel(elapsed)}{step.id && ` · ${step.sent} sent`}</span>
                    </span>
                    {!template && <Badge variant="destructive" className="whitespace-normal">Template missing</Badge>}
                    <ChevronDown className={cn('ml-auto text-muted-foreground transition-transform', editor?.step?.clientId === step.clientId && 'rotate-180')} aria-hidden="true" />
                  </Button>
                  <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-1 border-t px-2 py-1 text-xs text-muted-foreground sm:px-3">
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {step.variantFrom ? <>Version from <code>{step.variantFrom}</code></> : template?.variants ?? step.templateKey}
                    </span>
                    <div className="flex">
                      <Button type="button" variant="ghost" size="icon-sm" disabled={editor !== null || index === 0}
                        aria-label={`Move email ${index + 1} up`} title="Move up" onClick={() => moveEmail(index, index - 1)}><ArrowUp aria-hidden="true" /></Button>
                      <Button type="button" variant="ghost" size="icon-sm" disabled={editor !== null || index === steps.length - 1}
                        aria-label={`Move email ${index + 1} down`} title="Move down" onClick={() => moveEmail(index, index + 1)}><ArrowDown aria-hidden="true" /></Button>
                    </div>
                  </div>
                  {editorAt(index, step)}
                </Card>
              </li>
            );
          })}
          <li className="sequence-node pb-3">
            <div className="col-start-2 flex min-w-0 flex-col gap-2">
              {addEmail(steps.length, steps.length ? 'Add email' : 'Add first email')}
              {editorAt(steps.length)}
              {!templates.size && <p className="text-sm text-muted-foreground">Create an <a href={props.templatesUrl}>updates template</a> to add emails.</p>}
            </div>
          </li>
          <li className="sequence-node items-center">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><Check className="size-4" aria-hidden="true" /></span>
            <span className="text-sm font-medium">Sequence ends</span>
          </li>
        </ol>
      </div>
    </form>
  );
}

function EmailEditor({ id, position, step, templates, templatesUrl, savePrompt, onApply, onCancel, onRemove }: {
  id: string;
  position: number;
  step?: DraftStep;
  templates: SequenceFlowProps['templates'];
  templatesUrl: string;
  savePrompt: boolean;
  onApply: (changes: Pick<DraftStep, 'delayMinutes' | 'templateKey' | 'variantFrom'>) => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const [templateKey, setTemplateKey] = useState(step?.templateKey ?? '');
  const [delay, setDelay] = useState(step ? formatDelay(step.delayMinutes) : position === 0 ? '0' : '1d');
  const [variant, setVariant] = useState(step?.variantFrom ?? '');
  const [error, setError] = useState('');
  const selectedTemplate = templates.find((template) => template.key === templateKey);

  function apply() {
    const variantFrom = variant.trim();
    try {
      const delayMinutes = parseDelay(delay);
      if (!Number.isSafeInteger(delayMinutes)) throw new Error('Enter a shorter delay.');
      if (variantFrom && !isKey(variantFrom)) throw new Error('Use a valid user attribute for the template version.');
      if (!selectedTemplate) throw new Error('Choose an updates template.');
      onApply({ delayMinutes, templateKey, variantFrom });
    } catch (issue) {
      setError((issue as Error).message);
    }
  }

  function handleKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter' && (event.target as { tagName?: string }).tagName === 'INPUT') {
      event.preventDefault();
      apply();
    }
  }

  return (
    <Card id={id} aria-labelledby={`${id}-heading`} className={cn('space-y-3 p-3 sm:p-4', step ? 'rounded-none rounded-b-lg border-0 border-t' : 'rounded-lg')} onKeyDown={handleKey}>
      <h3 id={`${id}-heading`} className="text-sm font-semibold">{step ? `Edit email ${position + 1}` : `Add email ${position + 1}`}</h3>
      <div className="grid gap-3">
        <Field>
          <FieldLabel htmlFor="sequence-email-template">Email template</FieldLabel>
          <NativeSelect id="sequence-email-template" autoFocus value={selectedTemplate ? templateKey : ''} onChange={(event) => setTemplateKey(inputValue(event))}>
            <option value="">Choose a template…</option>
            {templates.map((template) => <option key={template.key} value={template.key}>{template.name} ({template.key})</option>)}
          </NativeSelect>
          {selectedTemplate && <a className={cn(buttonVariants({ variant: 'link', size: 'xs' }), 'h-auto justify-self-start px-0 whitespace-normal underline')} href={`${templatesUrl}/${encodeURIComponent(templateKey)}`} target="_blank" rel="noopener">Open template in a new tab</a>}
        </Field>
        <Field>
          <FieldLabel htmlFor="sequence-email-delay">Delay after {position === 0 ? 'entry' : 'the previous email'}</FieldLabel>
          <Input id="sequence-email-delay" value={delay} onChange={(event) => setDelay(inputValue(event))}
            placeholder="1d" aria-describedby="sequence-email-delay-hint" />
          <span id="sequence-email-delay-hint" className="text-xs text-muted-foreground">Use 0 for immediately, or a delay like 30m, 2h, or 1d.</span>
        </Field>
        <Field>
          <FieldLabel htmlFor="sequence-email-variant">Version from <span className="text-muted-foreground">(optional)</span></FieldLabel>
          <Input id="sequence-email-variant" value={variant} onChange={(event) => setVariant(inputValue(event))} placeholder="onboarding_state" />
          <span className="text-xs text-muted-foreground">A user attribute that selects the template variant.</span>
        </Field>
        {error && <Alert className="border-destructive/20 bg-destructive/5 text-destructive">{error}</Alert>}
      </div>
      {savePrompt && <Alert className="border-destructive/20 bg-destructive/5 text-destructive">Apply or cancel this edit before saving the sequence.</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        {step && <Button type="button" variant="destructive" className="mr-auto" onClick={onRemove}>Remove email</Button>}
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="button" onClick={apply}>{step ? 'Apply changes' : 'Add email'}</Button>
      </div>
    </Card>
  );
}
