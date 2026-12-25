import { cn } from '@/lib/shared/utils';

const STATES: Record<string, { label: string; tone: string }> = {
  waiting: { label: 'Waiting', tone: 'text-sp-muted' },
  queued: { label: 'Waiting', tone: 'text-sp-muted' },
  streaming: { label: 'Running', tone: 'text-sp-muted' },
  running: { label: 'Running', tone: 'text-sp-muted' },
  cancelling: { label: 'Stopping', tone: 'text-sp-muted' },
  cancelled: { label: 'Stopped', tone: 'text-sp-muted' },
  interrupted: { label: 'Interrupted', tone: 'text-sp-muted' },
  partial: { label: 'Partly failed', tone: 'text-warning' },
  failed: { label: 'Failed', tone: 'text-destructive' },
  error: { label: 'Error', tone: 'text-destructive' },
};

/** A run or result state worth noticing. Done and passed are the default, so they show nothing. */
export function StatusChip({ state, reason }: { state: string; reason?: string | undefined }) {
  if (state === 'done' || state === 'passed') return null;
  const { label, tone } = STATES[state] ?? { label: state, tone: 'text-sp-muted' };
  return (
    <span className={cn('text-sp-11 font-medium', tone)}>
      {reason ? `${label}: ${reason}` : label}
    </span>
  );
}
