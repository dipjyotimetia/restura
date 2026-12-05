import { AlertTriangle } from 'lucide-react';
import { useMemo } from 'react';
import { useVariableStatus } from '@/hooks/useVariableStatus';
import { cn } from '@/lib/shared/utils';
import { findVariableTokens, tokenDisplayStatus } from '@/lib/shared/variableTokens';

type GetStatus = (name: string) => 'resolved' | 'unresolved';

/**
 * `{{var}}` names in `texts` that won't resolve with the active environment,
 * first-seen order, deduplicated. Same grammar and classifier as the inline
 * highlights, so the chip and the highlights never disagree.
 */
export function findUnresolvedInTexts(
  texts: ReadonlyArray<string | undefined>,
  getStatus: GetStatus
): string[] {
  const names = new Set<string>();
  for (const text of texts) {
    if (!text?.includes('{{')) continue;
    for (const token of findVariableTokens(text)) {
      if (tokenDisplayStatus(token.name, getStatus) === 'unresolved') names.add(token.name);
    }
  }
  return Array.from(names);
}

/** Live unresolved-variable names for the given request texts. */
export function useUnresolvedVariables(texts: ReadonlyArray<string | undefined>): string[] {
  const getStatus = useVariableStatus();
  // Join so callers can pass a fresh array each render without re-scanning.
  const key = texts.join('\u0000');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures `texts`.
  return useMemo(() => findUnresolvedInTexts(texts, getStatus), [key, getStatus]);
}

export interface UnresolvedVariablesChipProps {
  /** Variable names (without braces) that won't resolve when sent. */
  names: ReadonlyArray<string>;
  className?: string;
}

/**
 * Warning chip in a protocol target bar: "{n} unresolved". Never blocks the
 * send; the tooltip lists every variable that will go out as-is.
 */
export function UnresolvedVariablesChip({ names, className }: UnresolvedVariablesChipProps) {
  if (names.length === 0) return null;
  const list = names.map((v) => `{{${v}}}`);
  return (
    <span
      data-testid="unresolved-vars"
      role="img"
      aria-label={`Unresolved variables: ${list.join(', ')}`}
      title={`These variables won't resolve with the active environment and will be sent as-is:\n${list.join('\n')}`}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 h-7 px-2 rounded-sp-chip border border-warning/30 bg-warning/10 text-sp-11 font-mono text-warning',
        className
      )}
    >
      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
      <span aria-hidden="true">{names.length} unresolved</span>
    </span>
  );
}
