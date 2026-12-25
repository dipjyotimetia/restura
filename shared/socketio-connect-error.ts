import { prepareIncomingArgs } from './socketio-payload';

/** What engine.io-client hangs on a transport error, beside its fixed message. */
interface TransportError extends Error {
  /** WebSocket: the socket's error event. Polling: the HTTP status, 0 for none. */
  description?: unknown;
  /** Polling: the XHR; in Node its text is the error when there was no answer. */
  context?: unknown;
}

function transportCause({ description, context }: TransportError): string | undefined {
  if (description && typeof description === 'object') {
    const { message } = description as { message?: unknown };
    if (typeof message === 'string' && message) return message;
  }
  if (typeof description === 'number' && description > 0) return `HTTP ${description}`;
  const text = (context as { responseText?: unknown } | undefined)?.responseText;
  return typeof text === 'string' ? /^\w*Error: (.+)/.exec(text)?.[1] : undefined;
}

/**
 * The message of a `connect_error`. A transport failure only says "websocket
 * error" or "xhr poll error"; the reason (connection refused, unknown host, an
 * HTTP status) sits beside it and is added here. A refusal by the server's
 * middleware has its own message and no transport details.
 */
export function socketIoConnectErrorMessage(err: Error): string {
  const cause = transportCause(err);
  if (!cause || err.message.includes(cause)) return err.message;
  const status = /(?:^HTTP |Unexpected server response: )(\d{3})/.exec(cause)?.[1];
  if (status?.startsWith('3')) {
    return `Server redirected the Socket.IO handshake (HTTP ${status}); redirects aren't followed`;
  }
  return `${err.message}: ${cause}`;
}

/** What a middleware refusal says beside its message (`err.data`), ready for the log. */
export function socketIoRefusalData(err: Error): unknown {
  const { data } = err as Error & { data?: unknown };
  return data === undefined || data === null ? undefined : prepareIncomingArgs([data]).args[0];
}
