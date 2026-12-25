import { ArrowDown, ArrowUp, Play, Send, Square, StopCircle } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { LogEmpty, LogTag } from '@/components/shared/messageLog/LogParts';
import { type LogRowProps, LogRows } from '@/components/shared/messageLog/LogRows';
import {
  JumpToLatestPill,
  MessageLogToolbar,
  useFrozenView,
} from '@/components/shared/messageLog/MessageLogControls';
import { Button } from '@/components/ui/button';
import { ConnectionBadge } from '@/components/ui/spatial';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { createActiveRequestTextResolver } from '@/lib/shared/activeRequestScopes';
import { formatClockTime } from '@/lib/shared/console-format';
import {
  filteredEmptyText,
  filterLog,
  type LogDirection,
  type LogEntry,
} from '@/lib/shared/messageLog';
import { mirrorStreamMessage } from '@/store/streamMirror';
import type { GrpcRequest, GrpcStatusCode } from '@/types';
import { GrpcStatusCodeName } from '@/types';
import { createErrorResponse } from '../lib/grpcClient';
import { mirrorGrpcCallToConsole } from '../lib/grpcConsoleMirror';
import { grpcDeadlineMs } from '../lib/grpcDeadline';
import { type GrpcStreamingHandle, startGrpcStream } from '../lib/grpcStreamingClient';
import { parseStreamInput } from '../lib/grpcStreamRun';
import { StreamDroppedNotice } from './GrpcStreamingControls';

export interface GrpcStreamingPanelProps {
  request: GrpcRequest;
  protoContent?: string;
  protoFileName?: string;
  /** Lossless reflection descriptors — preferred over the reconstructed proto text. */
  descriptors?: string[];
}

type Status = 'idle' | 'streaming' | 'awaiting-response' | 'closed' | 'error';

interface FrameEntry extends LogEntry {
  direction: 'in' | 'out';
  payload: unknown;
  /** 1-based position in the stream, kept stable when the view is filtered. */
  seq: number;
}

const MAX_MESSAGES = 500;
const EMPTY_LOG: { frames: FrameEntry[]; dropped: number } = { frames: [], dropped: 0 };

const isInteractive = (methodType: GrpcRequest['methodType']) =>
  methodType === 'client-streaming' || methodType === 'bidirectional-streaming';

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** "NOT_FOUND (5): user 42 missing" — code name + number + server message. */
export function describeGrpcFinalStatus(status: number, statusMessage?: string): string {
  const name = GrpcStatusCodeName[status as GrpcStatusCode] ?? 'UNKNOWN';
  return statusMessage ? `${name} (${status}): ${statusMessage}` : `${name} (${status})`;
}

const GrpcStatusCode_CANCELLED = 1;

const isClientStream = (methodType: GrpcRequest['methodType']) => methodType === 'client-streaming';

export function GrpcStreamingPanel({
  request,
  protoContent,
  protoFileName,
  descriptors,
}: GrpcStreamingPanelProps) {
  // Frames and the cap's dropped count live in one state so the updater stays
  // pure (React may call it twice in StrictMode / concurrent renders).
  const [log, setLog] = useState<{ frames: FrameEntry[]; dropped: number }>(EMPTY_LOG);
  const { frames, dropped } = log;
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [outboundDraft, setOutboundDraft] = useState('{}');
  const [draftError, setDraftError] = useState<string | null>(null);
  const [sendEnded, setSendEnded] = useState(false);
  /** Frames evicted by the MAX_MESSAGES cap since Start. */
  const handleRef = useRef<GrpcStreamingHandle | null>(null);
  // One per Start. A run that is no longer the current one (cancelled then
  // restarted, or unmounted) must not touch the panel's state.
  const runRef = useRef<{ cancelled: boolean } | null>(null);
  // Stream connection id for the unified console — one per Start so a single
  // invocation's frames group together in the Frames tab. Lives in a ref
  // because send()/the inbound loop run after start() returns.
  const streamConnIdRef = useRef<string>('');

  const clientStream = isClientStream(request.methodType);
  const interactive = isInteractive(request.methodType);

  const pushFrame = (direction: FrameEntry['direction'], payload: unknown) => {
    const id = uuidv4();
    const timestamp = Date.now();
    const body = JSON.stringify(payload, null, 2);
    setLog((prev) => {
      const frame: FrameEntry = {
        id,
        direction,
        payload,
        body,
        timestamp,
        seq: (prev.frames[prev.frames.length - 1]?.seq ?? 0) + 1,
      };
      const next = [...prev.frames, frame];
      if (next.length <= MAX_MESSAGES) return { frames: next, dropped: prev.dropped };
      return {
        frames: next.slice(-MAX_MESSAGES),
        dropped: prev.dropped + next.length - MAX_MESSAGES,
      };
    });
  };
  const [query, setQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<LogDirection | 'all'>('all');
  const [frozen, setFrozen] = useState(false);
  const filteredFrames = useMemo(
    () => filterLog(frames, { query, direction: directionFilter }),
    [frames, query, directionFilter]
  );
  const { visible: visibleFrames, newCount } = useFrozenView(filteredFrames, frozen);
  const stick = useStickToBottom<HTMLDivElement>(appendedVersion(visibleFrames.length, dropped));

  // Mirror streaming traffic into the unified console Frames tab so web gRPC
  // streams show up alongside the desktop path (GrpcRequestBuilder) and the
  // other streaming protocols. Same connection id + method label conventions.
  const streamFrame = (
    direction: 'in' | 'out' | 'system',
    payload: string,
    error = false,
    connectionId = streamConnIdRef.current
  ) =>
    mirrorStreamMessage({
      protocol: 'grpc',
      direction,
      connectionId,
      label: `${request.service}/${request.method}`,
      payload,
      error,
    });
  // One Network entry per stream, as the desktop path writes.
  const recordStream = (startedAt: number, received: unknown[], status: number, text: string) => {
    const body = received.length > 0 ? JSON.stringify(received, null, 2) : '';
    mirrorGrpcCallToConsole(request, {
      id: uuidv4(),
      requestId: request.id,
      status,
      statusText: text,
      headers: {},
      body,
      size: new TextEncoder().encode(body).length,
      time: Date.now() - startedAt,
      timestamp: Date.now(),
      grpcStatus: status as GrpcStatusCode,
      grpcStatusText: text,
    });
  };

  const start = async () => {
    setLog(EMPTY_LOG);
    setError(null);
    setDraftError(null);
    setSendEnded(false);
    // The request's own message is what a collection run would send first.
    setOutboundDraft((draft) => (draft.trim() === '{}' ? request.message.trim() || '{}' : draft));
    setStatus('streaming');
    handleRef.current = null;
    const run = { cancelled: false };
    runRef.current = run;
    const isCurrent = () => runRef.current === run;
    const connId = `grpc-${uuidv4().slice(0, 8)}`;
    streamConnIdRef.current = connId;
    const runFrame = (direction: 'in' | 'system', payload: string, failed = false) =>
      streamFrame(direction, payload, failed, connId);
    const fail = (message: string) => {
      if (!isCurrent()) return;
      setError(message);
      setStatus('error');
    };
    const startedAt = Date.now();
    const received: unknown[] = [];
    try {
      const handle = await startGrpcStream({
        request,
        // The unary send's scope: environment chain, globals, collection and
        // folder values, with secret tokens refused where they came through a
        // value. Snapshotted per Start, like a unary send.
        resolveVariables: createActiveRequestTextResolver('gRPC stream'),
        protoContent,
        protoFileName,
        ...(descriptors?.length ? { descriptors } : {}),
        // The request's deadline (0 = "No deadline" for streams) — not the
        // transport default, which cut every web stream off at 30s.
        timeoutMs: grpcDeadlineMs(request),
      });
      if (run.cancelled || !isCurrent()) {
        // Cancelled (or the panel closed) while the stream was still opening.
        handle.cancel();
        runFrame('system', 'stream cancelled');
        return;
      }
      handleRef.current = handle;
      runFrame('system', `stream opened — ${request.methodType}`);

      void (async () => {
        try {
          for await (const msg of handle.messages) {
            if (isCurrent()) pushFrame('in', msg);
            received.push(msg);
            if (received.length > MAX_MESSAGES) received.shift();
            runFrame('in', JSON.stringify(msg, null, 2));
            if (clientStream && isCurrent()) {
              // Client-streaming returns a single response after closeSend(); once we
              // get it the call is effectively done.
              setStatus('closed');
            }
          }
          const final = await handle.done;
          const statusName = GrpcStatusCodeName[final.status as GrpcStatusCode] ?? 'UNKNOWN';
          recordStream(startedAt, received, final.status, final.statusMessage || statusName);
          if (final.status === 0) {
            runFrame('system', 'stream completed — OK');
            if (isCurrent()) setStatus((cur) => (cur === 'error' ? cur : 'closed'));
          } else if (run.cancelled && final.status === GrpcStatusCode_CANCELLED) {
            // The user pressed Cancel: CANCELLED is the expected clean close.
            runFrame('system', 'stream cancelled');
            if (isCurrent()) setStatus('closed');
          } else {
            // A non-OK trailer is a failed call, not a clean close.
            const description = describeGrpcFinalStatus(final.status, final.statusMessage);
            runFrame('system', `stream closed — ${description}`, true);
            fail(description);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Stream failed';
          runFrame('system', `stream error — ${message}`, true);
          mirrorGrpcCallToConsole(request, createErrorResponse(request.id, err, startedAt));
          fail(message);
        }
      })();
    } catch (err) {
      if (run.cancelled) return;
      const message = err instanceof Error ? err.message : 'Failed to start stream';
      runFrame('system', `stream error — ${message}`, true);
      mirrorGrpcCallToConsole(request, createErrorResponse(request.id, err, startedAt));
      fail(message);
    }
  };

  const send = () => {
    try {
      const { messages, unknownFields } = parseStreamInput(
        outboundDraft,
        createActiveRequestTextResolver('gRPC stream'),
        { request, descriptors, protoContent, protoFileName }
      );
      for (const message of messages) {
        void handleRef.current?.send(message);
        pushFrame('out', message);
        streamFrame('out', JSON.stringify(message, null, 2));
      }
      setDraftError(
        unknownFields.length > 0
          ? `Sent without ${unknownFields.join(', ')}: not in the schema`
          : null
      );
    } catch (err) {
      setDraftError(`Message not sent: ${errorMessage(err)}`);
    }
  };

  const end = () => {
    handleRef.current?.closeSend();
    setSendEnded(true);
    if (clientStream) {
      // Client-streaming: after EOF, the server has up to one reply remaining.
      setStatus('awaiting-response');
    }
  };

  const cancel = () => {
    if (runRef.current) runRef.current.cancelled = true;
    handleRef.current?.cancel();
    setStatus('closed');
  };

  useEffect(() => {
    return () => {
      runRef.current = null;
      handleRef.current?.cancel();
    };
  }, []);

  const statusLabel =
    status === 'streaming'
      ? 'Streaming'
      : status === 'awaiting-response'
        ? 'Awaiting response'
        : status === 'error'
          ? 'Error'
          : status === 'closed'
            ? 'Closed'
            : 'Idle';

  const streaming = status === 'streaming' || status === 'awaiting-response';
  // `awaiting-response` only applies to client-streaming — after closeSend()
  // outbound is finished, but the call is still alive waiting for the single
  // server response. So we only accept new sends while the stream is active.
  const sendAllowed = status === 'streaming' && !sendEnded;
  const inboundCount = frames.filter((f) => f.direction === 'in').length;
  const outboundCount = frames.filter((f) => f.direction === 'out').length;

  return (
    <div className="flex flex-col h-full" aria-label="gRPC streaming panel">
      <div className="flex items-center gap-3 border-b border-sp-line px-3 min-h-10 py-1.5 text-sp-12">
        <ConnectionBadge
          tone={streaming ? 'success' : status === 'error' ? 'danger' : 'neutral'}
          label={statusLabel}
        />
        <span
          className="text-sp-muted inline-flex items-center gap-1"
          aria-label="received message count"
        >
          <ArrowDown className="size-3" />
          {inboundCount}
        </span>
        {interactive && (
          <span
            className="text-sp-muted inline-flex items-center gap-1"
            aria-label="sent message count"
          >
            <ArrowUp className="size-3" />
            {outboundCount}
          </span>
        )}
        <div className="flex-1" />
        {!streaming && (
          <Button size="sm" variant="default" onClick={start} aria-label="start stream">
            <Play className="size-4" />
            <span className="ml-1">Start</span>
          </Button>
        )}
        {streaming && (
          <Button size="sm" variant="destructive" onClick={cancel} aria-label="cancel stream">
            <Square className="size-4" />
            <span className="ml-1">Cancel</span>
          </Button>
        )}
      </div>

      {interactive && streaming && (
        <div className="border-b border-sp-line px-3 py-2.5 space-y-2">
          <label className="sp-label" htmlFor="streaming-message-input">
            Outbound message
            {clientStream && sendEnded && (
              <span className="ml-2">— send closed, waiting for server reply</span>
            )}
          </label>
          <textarea
            id="streaming-message-input"
            aria-label="Streaming message JSON"
            className="block w-full font-mono text-sp-12 border border-sp-line rounded-sp-card px-3 py-2 resize-none bg-sp-code min-h-[60px] disabled:opacity-50"
            value={outboundDraft}
            onChange={(e) => setOutboundDraft(e.target.value)}
            onKeyDown={(e) => {
              // Cmd/Ctrl+Enter sends this message (not the builder's Invoke).
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                if (sendAllowed) send();
              }
            }}
            aria-invalid={draftError ? true : undefined}
            aria-describedby={draftError ? 'streaming-message-error' : undefined}
            disabled={!sendAllowed}
            rows={3}
          />
          {draftError && (
            <p id="streaming-message-error" role="alert" className="text-sp-12 text-danger">
              {draftError}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={send}
              disabled={!sendAllowed}
              aria-label="send message"
            >
              <Send className="size-3 mr-1" />
              Send
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={end}
              disabled={!sendAllowed}
              aria-label="end outbound stream"
            >
              <StopCircle className="size-3 mr-1" />
              {clientStream ? 'Done sending' : 'End'}
            </Button>
          </div>
        </div>
      )}

      <MessageLogToolbar
        query={query}
        onQueryChange={setQuery}
        direction={directionFilter}
        onDirectionChange={setDirectionFilter}
        directions={interactive ? ['in', 'out'] : ['in']}
        frozen={frozen}
        newCount={newCount}
        onFrozenChange={setFrozen}
        exportEntries={() => filteredFrames}
        exportName={`${request.service}-${request.method}-stream`}
        exportMeta={{ protocol: 'grpc', method: `${request.service}/${request.method}` }}
        onClear={() => {
          setLog(EMPTY_LOG);
        }}
        hasEntries={frames.length > 0}
      />

      <div className="relative flex-1 min-h-0">
        <div
          ref={stick.ref}
          onScroll={stick.onScroll}
          className="h-full overflow-y-auto p-3 font-mono text-sp-12 space-y-2"
        >
          {dropped > 0 && <StreamDroppedNotice dropped={dropped} />}
          {frames.length > 0 && visibleFrames.length === 0 && (
            <LogEmpty>{filteredEmptyText('message', newCount)}</LogEmpty>
          )}
          {frames.length === 0 && status !== 'error' && (
            <LogEmpty>
              {interactive
                ? 'No frames yet. Click Start, then send a message.'
                : 'No messages yet. Click Start.'}
            </LogEmpty>
          )}
          <LogRows items={visibleFrames} Row={GrpcFrameRow} rowHeight={80} className="space-y-2" />
          {error && (
            <div role="alert" className="rounded-sp-btn bg-danger/10 px-3 py-2 text-sp-text">
              {error}
            </div>
          )}
        </div>
        <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
      </div>
    </div>
  );
}

const GrpcFrameRow = memo(function GrpcFrameRow({ item: frame }: LogRowProps<FrameEntry>) {
  const outbound = frame.direction === 'out';
  return (
    <div
      className="rounded-sp-btn bg-sp-surface-lo px-3 py-2"
      data-direction={frame.direction}
      data-testid={`grpc-frame-${frame.direction}`}
    >
      <div className="mb-1.5 flex items-center gap-2 text-sp-11 text-sp-muted">
        <LogTag color={outbound ? 'var(--color-proto-ws)' : 'var(--color-success)'}>
          {outbound ? '→ tx' : '← rx'}
        </LogTag>
        <span>{`${outbound ? 'Sent' : 'Received'} #${frame.seq}`}</span>
        <time dateTime={new Date(frame.timestamp).toISOString()} className="ml-auto tabular-nums">
          {formatClockTime(frame.timestamp)}
        </time>
      </div>
      <FrameBody body={frame.body} />
    </div>
  );
});

/** Bodies longer than this many lines start collapsed. */
const COLLAPSE_LINES = 12;

/** A frame's JSON body; long ones show their first lines with a toggle. */
function FrameBody({ body }: { body: string }) {
  const lines = useMemo(() => body.split('\n').length, [body]);
  const [expanded, setExpanded] = useState(false);
  const collapsible = lines > COLLAPSE_LINES;
  const shown =
    collapsible && !expanded ? body.split('\n').slice(0, COLLAPSE_LINES).join('\n') : body;
  return (
    <>
      <pre className="whitespace-pre-wrap break-all">
        {shown}
        {collapsible && !expanded && <span className="text-sp-muted">{'\n…'}</span>}
      </pre>
      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="mt-1 rounded-sp-chip px-1 text-sp-11 text-sp-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        >
          {expanded ? 'Show less' : `Show all ${lines} lines`}
        </button>
      )}
    </>
  );
}

export default GrpcStreamingPanel;
