import type { ReactElement } from 'react';
import { CAPABILITIES, type CapabilityName } from '@/lib/shared/capabilities';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isElectron } from '@/lib/shared/platform';

interface Props {
  feature: CapabilityName;
  className?: string;
}

/**
 * Subtle inline tag rendered next to controls for features that aren't
 * available in the current target (Gap #10). Always derives state from
 * `capabilities.ts` — never hardcode a "desktop only" string elsewhere.
 */
export function CapabilityBadge({ feature, className }: Props): ReactElement | null {
  const row = CAPABILITIES[feature];
  if (!row) return null;
  if (hasCapability(feature)) return null;
  const other = isElectron() ? 'Web only' : 'Desktop only';
  const title = row.notes ? `${row.label} — ${row.notes}` : row.label;
  return (
    <span
      className={`inline-flex items-center rounded-sp-chip border border-sp-line bg-sp-surface-lo px-1.5 py-px text-sp-11 font-medium text-sp-muted ${className ?? ''}`}
      title={title}
      aria-label={`Feature unavailable: ${other}`}
    >
      {other}
    </span>
  );
}
