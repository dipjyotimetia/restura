import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { TextField } from '@/components/ui/spatial';
import {
  DEFAULT_GRPC_DEADLINE_MS,
  grpcDeadlineMs,
  hasNoDeadline,
  NO_GRPC_DEADLINE,
} from '@/features/grpc/lib/grpcDeadline';
import { isKeyPress } from '@/lib/shared/ime';
import type { GrpcRequest } from '@/types';

/** Smallest deadline the field commits; shorter values are clamped up on commit. */
const MIN_GRPC_DEADLINE_MS = 1000;

interface GrpcDeadlineFieldProps {
  request: Pick<GrpcRequest, 'methodType' | 'timeout'>;
  onChange: (timeout: number) => void;
}

/**
 * Per-call deadline control. Streaming methods get a "No timeout" opt-out
 * (stored as `timeout: 0`) so watch/subscribe streams can stay open; unary
 * calls always keep a deadline.
 */
export function GrpcDeadlineField({ request, onChange }: GrpcDeadlineFieldProps) {
  const streaming = request.methodType !== 'unary';
  const noDeadline = hasNoDeadline(request);
  // Local draft while typing so partial input ("", "5") isn't clamped per
  // keystroke; the value is committed (and clamped) on blur / Enter.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    onChange(Math.max(MIN_GRPC_DEADLINE_MS, parseInt(draft, 10) || DEFAULT_GRPC_DEADLINE_MS));
  };
  return (
    <div className="flex flex-col items-start gap-1.5">
      <label htmlFor="grpc-timeout" className="sp-label">
        Timeout (ms)
      </label>
      <div className="flex items-center gap-3">
        <TextField
          id="grpc-timeout"
          mono
          size="sm"
          type="number"
          value={noDeadline ? '' : (draft ?? grpcDeadlineMs(request))}
          placeholder={noDeadline ? 'None' : undefined}
          disabled={noDeadline}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (isKeyPress(e, 'Enter')) commit();
          }}
          min={MIN_GRPC_DEADLINE_MS}
          step={1000}
          aria-label="gRPC request timeout in milliseconds"
          className="w-28"
        />
        {streaming && (
          <label
            htmlFor="grpc-no-deadline"
            className="flex items-center gap-1.5 text-sp-12 text-sp-text whitespace-nowrap"
          >
            <Checkbox
              id="grpc-no-deadline"
              checked={noDeadline}
              onCheckedChange={(value) =>
                onChange(value === true ? NO_GRPC_DEADLINE : DEFAULT_GRPC_DEADLINE_MS)
              }
            />
            No timeout
          </label>
        )}
      </div>
    </div>
  );
}
