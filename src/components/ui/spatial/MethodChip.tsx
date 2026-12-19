import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

export type MethodBadge =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS'
  | 'WS'
  | 'SSE'
  | 'MCP'
  | 'GQL'
  | 'GRPC';

// Each method maps to a Spatial Depth color token (defined in globals.css
// @theme). Single source of truth — the chip never hardcodes a color.
const styles: Record<MethodBadge, string> = {
  GET: '--color-method-get',
  POST: '--color-method-post',
  PUT: '--color-method-put',
  PATCH: '--color-method-patch',
  DELETE: '--color-method-delete',
  HEAD: '--color-method-head',
  OPTIONS: '--color-method-options',
  WS: '--color-method-ws',
  SSE: '--color-method-sse',
  MCP: '--color-method-mcp',
  GQL: '--color-method-gql',
  GRPC: '--color-proto-grpc',
};

export function methodLabel(method: string): MethodBadge {
  return knownBadge(method) ?? 'GET';
}

function knownBadge(method: string): MethodBadge | undefined {
  const upper = method.toUpperCase();
  if (upper === 'DEL' || upper === 'DELETE') return 'DELETE';
  if (upper in styles) return upper as MethodBadge;
  return undefined;
}

// Extension methods (PROPFIND, QUERY…, #857) render verbatim in the neutral
// OPTIONS hue rather than masquerading as GET.
const CUSTOM_METHOD_TOKEN = '--color-method-options';

function displayLabel(method: MethodBadge): string {
  return method === 'DELETE' ? 'DEL' : method;
}

export interface MethodChipProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
  method: string;
  hasPicker?: boolean;
  size?: 'sm' | 'md';
  ref?: React.Ref<HTMLSpanElement>;
}

export function MethodChip({
  method,
  hasPicker,
  size = 'md',
  className,
  style,
  ref,
  ...props
}: MethodChipProps) {
  const key = knownBadge(method);
  const token = key ? styles[key] : CUSTOM_METHOD_TOKEN;
  return (
    <span
      ref={ref}
      className={cn(
        'inline-flex items-center font-mono font-bold tabular-nums',
        key && 'uppercase',
        // sm (lists): coloured text only, fixed width so names align in a column.
        size === 'sm'
          ? 'h-5 min-w-9 shrink-0 px-0 text-sp-10'
          : 'h-7 px-3 text-sp-12 rounded-sp-btn',
        className
      )}
      style={{
        color: `var(${token})`,
        ...(size === 'sm'
          ? {}
          : { background: `color-mix(in srgb, var(${token}) 15%, transparent)` }),
        ...style,
      }}
      {...props}
    >
      {key ? (
        displayLabel(key)
      ) : (
        <span
          className={cn('truncate', size === 'sm' ? 'max-w-full' : 'max-w-[12ch]')}
          title={method}
        >
          {method}
        </span>
      )}
      {hasPicker && (
        <svg
          aria-hidden="true"
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="ml-1 opacity-70"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      )}
    </span>
  );
}
MethodChip.displayName = 'MethodChip';
