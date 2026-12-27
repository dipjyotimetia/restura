import { Code2, Plug } from 'lucide-react';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { UnresolvedVariablesChip } from '@/components/shared/UnresolvedVariablesChip';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { ConnectionStatusBadge, CountToggle, Floater } from '@/components/ui/spatial';
import { PrimaryAction } from '@/components/ui/spatial/PrimaryAction';
import type { SseConnection } from '@/features/sse/store/useSseStore';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { modLabel } from '@/lib/shared/shortcuts';

export interface SseUrlBarProps {
  url: string;
  onUrlChange: (url: string) => void;
  status: SseConnection['status'];
  reconnectAttempts: number;
  onConnect: () => void;
  onDisconnect: () => void;
  /** Configured headers, params, auth and non-default reconnect settings. */
  optionCount: number;
  optionsOpen: boolean;
  onToggleOptions: () => void;
  /** Open the "Generate code" dialog (EventSource / fetch / cURL). */
  onCode?: () => void;
  /** `{{vars}}` the stream references that won't resolve when connecting. */
  unresolvedVariables?: ReadonlyArray<string>;
}

/** SSE target bar: the same row as WebSocket and Socket.IO. */
export function SseUrlBar({
  url,
  onUrlChange,
  status,
  reconnectAttempts,
  onConnect,
  onDisconnect,
  optionCount,
  optionsOpen,
  onToggleOptions,
  onCode,
  unresolvedVariables = [],
}: SseUrlBarProps) {
  const live = status !== 'disconnected';

  return (
    <Floater
      radius="pill"
      elevation="float"
      className="sp-target-bar flex items-center gap-2 px-2 h-11 shrink-0 min-w-0"
    >
      <div className="sp-target-url flex min-w-0 flex-1 items-center gap-2">
        <VariableUrlInput
          value={url}
          onValueChange={onUrlChange}
          variableScope="request"
          placeholder={ECHO_URLS.sse}
          disabled={live}
          aria-label="SSE endpoint URL"
          className="h-7 flex-1"
          textClassName="px-1.5 text-sp-13 placeholder:italic disabled:cursor-not-allowed"
        />
        {status === 'reconnecting' && (
          <ConnectionStatusBadge
            status={status}
            attempt={reconnectAttempts}
            data-testid="sse-status"
          />
        )}
      </div>

      <UnresolvedVariablesChip names={unresolvedVariables} />

      <CountToggle
        label="Options"
        count={optionCount}
        expanded={optionsOpen}
        onToggle={onToggleOptions}
      />

      {onCode && (
        <TargetBarIconButton
          onClick={onCode}
          label="Generate code"
          icon={<Code2 className="h-3.5 w-3.5" aria-hidden="true" />}
        />
      )}

      <PrimaryAction
        state={status === 'connected' ? 'live' : live ? 'busy' : 'idle'}
        label="Connect"
        icon={<Plug aria-hidden="true" />}
        shortcut={modLabel('↵')}
        onAction={onConnect}
        onCancel={onDisconnect}
        onDisconnect={onDisconnect}
        disabled={url.trim().length === 0}
      />
    </Floater>
  );
}

export default SseUrlBar;
