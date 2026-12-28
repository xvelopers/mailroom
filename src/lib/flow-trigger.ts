export const triggers = {
  created: ['Contact created', 'Start when a new contact is added, including imports. Existing contacts stay out.'],
  updated: ['Contact updated', 'Start when an email address, external ID, language or contact attribute changes.'],
  join: ['Joins a segment', 'Start when someone enters a saved segment after activation. Membership is checked every minute.'],
  leave: ['Leaves a segment', 'Start when a contact stops matching the segment. Only changes after activation count.'],
  topic: ['Subscribes to a topic', 'Start on an explicit subscription. An automatic topic default does not trigger a flow.'],
  event: ['Custom event', 'Start when your app reports the selected event. You can declare a new event here.'],
  opened: ['Email opened', 'Start on the first recorded open of each tracked email using this template. Image blocking can affect results.'],
  clicked: ['Link clicked', 'Start on the first recorded click per tracked email using this template. Messages from this flow are excluded.'],
  date: ['Scheduled date', 'Run once for a saved segment at a specified UTC time. Activate before that date.'],
  manual: ['Manual enrollment', 'Choose existing contacts individually after activating this flow.'],
} as const;

export type TriggerKind = keyof typeof triggers;
export type FlowOptions = {
  events: string[];
  topics: { key: string; name: string }[];
  segments: { id: string; name: string }[];
  templates: { key: string; name: string; variants: string | null }[];
};

export function readTrigger(raw: string): { kind: TriggerKind; target: string; time: number } {
  if (!raw.startsWith('@')) return { kind: 'event', target: raw, time: 0 };
  const [kind, target = '', time = ''] = raw.slice(1).split(':');
  if (kind === 'event' || !Object.hasOwn(triggers, kind)) throw new Error('Unknown trigger.');
  return { kind: kind as TriggerKind, target, time: Number(time) };
}

export function triggerName(raw: string, options: FlowOptions) {
  const { kind, target, time } = readTrigger(raw);
  if (kind === 'event') return target || 'Choose an event';
  const date = kind === 'date' && time && Number.isFinite(new Date(time).getTime())
    ? new Date(time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
  const label = kind === 'topic' ? options.topics.find(t => t.key === target)?.name
    : kind === 'opened' || kind === 'clicked' ? options.templates.find(t => t.key === target)?.name
    : options.segments.find(t => t.id === target)?.name;
  return [date || triggers[kind][0], label || target].filter(Boolean).join(' · ');
}
