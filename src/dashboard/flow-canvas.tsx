import { useEffect, useMemo, useRef, useState } from 'react';
import { Background, BaseEdge, getSmoothStepPath, Handle, Panel, Position, ReactFlow, useNodesState, useReactFlow, useViewportStore, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import { graphlib, layout } from '@dagrejs/dagre';
import { Check, Clock3, Copy, GitBranch, GripVertical, Mail, Maximize, Minus, Plus, Zap } from 'lucide-react';
import { cn } from 'cn';
import { type StepInput } from '../lib/automation';
import { formatDelay, parseDelay } from '../lib/util';
import { stepTitle, type FlowCanvasProps } from './sequence-flow';
import { canMove, slotKey, type Slot } from './flow-tree';
import { Button } from './ui/button';
import '@xyflow/react/dist/style.css';

type Block = Node<{
  type: 'start' | 'end' | 'step' | 'insert';
  title: string;
  detail?: string;
  meta?: string;
  step?: StepInput;
  slot?: Slot;
  highlighted?: boolean;
  active?: boolean;
  locked?: boolean;
  edit?: (button: HTMLElement) => void;
  duplicate?: () => void;
}, 'block'>;

function BlockView({ id, data, dragging }: NodeProps<Block>) {
  const { type, title, step, detail, meta } = data;
  const Icon = type === 'start' ? Zap : step?.condition ? GitBranch : step?.wait_for ? Clock3 : Mail;
  return <>
    {type !== 'start' && <Handle type="target" position={Position.Top} className="opacity-0!" />}
    {type === 'end' ? (
      <Button type="button" className={cn('nodrag nopan pointer-events-auto h-full w-full rounded-full bg-background text-xs text-muted-foreground',
        data.active && 'border-foreground ring-1 ring-foreground')} variant="outline" aria-pressed={data.active} aria-label="Edit end settings"
        onClick={event => data.edit?.(event.currentTarget)}><Check className="size-3.5" />End</Button>
    ) : type === 'insert' ? (
      <div className="flex h-full flex-col items-center justify-between gap-1">
        {title && <div className="bg-background px-2 py-0.5 text-xs font-medium">{title} {detail && <span className="text-muted-foreground">· {detail}</span>}</div>}
        <Button type="button" size="icon-sm" variant="outline" id={'flow-add-' + id} aria-label={'Insert step' + (title ? ' · ' + title : '')}
          aria-pressed={data.active} className={cn('nodrag nopan pointer-events-auto rounded-full bg-background', data.active && 'border-foreground ring-1 ring-foreground', data.highlighted && 'scale-125 bg-foreground text-background ring-4 ring-ring/30')}
          onClick={event => data.edit?.(event.currentTarget)}><Plus /></Button>
      </div>
    ) : (
      <div className={cn('flex h-full items-center border bg-card text-card-foreground', data.active && 'border-foreground ring-1 ring-foreground', dragging && 'border-foreground opacity-80')}>
        {step && <span className={cn('flow-grip flex h-full w-6 shrink-0 items-center justify-center text-muted-foreground', data.locked ? 'opacity-30' : 'cursor-grab active:cursor-grabbing')}
          title="Drag onto a + to move this step"><GripVertical className="size-4" /></span>}
        <button type="button" className={cn('nodrag nopan pointer-events-auto flex h-full min-w-0 flex-1 items-center gap-2 text-left hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring', !step && 'px-3')}
          aria-pressed={data.active} aria-label={(step ? 'Edit step · ' : 'Edit trigger · ') + title} title={title}
          onClick={event => data.edit?.(event.currentTarget)}>
          <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-md bg-muted',
            type === 'start' && 'bg-foreground text-background',
            step?.condition && 'bg-warning-soft text-warning', step?.wait_for && 'bg-success-soft text-success')}>
            <Icon className="size-4" />
          </span>
          <span className="grid min-w-0 gap-0.5">
            <span className="truncate text-[11px] text-muted-foreground">{detail}</span>
            <span className="line-clamp-2 text-[13px] leading-4 font-semibold wrap-anywhere">{title}</span>
            {meta && <span className="truncate text-[11px] text-muted-foreground" title={meta}>{meta}</span>}
          </span>
        </button>
        {step && <Button type="button" variant="ghost" size="icon-sm" title="Duplicate step" aria-label={'Duplicate · ' + title}
          disabled={data.locked} className="nodrag mr-1 text-muted-foreground" onClick={data.duplicate}><Copy /></Button>}
      </div>
    )}
    {type !== 'end' && <Handle type="source" position={Position.Bottom} className="opacity-0!" />}
  </>;
}

// Keep a short branch vertical until its sibling finishes, then join below both.
function MergeEdge(props: EdgeProps) {
  const [path] = getSmoothStepPath({ ...props, offset: 4, centerY: props.targetY - 12 });
  return <BaseEdge id={props.id} path={path} style={props.style} />;
}
const edgeTypes = { merge: MergeEdge };

const nodeTypes = { block: BlockView };
function graphFor(props: FlowCanvasProps) {
  const { flow, steps, title } = props;
  const nodes: Block[] = [];
  const edges: Edge[] = [];
  const graph = new graphlib.Graph().setGraph({ rankdir: 'BT', ranker: 'longest-path', nodesep: 24, ranksep: 32, marginx: 24, marginy: 24 });
  graph.setDefaultEdgeLabel(() => ({}));
  function add(id: string, data: Block['data'], width: number, height: number, parents: string[]) {
    graph.setNode(id, { width, height });
    nodes.push({ id, data: { ...data, active: props.selected === id, locked: props.locked }, position: { x: 0, y: 0 }, type: 'block', width, height, style: { width, height },
      draggable: !!data.step && !props.locked, dragHandle: '.flow-grip', selectable: false });
    for (const source of parents) {
      // Rank from the trigger so both branch labels start at the same height.
      graph.setEdge(id, source);
      edges.push({ id: source + '/' + id, source, target: id, ...(parents.length > 1 ? { type: 'merge' } : { type: 'smoothstep', pathOptions: { offset: 4 } }), style: { stroke: 'var(--muted-foreground)', strokeWidth: 1.25, opacity: 0.65 } });
    }
    return id;
  }
  function lane(items: StepInput[], path: string, parent: string, branch?: string, runs?: number): string {
    let incoming = [parent];
    for (let index = 0; index <= items.length; index++) {
      const slot = { path, index };
      const key = slotKey(slot);
      const label = index ? '' : branch || '';
      const point = add(key + '-add', {
        type: 'insert', title: label, slot, detail: runs != null ? String(runs) : undefined,
        edit: button => props.onEdit(slot, button),
      }, label ? 176 : 28, label ? 56 : 28, incoming);
      if (index === items.length) return point;
      const step = items[index];
      const template = flow.templates.find(t => t.key === step.template);
      const delay = parseDelay(step.delay ?? 0);
      const type = step.condition ? 'If / else' : step.wait_for ? 'Wait for event' : 'Send email';
      const totals = step.id && flow.stepsReached[step.id];
      const meta = step.id ? [
        step.template ? (flow.sent[step.id] || 0) + ' sent' : (totals && totals.reached || 0) + ' runs',
        flow.converted != null ? (totals && totals.converted || 0) + ' converted' : '',
      ].filter(Boolean).join(' · ') : 'Unsaved step';
      const node = add(key, {
        type: 'step', title: stepTitle(step, template?.name) || type, detail: type + (delay ? ' · after ' + formatDelay(delay) : ''),
        step, slot, meta, edit: button => props.onEdit(slot, button, step), duplicate: () => props.onDuplicate(slot),
      }, 272, 92, [point]);
      incoming = step.template ? [node] : (['then', 'else'] as const).map(side =>
        lane(step[side] ?? [], key + '-' + side, node, step.wait_for
          ? side === 'then' ? 'Event received' : 'Timed out'
          : side === 'then' ? 'Yes' : 'No', step.id ? flow.outcomes[step.id + '/' + side] ?? 0 : undefined));
    }
    return parent;
  }
  add('start', { type: 'start', title, detail: 'Start flow',
    meta: flow.enrolled + ' enrolled' + (flow.converted != null ? ' · ' + flow.converted + ' converted' : ''),
    edit: button => props.onSelect('start', button),
  }, 272, 86, []);
  const last = lane(steps, 'flow', 'start');
  add('end', { type: 'end', title: 'End', edit: button => props.onSelect('end', button) }, 80, 30, [last]);
  layout(graph);
  for (const node of nodes) {
    const { x, y, width, height } = graph.node(node.id);
    node.position = { x: x - width / 2, y: y - height / 2 };
  }
  // Reserve equal-width lanes for the entire depth of a split. Dagre's
  // default compaction can otherwise put a short path behind a longer one.
  const byId = new Map(nodes.map(node => [node.id, node]));
  function align(items: StepInput[], path: string, center: number): number {
    let width = 272;
    for (let i = 0; i <= items.length; i++) {
      const key = slotKey({ path, index: i });
      const place = (id: string) => {
        const node = byId.get(id)!;
        node.position.x = center - node.width! / 2;
      };
      place(key + '-add');
      if (i === items.length) break;
      place(key);
      const step = items[i];
      if (!step.template) {
        const left = align(step.then ?? [], key + '-then', 0);
        const right = align(step.else ?? [], key + '-else', 0);
        const span = left + 24 + right;
        width = Math.max(width, span);
        for (const node of nodes) {
          if (node.id.startsWith(key + '-then-')) node.position.x += center - (right + 24) / 2;
          if (node.id.startsWith(key + '-else-')) node.position.x += center + (left + 24) / 2;
        }
      }
    }
    return width;
  }
  const center = graph.node('start').x;
  align(steps, 'flow', center);
  byId.get('end')!.position.x = center - 40;
  return { nodes, edges };
}

const fitOptions = { padding: { top: '68px', bottom: '64px', x: '20px' }, maxZoom: 1 } as const;

function Zoom({ nodes }: { nodes: Block[] }) {
  const { zoomIn, zoomOut, fitView, setViewport } = useReactFlow();
  const width = useViewportStore(state => state.width);
  const height = useViewportStore(state => state.height);
  const start = nodes[0].position;
  const previous = useRef({ width: 0, height: 0, count: 0, center: 0 });
  useEffect(() => {
    if (!width || !height) return;
    const center = start.x + nodes[0].width! / 2;
    const prev = previous.current;
    previous.current = { width, height, count: nodes.length, center };
    const resize = prev.width !== width || prev.height !== height;
    if (!resize && prev.count === nodes.length && prev.center === center) return;
    const bounds = nodes.reduce((box, n) => ({
      left: Math.min(box.left, n.position.x),
      right: Math.max(box.right, n.position.x + n.width!),
      bottom: Math.max(box.bottom, n.position.y + n.height!),
    }), { left: center, right: center, bottom: start.y });
    const scale = Math.min((width - 40) / (bounds.right - bounds.left), (height - 132) / (bounds.bottom - start.y));
    if (scale >= 0.75) {
      void fitView(fitOptions);
    } else if (resize) {
      // On phones and long flows, begin at the trigger and let Fit show the overview.
      const zoom = Math.min(1, (width - 32) / nodes[0].width!);
      void setViewport({ x: width / 2 - center * zoom, y: 76 - start.y * zoom, zoom });
    }
  }, [width, height, nodes, start, fitView, setViewport]);
  return <Panel position="bottom-left" className="flex gap-0.5 rounded-lg border bg-background p-1">
    <Button size="icon-sm" type="button" variant="ghost" aria-label="Zoom out" onClick={() => void zoomOut()}><Minus /></Button>
    <Button size="icon-sm" type="button" variant="ghost" aria-label="Zoom in" onClick={() => void zoomIn()}><Plus /></Button>
    <Button size="sm" type="button" variant="ghost" onClick={() => void fitView(fitOptions)}><Maximize />Fit</Button>
  </Panel>;
}

export function FlowCanvas(props: FlowCanvasProps) {
  const graph = useMemo(() => graphFor(props), [props.flow, props.steps, props.title, props.selected, props.locked]);
  const [nodes, setNodes, onNodesChange] = useNodesState(graph.nodes);
  const target = useRef<Block | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  useEffect(() => { setNodes(graph.nodes); }, [graph, setNodes]);
  function dropTarget(event: MouseEvent | TouchEvent, node: Block) {
    const pointer = 'touches' in event ? event.changedTouches[0] : event;
    if (!pointer || !node.data.slot) return;
    let distance = 48;
    let nearest: Block | undefined;
    for (const point of graph.nodes) {
      if (point.data.type !== 'insert' || !canMove(props.steps, node.data.slot, point.data.slot!)) continue;
      const rect = document.getElementById('flow-add-' + point.id)?.getBoundingClientRect();
      if (!rect) continue;
      const d = Math.hypot(rect.left + rect.width / 2 - pointer.clientX, rect.top + rect.height / 2 - pointer.clientY);
      if (d < distance) { distance = d; nearest = point; }
    }
    return nearest;
  }
  return <div className="relative h-full w-full bg-muted/30" data-flow-canvas="">
    <ReactFlow<Block> nodes={nodes} edges={graph.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange}
      onPaneClick={() => props.onSelect('flow')}
      nodesConnectable={false} edgesReconnectable={false} elementsSelectable={false} deleteKeyCode={null}
      minZoom={0.12} maxZoom={1.6}
      onNodeDragStart={() => setDragging(true)}
      onNodeDrag={(event, node) => {
        const next = dropTarget(event, node);
        if (next === target.current) return;
        target.current = next;
        setNodes(current => current.map(n => n.data.type === 'insert'
          ? { ...n, data: { ...n.data, highlighted: n.id === next?.id } } : n));
      }}
      onNodeDragStop={(event, node) => {
        const next = dropTarget(event, node);
        target.current = undefined;
        setDragging(false);
        setNodes([...graph.nodes]);
        if (next) props.onMove(node.data.slot!, next.data.slot!);
      }}>
      <Background gap={20} size={1.2} color="color-mix(in srgb, var(--muted-foreground) 25%, transparent)" />
      <Zoom nodes={graph.nodes} />
      {dragging && <Panel position="top-center" className="rounded border bg-background px-3 py-1 text-xs">Drop on a + to move</Panel>}
    </ReactFlow>
  </div>;
}
