/** How one connect attempt ended — `fatal` per WHATWG "fail the connection". */
export interface AttemptEnd {
  message: string;
  fatal: boolean;
  /** Held back by the app itself: wait this long, and use up no attempt. */
  waitMs?: number;
}

/** A reconnect over the app's own limit of connects a minute. */
export const RATE_LIMITED: AttemptEnd = {
  message: 'Waiting 10 s: too many connections were opened in the last minute',
  fatal: false,
  waitMs: 10_000,
};

/** One attempt (initial connect or reconnect); stale callbacks compare against the session's. */
export interface Attempt {
  ended: boolean;
}

/**
 * A user-initiated stream and its automatic reconnects (WHATWG §9.2.3), alive
 * from `connect()` until `disconnect()` or a final, non-retried end.
 */
export interface SseSession {
  url: string;
  /** `url` as the log shows it, secrets masked. */
  displayUrl: string;
  /** User headers, without `Last-Event-ID` (recomputed per attempt). */
  headers: Record<string, string>;
  reconnectOnResume: boolean;
  /** Auth-added header names, removed on a redirect to another origin. */
  stripOnOriginChange: string[];
  autoReconnect: boolean;
  /** Reconnection time in ms — the store default until the server sends `retry:`. */
  retryMs: number;
  /**
   * Reconnects scheduled since a stream last delivered an event (capped by
   * `maxReconnectAttempts`). Reset on the first event, not on open, so an
   * upstream that accepts and immediately closes can't loop forever.
   */
  failures: number;
  /** A stream opened in this session — arms auto-reconnect for connect-phase failures too. */
  opened: boolean;
  attempt: Attempt;
  timer?: ReturnType<typeof setTimeout>;
  renew?: RenewLogin | undefined;
}

/** Before a reconnect: the URL and headers with a renewed login, if the old one ran out. */
export type RenewLogin = () => Promise<
  { url: string; headers: Record<string, string> } | undefined
>;
