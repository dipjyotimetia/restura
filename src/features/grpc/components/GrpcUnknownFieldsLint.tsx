import { findUnknownJsonFields } from '@shared/protocol/grpc-unknown-fields';
import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import {
  parseMessageForLint,
  removeJsonKeys,
  renameJsonKey,
  resolveInputMessage,
  schemaSourceFromSnapshot,
} from '@/features/grpc/lib/unknownFields';
import { cn } from '@/lib/shared/utils';
import { useActiveRequest } from '@/store/selectors';
import { useSettingsStore } from '@/store/useSettingsStore';

interface GrpcUnknownFieldsLintProps {
  /** Applies a quick-fix edit to the request message (the builder's change handler). */
  onMessageChange: (message: string) => void;
}

/**
 * Live lint for the gRPC request editor (#944): flags JSON keys the selected
 * method's input message doesn't define, with did-you-mean rename quick fixes.
 * Follows Settings → Requests → gRPC "Unknown request fields": `warn` (fields
 * are dropped on send), `block` (send refused), `off` (hidden).
 *
 * Needs an authoritative schema on the request — an upload, or reflection
 * descriptors (desktop); otherwise it stays quiet.
 */
export function GrpcUnknownFieldsLint({ onMessageChange }: GrpcUnknownFieldsLintProps) {
  const request = useActiveRequest('grpc');
  const mode = useSettingsStore((s) => s.settings.grpcUnknownFields ?? 'warn');
  const schema = request?.schema;
  const service = request?.service ?? '';
  const method = request?.method ?? '';
  const message = request?.message ?? '';

  const input = useMemo(
    () =>
      mode === 'off'
        ? null
        : resolveInputMessage({ service, method }, schemaSourceFromSnapshot(schema)),
    [mode, schema, service, method]
  );
  const unknown = useMemo(() => {
    const json = input ? parseMessageForLint(message) : undefined;
    return input && json !== undefined ? findUnknownJsonFields(input, json) : [];
  }, [input, message]);

  if (!input || unknown.length === 0) return null;
  const blocking = mode === 'block';

  return (
    <div
      role="status"
      aria-label="Unknown request fields"
      className={cn(
        'flex shrink-0 flex-col gap-1 px-3 py-1.5 text-sp-12 text-sp-text',
        blocking ? 'bg-danger/10' : 'bg-warning/10'
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className="flex-1">
          {unknown.length === 1 ? 'Unknown field' : `${unknown.length} unknown fields`} for{' '}
          {input.name}.{' '}
          {blocking
            ? 'Sending is blocked until you fix this.'
            : 'Unknown fields are dropped when sent.'}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onMessageChange(removeJsonKeys(message, unknown))}
        >
          Remove {unknown.length === 1 ? 'field' : 'fields'}
        </Button>
      </div>
      <ul className="flex flex-col gap-1">
        {unknown.map((field) => (
          <li key={field.path} className="flex items-center gap-2">
            <code className="font-mono text-sp-11-5">{field.path}</code>
            {field.suggestion && (
              <Button
                variant="outline"
                size="sm"
                aria-label={`Rename ${field.path} to ${field.suggestion}`}
                onClick={() =>
                  onMessageChange(renameJsonKey(message, field, field.suggestion as string))
                }
              >
                Rename to {field.suggestion}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default GrpcUnknownFieldsLint;
