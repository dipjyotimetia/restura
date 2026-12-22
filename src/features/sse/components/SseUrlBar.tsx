import { Code2, Play, Square } from 'lucide-react';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { UnresolvedVariablesChip } from '@/components/shared/UnresolvedVariablesChip';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { CountToggle, Floater, ProtoChip } from '@/components/ui/spatial';
import { PrimaryAction } from '@/components/ui/spatial/PrimaryAction';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { modLabel } from '@/lib/shared/shortcuts';

export interface SseUrlBarProps {
  url: string;
  onUrlChange: (url: string) => void;
  isStreaming: boolean;
  isConnecting: boolean;
  onStream: () => void;
  onStop: () => void;
  /** Configured headers, params, auth and non-default reconnect settings. */
  optionCount: number;
  headersOpen: boolean;
  onToggleHeaders: () => void;
  /** Open the "Generate code" dialog (EventSource / fetch / cURL). */
  onCode?: () => void;
  /** `{{vars}}` the stream references that won't resolve when connecting. */
  unresolvedVariables?: ReadonlyArray<string>;
}

/**
 * SSE target bar — the same pill Floater as HTTP / WebSocket:
 * ProtoChip (SSE) › URL input (with {{var}} overlay) › unresolved chip ›
 * Options › code › PrimaryAction (Stream, live: Stop).
 */
export function SseUrlBar({
  url,
  onUrlChange,
  isStreaming,
  isConnecting,
  onStream,
  onStop,
  optionCount,
  headersOpen,
  onToggleHeaders,
  onCode,
  unresolvedVariables = [],
}: SseUrlBarProps) {
  const showStop = isStreaming || isConnecting;

  return (
    <Floater
      radius="pill"
      elevation="float"
      className="sp-target-bar flex items-center gap-2 px-3 h-12 shrink-0 min-w-0 bg-sp-surface focus-within:ring-1 focus-within:ring-sp-accent/40"
    >
      <ProtoChip protocol="SSE" />
      <span className="text-sp-dim font-mono text-sp-13 select-none shrink-0" aria-hidden="true">
        ›
      </span>

      <VariableUrlInput
        value={url}
        onValueChange={onUrlChange}
        variableScope="request"
        placeholder={ECHO_URLS.sse}
        disabled={showStop}
        aria-label="SSE endpoint URL"
        className="sp-target-url flex-1 h-7"
        textClassName="px-1.5 text-sp-13 placeholder:italic disabled:cursor-not-allowed disabled:opacity-50"
      />

      <UnresolvedVariablesChip names={unresolvedVariables} />

      <CountToggle
        label="Options"
        count={optionCount}
        expanded={headersOpen}
        onToggle={onToggleHeaders}
      />

      {onCode && (
        <TargetBarIconButton
          onClick={onCode}
          label="Generate code"
          title="Generate code for this stream"
          icon={<Code2 className="h-3.5 w-3.5" aria-hidden="true" />}
        />
      )}

      {/* Connecting counts as live: Stop aborts the attempt, like Cancel. */}
      <PrimaryAction
        state={showStop ? 'live' : 'idle'}
        label="Stream"
        icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
        shortcut={modLabel('↵')}
        onAction={onStream}
        onDisconnect={onStop}
        liveLabel="Stop"
        liveIcon={<Square className="h-3.5 w-3.5" aria-hidden="true" />}
        disabled={url.trim().length === 0}
        ariaLabel={{ idle: 'Start SSE stream', live: 'Stop SSE stream' }}
      />
    </Floater>
  );
}

export default SseUrlBar;
