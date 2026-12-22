import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

export interface TargetBarIconButtonProps {
  /** Accessible name and tooltip, e.g. "Generate code". */
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  className?: string;
}

/**
 * The 28px icon button in a protocol target bar's trailing slot (code
 * generation, copy URL, …). One look across HTTP, GraphQL, gRPC, SSE and MCP.
 */
export function TargetBarIconButton({
  label,
  icon,
  onClick,
  disabled,
  title,
  className,
}: TargetBarIconButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      className={cn(
        'inline-flex items-center justify-center size-7 pointer-coarse:size-9 shrink-0 rounded-sp-btn text-sp-dim',
        'hover:text-sp-text hover:bg-sp-hover transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent/40',
        'disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent',
        className
      )}
    >
      {icon}
    </button>
  );
}
