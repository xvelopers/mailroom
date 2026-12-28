import { maxBranchDepth, type StepInput } from '../lib/automation';

export type Slot = { path: string; index: number };
export const slotKey = ({ path, index }: Slot) => path + '-' + index;
export const depth = (path: string) => (path.split('-').length - 1) / 2;

export function stepsAt(steps: StepInput[], path: string) {
  const parts = path.split('-');
  for (let i = 1; i < parts.length; i += 2) {
    steps = steps[Number(parts[i])][parts[i + 1] as 'then' | 'else'] ?? [];
  }
  return steps;
}

// Paths refer to the unmodified tree. A single traversal keeps target indices
// stable even if a parent changes position as a result of a drop.
export function spliceTree(steps: StepInput[], remove?: Slot, insert?: Slot, value?: StepInput) {
  function visit(items: StepInput[], path: string): StepInput[] {
    const next: StepInput[] = [];
    for (let i = 0; i <= items.length; i++) {
      if (insert?.path === path && insert.index === i && value) next.push(value);
      if (i === items.length || (remove?.path === path && remove.index === i)) continue;
      const item = items[i];
      if (item.template) next.push(item);
      else next.push({ ...item, then: visit(item.then ?? [], path + '-' + i + '-then'),
        else: visit(item.else ?? [], path + '-' + i + '-else') });
    }
    return next;
  }
  return visit(steps, 'flow');
}

function height(step: StepInput): number {
  return step.template ? 0 : 1 + Math.max(0, ...[...(step.then ?? []), ...(step.else ?? [])].map(height));
}

export function canMove(steps: StepInput[], from: Slot, to: Slot) {
  if (to.path.startsWith(slotKey(from) + '-')) return false;
  if (from.path === to.path && (from.index === to.index || from.index + 1 === to.index)) return false;
  const item = stepsAt(steps, from.path)[from.index];
  return !!item && height(item) + depth(to.path) <= maxBranchDepth;
}

export function duplicateStep(step: StepInput): StepInput {
  const { id, ...copy } = step;
  if (step.then) copy.then = step.then.map(duplicateStep);
  if (step.else) copy.else = step.else.map(duplicateStep);
  return copy;
}
