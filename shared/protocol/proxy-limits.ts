/**
 * Proxy wire constants shared by the backends (`http-proxy.ts`, the Worker's
 * `/api/proxy`) and the renderer transport. Kept dependency-free so the
 * renderer can import them without pulling the proxy orchestrator into the
 * bundle.
 */

/** Largest upstream body the proxy buffers (and the renderer accepts streamed). */
export const MAX_RESPONSE_SIZE = 10 * 1024 * 1024;

const MIB = 1024 * 1024;

/**
 * The HTTP response size limit a user sets in the desktop app (Settings,
 * Requests) or with `restura run --max-response-size`, in MB. The maximum is
 * enforced again in the desktop main process: a body is held a few times over
 * on its way to the window, so it has to stay well under what one process and
 * one JavaScript string can hold.
 */
export const RESPONSE_LIMIT_MB = { min: 1, default: 50, max: 200 } as const;

export const megabytes = (count: number): number => count * MIB;

/** The size-limit failure, with the size the server announced when it did. */
export function responseTooLargeMessage(maxBytes: number, announced?: number): string {
  const mb = (bytes: number) => Number((bytes / MIB).toFixed(1));
  const size = announced === undefined ? '' : `; the server announced ${mb(announced)}MB`;
  return `Response too large (max ${mb(maxBytes)}MB${size})`;
}

/** Said next to an error answer of which only the start was kept. */
export function cutBodyNotice(maxBytes: number): string {
  return `Only the first ${Number((maxBytes / MIB).toFixed(1))} MB of this response is shown: the rest is over the size limit.`;
}

/**
 * How far a fetcher may read past the limit. The core cuts at the limit itself;
 * the fetcher's own stop must not come first and drop what was read so far.
 */
export const READ_AHEAD = MIB;

/** A fetcher that decodes bodies fails the body stream with this at the limit. */
export class ResponseTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(responseTooLargeMessage(maxBytes));
    this.name = 'ResponseTooLargeError';
  }
}

/**
 * Longest request URL the proxy accepts, query included — the initial request
 * (`ProxyRequestBodySchema.url`) and every redirect hop alike. The SSRF guard's
 * own 2048-character cap applies only to the part before the query.
 */
export const MAX_PROXY_URL_LENGTH = 64 * 1024;

/** Longest per-request timeout the proxy accepts (10 min, the UI's maximum). */
export const MAX_PROXY_TIMEOUT_MS = 600_000;

/**
 * Header / body-idle timeouts for the Node backends' undici dispatchers and
 * requests (Electron, CLI, self-host). undici defaults both to 300 s, which
 * would cut a request the user gave up to `MAX_PROXY_TIMEOUT_MS` short with
 * "Headers Timeout Error". The shared core owns the real deadline (an
 * AbortController per request); these only stay as an outer safety bound.
 */
export const UPSTREAM_IDLE_TIMEOUTS = {
  headersTimeout: MAX_PROXY_TIMEOUT_MS,
  bodyTimeout: MAX_PROXY_TIMEOUT_MS,
} as const;

/**
 * Set by the proxy on a streamed pass-through response that came from the
 * upstream. A streamed `/api/proxy` reply without it is the proxy's own JSON
 * error (validation, SSRF refusal, auth gate), which otherwise looks exactly
 * like an upstream response with the same status.
 */
export const PROXY_STREAM_MARKER_HEADER = 'x-restura-proxy-stream';

/**
 * The proxy's response size limit in bytes, on a streamed reply. The proxy
 * passes such a body through unread, so the renderer enforces the limit when it
 * collects one. Absent (an older proxy) = `MAX_RESPONSE_SIZE`.
 */
export const PROXY_MAX_RESPONSE_HEADER = 'x-restura-max-response-bytes';

/**
 * Stamped by the proxy on every `/api/*` reply it produces — its own errors
 * included. Together with the marker it disambiguates a streamed reply:
 * capability header present + no marker ⇒ the proxy's own error; capability
 * header absent ⇒ an older proxy (version skew) whose replies are ambiguous
 * and are kept as the upstream's response rather than guessed at.
 */
export const PROXY_CAPABILITY_HEADER = 'x-restura-proxy';

/**
 * The upstream's real status code / reason phrase on a streamed reply. The
 * proxy answers statuses the browser would act on itself (3xx redirects,
 * 401 / 407 auth prompts) with 200 and carries the real one here; the
 * renderer transport restores it before any consumer sees the response.
 */
export const PROXY_UPSTREAM_STATUS_HEADER = 'x-restura-upstream-status';
export const PROXY_UPSTREAM_STATUS_TEXT_HEADER = 'x-restura-upstream-status-text';

/**
 * Upstream response headers withheld from the streamed reply because the
 * browser would act on them against the Restura origin (see
 * `STREAM_FORWARD_DENY` in header-policy.ts), carried as a JSON object so the
 * renderer can still show them.
 */
export const PROXY_UPSTREAM_HEADERS_HEADER = 'x-restura-upstream-headers';

/** Every `x-restura-*` header the proxy itself writes on a streamed reply. */
export const PROXY_STREAM_SIDE_CHANNEL_PREFIX = 'x-restura-';

/** Statuses the browser handles natively (follows / prompts) — masked to 200. */
export function isBrowserActionableStatus(status: number): boolean {
  return (status >= 300 && status < 400) || status === 401 || status === 407;
}

/** JSON-encode a header side-channel value, escaping non-ASCII for the wire. */
export function encodeHeaderSideChannel(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
