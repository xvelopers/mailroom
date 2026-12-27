import { Badge } from './ui/badge';

export function StatusPill({ status }: { status: string | null | undefined }) {
  const label = (status || 'unknown').toLowerCase();
  const tone = ['success', 'verified', 'sent', 'delivered', 'active', 'completed', 'created', 'exists'].includes(label)
    ? 'success'
    : ['pending', 'queued', 'delayed', 'paused', 'not_started', 'skipped'].includes(label)
      ? 'warning'
      : ['failed', 'bounced', 'complained', 'temporary_failure', 'error', 'exited', 'suppressed'].includes(label)
        ? 'destructive'
        : 'secondary';
  return (
    <Badge variant={tone} className="gap-1.5">
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      {label.replace(/_/g, ' ')}
    </Badge>
  );
}

export function ago(ms: number | null | undefined, reference = Date.now()) {
  if (!ms) return '—';
  const delta = reference - ms;
  const seconds = Math.abs(delta) / 1000;
  const value = seconds < 60 ? `${Math.round(seconds)}s`
    : seconds < 3600 ? `${Math.round(seconds / 60)}m`
      : seconds < 86400 ? `${Math.round(seconds / 3600)}h`
        : `${Math.round(seconds / 86400)}d`;
  return delta >= 0 ? `${value} ago` : `in ${value}`;
}
