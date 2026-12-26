import { Braces, Laptop } from 'lucide-react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { HelpTip, Segmented } from '@/components/ui/spatial';
import { formatMessageSchemaForDisplay } from '@/features/grpc/lib/grpcReflection';
import { grpcMethodType } from '@/features/grpc/lib/uploadedServices';
import { isElectron } from '@/lib/shared/platform';
import type { GrpcMethodType, ReflectionMethodInfo } from '@/types';

const METHOD_TYPE_OPTIONS = [
  { value: 'unary', label: 'Unary' },
  { value: 'server-streaming', label: 'Server' },
  { value: 'client-streaming', label: 'Client' },
  { value: 'bidirectional-streaming', label: 'Bidi' },
] as const satisfies ReadonlyArray<{ value: GrpcMethodType; label: string }>;

const METHOD_TYPE_LABEL: Record<GrpcMethodType, string> = {
  unary: 'Unary',
  'server-streaming': 'Server streaming',
  'client-streaming': 'Client streaming',
  'bidirectional-streaming': 'Bidirectional streaming',
};

/**
 * Client-streaming and bidi need a duplex channel only the desktop transport
 * has (see capabilities/grpc.ts); on web they'd fail at send time.
 */
export const GRPC_DESKTOP_ONLY_TYPES: ReadonlySet<GrpcMethodType> = new Set([
  'client-streaming',
  'bidirectional-streaming',
]);
export const GRPC_DESKTOP_ONLY_HINT =
  'Client streaming and bidirectional calls need the Restura desktop app.';

function methodTypeOptions(web: boolean) {
  if (!web) return METHOD_TYPE_OPTIONS;
  return METHOD_TYPE_OPTIONS.map((opt) =>
    GRPC_DESKTOP_ONLY_TYPES.has(opt.value)
      ? {
          value: opt.value,
          disabled: true,
          title: GRPC_DESKTOP_ONLY_HINT,
          label: (
            <span className="inline-flex items-center gap-1">
              {opt.label}
              <Laptop className="size-2.5" aria-label="Desktop only" />
            </span>
          ),
        }
      : opt
  );
}

export interface GrpcMethodContextProps {
  methodType: GrpcMethodType;
  onMethodTypeChange: (methodType: GrpcMethodType) => void;
  selectedMethod: ReflectionMethodInfo | null;
  showSchema: boolean;
  onToggleSchema: () => void;
  /** The schema actions at the end of the line (load, upload). */
  children?: ReactNode;
}

function shortType(name: string): string {
  return name.split('.').pop() || name;
}

/**
 * The line under the service / method picker. With a schema it states the
 * method's call type and message types; without one the call type is the user's
 * choice. Both have the same height, so loading a schema moves nothing.
 */
export function GrpcMethodContext({
  methodType,
  onMethodTypeChange,
  selectedMethod,
  showSchema,
  onToggleSchema,
  children,
}: GrpcMethodContextProps) {
  const web = !isElectron();
  // A saved call type that contradicts the schema stays editable.
  const fromSchema = selectedMethod !== null && grpcMethodType(selectedMethod) === methodType;
  const handleMethodTypeChange = (next: GrpcMethodType) => {
    if (web && GRPC_DESKTOP_ONLY_TYPES.has(next)) {
      toast.info('Desktop only', { description: GRPC_DESKTOP_ONLY_HINT });
      return;
    }
    onMethodTypeChange(next);
  };

  return (
    <>
      <div className="flex min-h-8 flex-wrap items-center gap-x-1.5 gap-y-1">
        {fromSchema ? (
          <span className="flex min-w-0 items-center gap-3 px-1 text-sp-12">
            <span className="shrink-0 text-sp-text">{METHOD_TYPE_LABEL[methodType]}</span>
            {selectedMethod.inputType && selectedMethod.outputType && (
              <span className="truncate font-mono text-sp-11-5 text-sp-muted">
                {shortType(selectedMethod.inputType)} → {shortType(selectedMethod.outputType)}
              </span>
            )}
          </span>
        ) : (
          <>
            <Segmented<GrpcMethodType>
              options={methodTypeOptions(web)}
              value={methodType}
              onChange={handleMethodTypeChange}
              size="sm"
              ariaLabel="gRPC method type"
            />
            <HelpTip label="method type">
              Unary sends one message and gets one back. Server streams the responses, Client
              streams the requests, Bidi streams both. Loading a schema sets this for you.
            </HelpTip>
          </>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {selectedMethod?.inputMessageSchema && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onToggleSchema}
              aria-expanded={showSchema}
              title={showSchema ? 'Hide schema' : 'Show schema'}
            >
              {/* These actions are words; a narrow pane shows their icons instead. */}
              <Braces className="hidden @max-[560px]:block" />
              <span className="@max-[560px]:sr-only">
                {showSchema ? 'Hide schema' : 'Show schema'}
              </span>
            </Button>
          )}
          {children}
        </div>
      </div>

      {showSchema && selectedMethod?.inputMessageSchema && (
        <pre className="max-h-60 overflow-auto rounded-sp-card bg-sp-code p-2.5 font-mono text-sp-11 text-sp-text">
          {formatMessageSchemaForDisplay(selectedMethod.inputMessageSchema)}
        </pre>
      )}
    </>
  );
}

export default GrpcMethodContext;
