import { useId, useState } from 'react';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { OptionToggle } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { HelpTip } from '@/components/ui/spatial';
import { replyAckWithVariables } from '@/features/socketio/lib/emitWithVariables';
import {
  type SocketIOEmitOptions,
  type SocketIOEvent,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';
import { isKeyPress } from '@/lib/shared/ime';

/**
 * Reply box for a received event whose server emit requested an
 * acknowledgement (SIO-1). The args use the composer's JSON syntax, including
 * `{{variables}}` and `{ "$binary": "<base64>" }` attachments.
 */
export function SocketIOAckReply({
  connectionId,
  event,
  isConnected,
}: {
  connectionId: string;
  event: SocketIOEvent;
  isConnected: boolean;
}) {
  const [text, setText] = useState('"ok"');
  const [error, setError] = useState<string | null>(null);
  if (!event.serverAckId) return null;
  const serverAckId = event.serverAckId;

  if (event.serverAckReplied) {
    return (
      <div className="shrink-0 border-t border-sp-line px-3 py-2 text-sp-12 text-sp-muted">
        Acknowledgement sent.
      </div>
    );
  }

  const send = () => {
    const out = replyAckWithVariables(connectionId, serverAckId, text);
    setError(out.ok ? null : out.error);
  };

  return (
    <div
      className="flex flex-col gap-1.5 px-3 py-2 border-t border-sp-line shrink-0"
      data-testid="socketio-ack-reply"
    >
      <span className="text-sp-12 text-warning">The server is waiting for an acknowledgement.</span>
      <div className="flex items-center gap-2">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (isKeyPress(e, 'Enter')) {
              e.preventDefault();
              send();
            }
          }}
          disabled={!isConnected}
          placeholder='"ok" or [{"status":"done"}]'
          aria-label="Acknowledgement arguments (JSON)"
          className="h-7 flex-1 px-2 font-mono text-sp-12"
        />
        <Button variant="outline" size="sm" onClick={send} disabled={!isConnected}>
          Send ack
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sp-12 text-danger">
          JSON error: {error}
        </p>
      )}
    </div>
  );
}

/**
 * How an event is emitted: whether to ask for an acknowledgement, and the
 * per-emit modifiers (SIO-5), which are stored per connection.
 */
export function SocketIOEmitOptionsMenu({
  connectionId,
  options,
  requestAck,
  onRequestAckChange,
}: {
  connectionId: string;
  options: SocketIOEmitOptions;
  requestAck: boolean;
  onRequestAckChange: (requestAck: boolean) => void;
}) {
  const update = useSocketIOStore((s) => s.updateConnectionField);
  const timeoutId = useId();
  const set = (patch: Partial<SocketIOEmitOptions>) =>
    update(connectionId, 'emitOptions', { ...options, ...patch });
  const changed = [requestAck, options.volatile, !options.compress].filter(Boolean).length;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="h-7 shrink-0 rounded-sp-btn px-2 text-sp-12 text-sp-muted transition-colors hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        >
          Emit options
          {changed > 0 && (
            <>
              {' '}
              <span className="tabular-nums">({changed})</span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-72 flex-col gap-2 p-3">
        <OptionToggle
          label="Request acknowledgement"
          checked={requestAck}
          onChange={onRequestAckChange}
        />
        <label
          htmlFor={timeoutId}
          className="flex items-center justify-between gap-2 text-sp-12 text-sp-text"
        >
          Ack timeout (ms)
          <DraftNumberInput
            id={timeoutId}
            min={1}
            max={60_000}
            value={options.ackTimeoutMs}
            toSaved={(typed) => Math.min(60_000, Math.max(1, Math.round(typed)))}
            onValueChange={(ackTimeoutMs) => set({ ackTimeoutMs })}
            className="h-7 w-24 px-2 font-mono text-sp-12"
          />
        </label>
        <OptionToggle
          label="Volatile"
          help="A volatile event is dropped, not queued, when the connection is not ready."
          checked={options.volatile}
          onChange={(on) => set({ volatile: on })}
        />
        <OptionToggle
          label="Compress"
          checked={options.compress}
          onChange={(on) => set({ compress: on })}
        />
        <div className="flex items-center gap-1 text-sp-12 text-sp-text">
          Binary arguments
          <HelpTip label="binary arguments">
            Write <code>{'{"$binary":"<base64>"}'}</code> anywhere in the JSON.
          </HelpTip>
        </div>
      </PopoverContent>
    </Popover>
  );
}
