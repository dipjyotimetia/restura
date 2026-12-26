import { Code2, Play } from 'lucide-react';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { UnresolvedVariablesChip } from '@/components/shared/UnresolvedVariablesChip';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { Floater } from '@/components/ui/spatial';
import { PrimaryAction } from '@/components/ui/spatial/PrimaryAction';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { isElectron } from '@/lib/shared/platform';
import { modLabel } from '@/lib/shared/shortcuts';
import type { GrpcMethodType } from '@/types';
import { GRPC_DESKTOP_ONLY_HINT, GRPC_DESKTOP_ONLY_TYPES } from './GrpcMethodContext';
import GrpcStreamingControls from './GrpcStreamingControls';
import type { BuilderStreamControl } from './runBuilderStream';

export interface GrpcInvocationBarProps {
  methodType: GrpcMethodType;
  url: string;
  isLoading: boolean;
  isFormValid: boolean;
  streamControl: BuilderStreamControl | null;
  urlError?: string | undefined;
  isUrlValid: boolean;
  onUrlChange: (url: string) => void;
  onSend: () => void;
  /** Cancel the in-flight call (unary abort or stream cancel). */
  onCancel: () => void;
  onCancelStream: () => void;
  /** Open the "Generate code" dialog (grpcurl / buf curl). */
  onCode?: () => void;
  /** `{{vars}}` the call references that won't resolve when sent. */
  unresolvedVariables?: ReadonlyArray<string>;
}

/**
 * gRPC target bar: URL input, code button and the shared PrimaryAction
 * (Invoke / Cancel), in one pill Floater like the other protocols.
 * Renders streaming controls below when a stream is active and an
 * inline validation error when the URL is invalid.
 */
export function GrpcInvocationBar({
  methodType,
  url,
  isLoading,
  isFormValid,
  streamControl,
  urlError,
  isUrlValid,
  onUrlChange,
  onSend,
  onCancel,
  onCancelStream,
  onCode,
  unresolvedVariables = [],
}: GrpcInvocationBarProps) {
  const web = !isElectron();
  return (
    <div className="flex flex-col gap-2">
      <Floater
        radius="pill"
        elevation="float"
        className="sp-target-bar flex items-center gap-2 px-2 h-11 min-w-0"
      >
        <VariableUrlInput
          value={url}
          onValueChange={onUrlChange}
          variableScope="request"
          placeholder={ECHO_URLS.grpc}
          aria-label="gRPC server URL"
          invalid={!isUrlValid}
          className="sp-target-url flex-1 h-7"
          textClassName="px-1.5 text-sp-13"
        />
        <UnresolvedVariablesChip names={unresolvedVariables} />
        {onCode && (
          <TargetBarIconButton
            onClick={onCode}
            label="Generate code"
            title="Generate a grpcurl or buf curl command"
            icon={<Code2 className="h-3.5 w-3.5" aria-hidden="true" />}
          />
        )}
        <PrimaryAction
          state={isLoading ? 'busy' : 'idle'}
          label="Invoke"
          icon={<Play className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true" />}
          shortcut={modLabel('↵')}
          onAction={onSend}
          // The one Cancel for unary calls and live streams alike.
          onCancel={streamControl ? onCancelStream : onCancel}
          disabled={!isFormValid}
          ariaLabel={{
            idle: 'Invoke gRPC method',
            busy: streamControl ? 'Cancel stream' : 'Cancel gRPC call',
          }}
        />
      </Floater>

      {streamControl && GRPC_DESKTOP_ONLY_TYPES.has(methodType) && (
        <Floater radius="pill" className="flex items-center px-3 py-1.5">
          <GrpcStreamingControls streamControl={streamControl} />
        </Floater>
      )}

      {web && GRPC_DESKTOP_ONLY_TYPES.has(methodType) && (
        <Floater radius="pill" role="note" className="px-3 py-2 text-sp-12 text-sp-text">
          {GRPC_DESKTOP_ONLY_HINT}
        </Floater>
      )}

      {!isUrlValid && urlError && (
        <Floater radius="pill" role="alert" className="px-3 py-2 text-sp-12 text-danger">
          {urlError}
        </Floater>
      )}
    </div>
  );
}

export default GrpcInvocationBar;
