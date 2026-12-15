/** Presentational pieces of the Socket.IO event log (split out of SocketIOClient). */

import { MessageAssertionButton } from '@/components/shared/messageLog/MessageAssertionControls';
import {
  type SocketIOConnection,
  type SocketIOEventDirection,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';

const ASSERTION_EXAMPLE = `pm.test('first arg has an id', () => {
  const [payload] = pm.response.json();
  pm.expect(payload).to.have.property('id');
});`;

/** The event-assertion editor (#936) bound to one connection. */
export function SocketIOEventAssertionButton({ connection }: { connection: SocketIOConnection }) {
  return (
    <MessageAssertionButton
      noun="event"
      example={ASSERTION_EXAMPLE}
      hint={
        <>
          The body is the event's args as a JSON array;{' '}
          <code className="font-mono">pm.response.headers.get('event')</code> is the event name.
        </>
      }
      config={connection.messageAssertion}
      onChange={(config) =>
        useSocketIOStore.getState().updateConnectionField(connection.id, 'messageAssertion', config)
      }
    />
  );
}

export function formatArgs(args: unknown[]): string {
  if (args.length === 0) return '';
  if (args.length === 1) {
    try {
      return JSON.stringify(args[0], null, 2);
    } catch {
      return String(args[0]);
    }
  }
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return args.map(String).join(', ');
  }
}

export function previewArgs(args: unknown[]): string {
  if (args.length === 0) return '';
  try {
    const flat = JSON.stringify(args.length === 1 ? args[0] : args);
    return flat.length > 240 ? `${flat.slice(0, 240)}…` : flat;
  } catch {
    return args.map(String).join(', ');
  }
}

export function argsSize(args: unknown[]): string {
  let s = '';
  try {
    s = JSON.stringify(args);
  } catch {
    s = args.map(String).join(',');
  }
  const bytes = new Blob([s]).size;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DirTag({ direction }: { direction: SocketIOEventDirection }) {
  if (direction === 'sent') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
        style={{
          color: 'var(--color-proto-ws)',
          background: 'color-mix(in srgb, var(--color-proto-ws) 16%, transparent)',
        }}
      >
        → tx
      </span>
    );
  }
  if (direction === 'received') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
        style={{
          color: 'var(--color-success)',
          background: 'color-mix(in srgb, var(--color-success) 16%, transparent)',
        }}
      >
        ← rx
      </span>
    );
  }
  if (direction === 'ack') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
        style={{
          color: 'var(--color-warning)',
          background: 'color-mix(in srgb, var(--color-warning) 16%, transparent)',
        }}
      >
        ack
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
      style={{
        color: 'var(--color-neutral)',
        background: 'color-mix(in srgb, var(--color-neutral) 14%, transparent)',
      }}
    >
      sys
    </span>
  );
}
