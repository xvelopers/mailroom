import type { SequenceStep } from '../env';
import { assertKey, formatDelay, HttpError, newId, parseDelay } from './util';

export const operators = {
  equals: 'equals', not_equals: 'does not equal', contains: 'contains',
  gt: 'is greater than', lt: 'is less than', exists: 'exists', not_exists: 'is missing',
};
export const maxBranchDepth = 4;
export type Condition = {
  source: 'contact' | 'event';
  field: string;
  operator: keyof typeof operators;
  value?: string | number | boolean;
};
export type StepInput = {
  id?: string;
  delay?: number | string;
  template?: string;
  variant_from?: string | null;
  condition?: Condition;
  wait_for?: { event: string; timeout: string | number };
  then?: StepInput[];
  else?: StepInput[];
};
export type Progress = Record<string, 'sent' | 'then' | 'else'>;

function invalid(message: string): never {
  throw new HttpError(400, message, 'invalid_step');
}

export function duration(value: unknown) {
  const minutes = parseDelay(value);
  if (!Number.isSafeInteger(minutes * 60_000) || minutes > 100 * 365 * 1440) invalid('Enter a shorter delay.');
  return minutes;
}

export function validateCondition(rule: Condition): Condition {
  if (!rule || !['contact', 'event'].includes(rule.source) || !Object.hasOwn(operators, rule.operator)) {
    invalid('Choose a condition source and comparison.');
  }
  const { source, field, operator, value } = rule;
  assertKey(field, 'condition field');
  if (operator === 'exists' || operator === 'not_exists') return { source, field, operator };
  if (!['string', 'number', 'boolean'].includes(typeof value) || !String(value).trim()) invalid('Enter a comparison value.');
  if ((operator === 'gt' || operator === 'lt') && !Number.isFinite(Number(value))) invalid('Enter a number to compare.');
  return { source, field, operator, value };
}

export function matchesCondition(rule: Condition, contact: Record<string, unknown>, event: Record<string, unknown>) {
  const source = rule.source === 'contact' ? contact : event;
  const actual = Object.hasOwn(source, rule.field) ? source[rule.field] : undefined;
  if (rule.operator === 'exists') return actual != null;
  if (rule.operator === 'not_exists') return actual == null;
  if (actual == null || typeof actual === 'object') return false;
  const expected = String(rule.value);
  switch (rule.operator) {
    case 'equals': return String(actual) === expected;
    case 'not_equals': return String(actual) !== expected;
    case 'contains': return String(actual).includes(expected);
    case 'gt': return !!String(actual).trim() && Number(actual) > Number(expected);
    case 'lt': return !!String(actual).trim() && Number(actual) < Number(expected);
  }
}

/** A preorder tree has no dangling links or cycles. IDs survive edits within a sequence. */
export function flattenSteps(sequenceId: string, inputs: StepInput[], before: SequenceStep[]) {
  const result: SequenceStep[] = [];
  const old = new Map(before.map((step) => [step.id, step]));
  const visit = (steps: StepInput[], depth: number, parent?: string, branch?: 'then' | 'else') => {
    if (!Array.isArray(steps)) invalid('Steps must be a list.');
    for (const input of steps) {
      if (!input || [input.template, input.condition, input.wait_for].filter(Boolean).length !== 1) {
        invalid('Choose exactly one email template, condition, or event wait per step.');
      }
      const prior = input.id ? old.get(input.id) : undefined;
      if (input.id && !prior) invalid('Unknown or repeated step ID. Reload the sequence before editing it again.');
      if (prior) {
        old.delete(prior.id);
        if (!!prior.condition !== !!input.condition || !!prior.wait_event !== !!input.wait_for) {
          invalid('To change a step type, add a new step with a new ID.');
        }
      }
      const step: SequenceStep = {
        id: prior?.id ?? newId('stp'), sequence_id: sequenceId, position: result.length + 1,
        delay_minutes: duration(input.delay ?? 0), template_key: '', variant_from: null,
        parent_step_id: parent ?? null, branch: branch ?? null,
      };
      result.push(step);
      if (input.template) {
        if (input.then || input.else) invalid('Only conditions and event waits can have branches.');
        step.template_key = assertKey(input.template, 'template key');
        if (input.variant_from) step.variant_from = assertKey(input.variant_from, 'version attribute');
        continue;
      }
      if (depth >= maxBranchDepth) invalid(`Nest up to ${maxBranchDepth} decisions.`);
      if (input.condition) step.condition = JSON.stringify(validateCondition(input.condition));
      if (input.wait_for) {
        step.wait_event = assertKey(input.wait_for.event, 'wait event');
        step.timeout_minutes = duration(input.wait_for.timeout);
        if (!step.timeout_minutes) invalid('An event wait needs a timeout of at least one minute.');
      }
      visit(input.then ?? [], depth + 1, step.id, 'then');
      visit(input.else ?? [], depth + 1, step.id, 'else');
    }
  };
  visit(inputs, 0);
  return result;
}

export function stepTree(steps: SequenceStep[]) {
  const roots: StepInput[] = [];
  const nodes = new Map<string, StepInput>();
  for (const step of steps) {
    const node = {
      id: step.id, position: step.position, delay_minutes: step.delay_minutes, delay: formatDelay(step.delay_minutes),
      ...(step.condition || step.wait_event ? {
        then: [], else: [],
        ...(step.condition ? { condition: JSON.parse(step.condition) as Condition } :
          { wait_for: { event: step.wait_event!, timeout: formatDelay(step.timeout_minutes!) } }),
      } : { template: step.template_key, variant_from: step.variant_from }),
    };
    nodes.set(step.id, node);
    if (step.parent_step_id) nodes.get(step.parent_step_id)![step.branch!]!.push(node);
    else roots.push(node);
  }
  return roots;
}

/** Follow chosen branches, skipping siblings on the other path and steps already run. */
export function nextStep(steps: SequenceStep[], position: number, progress: Progress) {
  const reachable = new Set<string>();
  for (const step of steps) {
    const parent = step.parent_step_id;
    if (parent && (!reachable.has(parent) || progress[parent] !== step.branch)) continue;
    reachable.add(step.id);
    if (step.position > position && !progress[step.id]) return step;
  }
}
