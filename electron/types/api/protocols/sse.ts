// Server-Sent Events IPC types (`window.electron.sse`).

import type { ProtocolSecretValue } from './shared';

/**
 * `sse:close:<id>` payload. `fatal` marks the WHATWG "fail the connection"
 * cases (non-2xx, 204, wrong Content-Type) — the renderer must not
 * auto-reconnect. `lastEventId` / `retry` are the parser's stream state at
 * close, which data-less `id:` / `retry:` blocks may have moved without any
 * event crossing IPC; the renderer resumes from them. `answer` says what a 2xx
 * reply without events was instead of an event stream: news for the log, not an
 * error, so a run of it is a 200 without events as on the web and in the CLI.
 */
export interface SseClosePayload {
  reason: string;
  fatal?: boolean;
  answer?: string;
  lastEventId?: string;
  retry?: number;
}

/**
 * `sse:connect` result. `status` / `statusText` are the upstream's answer when
 * there was one; a non-2xx answer fails the connect and carries its bounded
 * `body` (read only when main resolved no secrets for the request, so it needs
 * no redaction), so a bounded run reports it as a server answer, not a
 * transport failure.
 */
export interface SseConnectResult {
  success: boolean;
  error?: string;
  status?: number;
  statusText?: string;
  body?: string;
}

export interface ElectronSseAPI {
  connect: (config: {
    connectionId: string;
    url: string;
    headers?: Record<string, string>;
    /** graphql-sse: header-shaped auth with SecretRef handles, resolved main-side (ADR-0007). */
    auth?: import('../../../../shared/types/auth').AuthConfig;
    /** graphql-sse: SecretRef-backed `{{vars}}` referenced from url/headers/auth. */
    secretVariables?: Record<string, ProtocolSecretValue>;
    /** POST this JSON body instead of a plain GET (GraphQL over SSE). */
    jsonBody?: string;
    /** Header names removed on a redirect to another origin (auth-added ones). */
    stripOnOriginChange?: string[];
  }) => Promise<SseConnectResult>;
  disconnect: (config: { connectionId: string }) => Promise<{ success: boolean }>;
  on: (channel: string, callback: (...args: unknown[]) => void) => () => void;
  removeAllListeners: (channel: string) => void;
}
