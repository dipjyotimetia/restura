import type { ReactNode } from 'react';
import { Floater } from '@/components/ui/spatial';
import { formatMessageSchemaForDisplay } from '@/features/grpc/lib/grpcReflection';
import type { GrpcMethodType, ReflectionMethodInfo } from '@/types';

const METHOD_TYPE_DESC: Record<GrpcMethodType, string> = {
  unary: 'Single request, single response',
  'server-streaming': 'Single request, streamed responses',
  'client-streaming': 'Streamed requests, single response',
  'bidirectional-streaming': 'Streamed requests and responses',
};

export interface GrpcMethodContextProps {
  methodName: string;
  methodType: GrpcMethodType;
  selectedMethod: ReflectionMethodInfo | null;
  showSchema: boolean;
  onToggleSchema: () => void;
  /** Per-call controls at the end of the line (the deadline). */
  children?: ReactNode;
}

function shortType(name: string | undefined): string {
  if (!name) return '—';
  const last = name.split('.').pop();
  return last || name;
}

/**
 * Floater showing the currently selected method's name, signature
 * (in/out types), description, and a "Show schema" toggle. Pure
 * presentation — the schema panel collapse/expand is parent-owned.
 */
export function GrpcMethodContext({
  methodName,
  methodType,
  selectedMethod,
  showSchema,
  onToggleSchema,
  children,
}: GrpcMethodContextProps) {
  const displayName = methodName || selectedMethod?.name;
  const inputType = shortType(selectedMethod?.inputType);
  const outputType = shortType(selectedMethod?.outputType);
  const description = METHOD_TYPE_DESC[methodType];

  return (
    <Floater className="shrink-0 px-3 py-1.5">
      <div className="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-0.5">
        {displayName ? (
          <span className="font-mono font-semibold text-sp-13 text-sp-text">{displayName}</span>
        ) : (
          <span className="text-sp-13 text-sp-muted">No method selected</span>
        )}
        <span className="text-sp-11 text-sp-muted">{description}</span>
        {selectedMethod && (
          <span className="font-mono text-sp-11-5">
            <span className="text-sp-dim">in </span>
            <span style={{ color: 'var(--color-proto-ws)' }}>{inputType}</span>
            <span className="text-sp-dim"> → </span>
            <span className="text-sp-dim">out </span>
            <span style={{ color: 'var(--color-proto-ws)' }}>{outputType}</span>
          </span>
        )}
        <div className="flex-1" />
        {selectedMethod?.inputMessageSchema && (
          <button
            type="button"
            onClick={onToggleSchema}
            className="rounded-sp-chip px-1 font-sans text-sp-12 text-sp-accent hover:underline"
            aria-expanded={showSchema}
          >
            {showSchema ? 'Hide schema' : 'Show schema'}
          </button>
        )}
        {children}
      </div>

      {showSchema && selectedMethod?.inputMessageSchema && (
        <pre className="mt-2.5 max-h-60 overflow-auto rounded-sp-card border border-sp-line bg-sp-code p-2.5 font-mono text-sp-11 text-sp-text">
          {formatMessageSchemaForDisplay(selectedMethod.inputMessageSchema)}
        </pre>
      )}
    </Floater>
  );
}

export default GrpcMethodContext;
