import { Code2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ProtocolCodeDialog } from '@/components/shared/ProtocolCodeDialog';
import type { SocketIOConnection } from '@/features/socketio/store/useSocketIOStore';
import {
  type SocketIOGenerateOptions,
  socketioCodeGenerators,
} from '@/lib/shared/codeGenerators/socketio';
import type { KeyValue } from '@/types';

function enabledRecord(items: readonly KeyValue[]): Record<string, string> | undefined {
  const entries = items
    .filter((i) => i.enabled && i.key.trim())
    .map((i) => [i.key.trim(), i.value]);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Handshake auth keys only — values are never handed to the generators. */
function authKeysOf(connection: SocketIOConnection): string[] {
  if (connection.authMode === 'json') {
    try {
      // Unquoted {{var}} values are resolved at connect time; only the keys
      // matter here, so stand them in with null so the JSON still parses.
      const parsed: unknown = JSON.parse(connection.authJson.replace(/\{\{[^{}]*\}\}/g, 'null'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? Object.keys(parsed)
        : [];
    } catch {
      return [];
    }
  }
  return connection.auth.filter((a) => a.enabled && a.key.trim()).map((a) => a.key.trim());
}

/** Shapes a Socket.IO connection + composer for the code generators. */
export function socketioCodegenOptions(
  connection: SocketIOConnection,
  sample: { eventName: string; args: string }
): SocketIOGenerateOptions {
  const query = enabledRecord(connection.query);
  const headers = enabledRecord(connection.extraHeaders);
  const authKeys = authKeysOf(connection);
  return {
    url: connection.url,
    namespace: connection.namespace,
    path: connection.path,
    ...(connection.transports.length > 0 ? { transports: [...connection.transports] } : {}),
    ...(query ? { query } : {}),
    ...(headers ? { headers } : {}),
    ...(authKeys.length > 0 ? { authKeys } : {}),
    ...(sample.eventName.trim() ? { eventName: sample.eventName, args: sample.args } : {}),
  };
}

/** Icon button in the Socket.IO target bar that opens the code dialog. */
export function SocketIOCodeButton({
  connection,
  eventName,
  args,
}: {
  connection: SocketIOConnection;
  eventName: string;
  args: string;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(
    () => socketioCodegenOptions(connection, { eventName, args }),
    [connection, eventName, args]
  );
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Generate code"
        title="Generate client code for this connection"
        className="h-7 w-7 inline-flex items-center justify-center shrink-0 rounded-sp-btn text-sp-muted hover:text-sp-text hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      >
        <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <ProtocolCodeDialog
        open={open}
        onOpenChange={setOpen}
        title="Generate Socket.IO client code"
        description="Uses the connection options as typed: {{variables}} stay unresolved. Handshake auth values are read from environment variables, never copied into the snippet."
        generators={socketioCodeGenerators}
        options={options}
      />
    </>
  );
}
