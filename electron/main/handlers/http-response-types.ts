import type { ResponseTimings } from '@shared/protocol/types';
import type { ResponseDownload } from '@shared/types/http';

export interface HttpResponse {
  status: number;
  statusText: string;
  regressionToken?: string;
  headers: Record<string, string | string[]>;
  /** Every Set-Cookie field, one entry each (RFC 6265 §3 — never folded). */
  setCookies?: string[];
  /** Redirect-chain end URL and each hop's cookies (see NormalizedResponse). */
  finalUrl?: string;
  cookieHops?: Array<{ url: string; setCookies: string[] }>;
  data: unknown;
  /** Decoded byte size of the response body. */
  size?: number;
  /** Set to 'base64' when `data` is base64 of a binary body (see shared/protocol/binary.ts). */
  bodyEncoding?: 'base64';
  /** Negotiated ALPN protocol (h2 or h1.1) when available — populated by undici's TLS handshake. */
  negotiatedAlpn?: 'h1.1' | 'h2' | 'h3';
  /** Why the body was left undecoded (e.g. unsupported Content-Encoding), when it was. */
  bodyNotice?: string;
  /** Timing breakdown of the final hop (see ResponseTimings). */
  timings?: ResponseTimings;
  /** Where the body went, when a download took it. */
  download?: ResponseDownload;
}
