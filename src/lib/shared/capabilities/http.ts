// Capability rows: HTTP / REST, plus GraphQL (which rides the HTTP proxy).
// Order is significant: it is the row order of docs/CAPABILITY_MATRIX.md.
import type { CapabilityRow } from './types';

export const HTTP_CAPABILITIES = {
  'http.basic': {
    label: 'HTTP / REST requests',
    web: true,
    desktop: true,
    notes:
      'Hosted web (Cloudflare Workers) sends only the runtime fixed method list (standard, WebDAV, PURGE, QUERY and a few more), upper-cased; other extension methods need desktop or self-host',
  },
  'graphql.basic': {
    label: 'GraphQL query / mutation',
    web: true,
    desktop: true,
    notes:
      'Rides the HTTP proxy: POST { query, variables, operationName } or, for queries, GET with them URL-encoded; sends Accept: application/graphql-response+json, application/json;q=0.9',
  },
  'graphql.incrementalDelivery': {
    label: 'GraphQL @defer / @stream (multipart/mixed incremental delivery)',
    web: true,
    desktop: true,
    notes:
      'Both merge the multipart parts into one result. Web renders each part as it arrives (Worker streaming pass-through); desktop shows the merged result once the response completes (Electron HTTP IPC buffers)',
  },
  'http.proxy.socks': {
    label: 'SOCKS5 proxy',
    web: false,
    desktop: true,
    notes: 'Browser fetch cannot route through SOCKS',
  },
  'http.proxy.perRequest': {
    label: 'Per-request proxy override (and the global HTTP proxy)',
    web: false,
    desktop: true,
    notes:
      'Desktop routes the request through the configured HTTP / HTTPS / SOCKS proxy; the global one covers every protocol, Kafka and MQTT included. HTTP(S) proxies take Basic, NTLM or Kerberos (Negotiate) sign-in. The web client ignores proxy settings — the browser and the Worker relay connect to the target directly',
  },
  'http.proxy.pac': {
    label: 'Automatic proxy (system setting or PAC file)',
    web: false,
    desktop: true,
    notes:
      'Desktop asks Chromium which proxy the computer setting or the PAC file names for each address; a PAC file that cannot be loaded stops the request instead of going direct. Set in Settings only, not per request. The CLI and self-host use HTTP(S)_PROXY',
  },
  'http.mtls': {
    label: 'mTLS client certificates',
    web: false,
    desktop: true,
    notes:
      'Web build inherits browser cert store; no per-request control. Web and self-host disable client-certificate entry and never store the private key, .pfx bundle or inline passphrase (IndexedDB there is not encrypted at rest). Desktop keeps them in the encrypted settings store. The CLI takes them from --client-cert / --client-key or the request settings; a saved certificate without usable key material (a web / self-host save) is sent without mTLS after a warning from `restura run` / `workflow run`, and CLI agent tools refuse the request. History keeps no per-request client certificate on any platform, so a re-sent entry uses the host or workspace certificate',
  },
  'http.customCa': { label: 'Custom CA bundle', web: false, desktop: true },
  'http.cookieJar.persist': {
    label: 'Cookie jar survives a restart',
    web: false,
    desktop: true,
    notes:
      'Session cookies (no Expires / Max-Age) are never stored on any platform, as in a browser. Desktop stores persistent cookies in its encrypted store. Web and self-host keep the jar in memory only, because browser storage there is not encrypted at rest',
  },
  'http.cookieJar.manage': {
    label: 'Cookie manager (see, add, edit and delete stored cookies)',
    web: true,
    desktop: true,
    notes:
      'The same dialog everywhere; on web and self-host it edits a jar that lasts until the page closes. The CLI has no cookie jar',
  },
  'http.privateNetwork': {
    label: 'Private-network targets (RFC 1918 / CGNAT / link-local)',
    web: false,
    desktop: true,
    notes:
      'Refused by default everywhere and cloud-metadata addresses are never allowed. Opt in per harness: desktop "Allow private network addresses" setting, self-host ALLOW_PRIVATE_IPS (the hosted Worker keeps them blocked), CLI --allow-private-ips (loopback still needs --allow-localhost)',
  },
  'http.redirects.otherSiteCookies': {
    label: 'Stored cookies of another site on a redirect to it',
    web: false,
    desktop: true,
    notes:
      'Stored cookies are matched again for the URL of every redirect on all platforms. Web and self-host only do this for the site the request goes to (its subdomains, paths and http to https included): the cookies of other sites are not handed to the proxy server. The CLI has no cookie jar',
  },
  'http.manualRedirect': { label: 'Manual redirect handling', web: true, desktop: true },
  'http.connectionTimings': {
    label: 'DNS / connect timing breakdown',
    web: false,
    desktop: true,
    notes:
      'Both show time to headers, download and the remaining overhead; DNS and connect (incl. TLS) are measured only on desktop direct connections, not through proxies',
  },
  'http.dnsPinning': {
    label: 'DNS-pinning SSRF guard',
    web: false,
    desktop: true,
    notes: 'Browser fetch resolves DNS opaquely',
  },
  'http.tls.cipherSuite': {
    label: 'TLS cipher suite + server-order control',
    web: false,
    desktop: true,
    notes: 'No per-request TLS handshake control in Cloudflare Workers / browsers',
  },
  'http.tls.minVersion': {
    label: 'TLS minimum protocol version',
    web: false,
    desktop: true,
    notes: "Web client uses the runtime's default TLS floor",
  },
  'http.tls.pqHybridKeyExchange': {
    label: 'Post-quantum hybrid TLS key exchange (X25519MLKEM768)',
    web: true,
    desktop: true,
    notes:
      'Web: negotiated by the browser / Cloudflare edge, not configurable. Desktop: Electron main prefers X25519MLKEM768 on HTTP, gRPC, WebSocket, Socket.IO, Kafka and MQTT when the embedded runtime accepts the group (feature-detected, falls back to runtime defaults). CLI and self-host Node outbound rely on the OpenSSL 3.5 default (Node 24), which already prefers it. Self-host inbound TLS depends on the operator reverse proxy',
  },
  'http.version': {
    label: 'HTTP version control (force HTTP/1.1, HTTP/2, h2c prior knowledge)',
    web: false,
    desktop: true,
    notes:
      'Web always negotiates via the runtime (Auto). h2c prior knowledge works direct and through SOCKS, not through an HTTP proxy',
  },
  'http.streamingResponse': {
    label: 'Incremental HTTP response streaming',
    web: true,
    desktop: false,
    notes:
      'Web streams via the Worker proxy; Electron IPC buffers the full response (renderer falls back to the buffered path)',
  },
  'http.getBody': {
    label: 'Request body on GET',
    web: false,
    desktop: true,
    notes:
      'The Worker and self-host proxies send through fetch(), which forbids a GET body: they refuse it with an explicit 400 (an empty body editor sends no body and is allowed). Desktop sends it; the CLI sends it too',
  },
  'http.largeRequestBody': {
    label: 'Request bodies over 20 MB',
    web: false,
    desktop: true,
    notes:
      'The hosted web proxy (Cloudflare Worker) accepts a request envelope of at most 20 MB and refuses a larger one with 413, because parsing holds several copies of the body and a Worker isolate has 128 MB of memory. Self-host Node accepts envelopes up to 64 MB and desktop IPC bodies up to 50 MB; the CLI sends directly, with no proxy envelope',
  },
  'http.responseLimit': {
    label: 'Responses over 10 MB in the response panel',
    web: false,
    desktop: true,
    notes:
      'Desktop: Settings → Requests → Response size limit, 50 MB by default and up to 200 MB; `restura run` has --max-response-size with the same default and range. The hosted web proxy buffers at most 10 MB because a Worker has 128 MB of memory; self-host reads 10 MB unless MAX_RESPONSE_MB raises it. The limit counts decompressed bytes and is enforced while reading. Requests sent from scripts (pm.sendRequest), contract specs and OAuth tokens keep 10 MB, and scripts can read bodies up to 48 MB',
  },
  'http.sendAndDownload': {
    label: 'Send and download (stream a response to a file)',
    web: false,
    desktop: true,
    notes:
      'Desktop only, from the menu on the Send button: no size limit and nothing buffered. The body is written under a temporary name and renamed when complete; an error status is shown, not saved. Test scripts and response variables do not run for it. A browser cannot stream a proxied body to a file the user picks, so web and self-host hide it',
  },
  'http.auth.ntlm': {
    label: 'NTLM authentication',
    web: false,
    desktop: true,
    notes:
      'NTLMv2 handshake (type 1 → 2 → 3) on one pinned HTTP/1.1 connection, only for the requested origin; fails explicitly if the server drops the connection or HTTP/2 is required. Web and self-host send the request without authentication and the editor says so; the CLI refuses NTLM requests (#1069)',
  },
  'http.auth.oauth2AuthCodePopup': {
    label: 'OAuth 2.0 Authorization Code (PKCE) "Get token" flow',
    web: true,
    desktop: false,
    notes:
      'Web opens the authorization URL in a popup and reads the redirect. Desktop denies renderer popups (the IdP would open in the system browser, where the redirect cannot be captured), so the editor disables the button and says so; use client credentials, password or device code, or paste a token. Desktop support needs a main-process loopback redirect like MCP OAuth (ADR 0031). Other grant types work on both',
  },
  'http.saveAsRegression': {
    label: 'Save an HTTP response status as an offline regression case',
    web: false,
    desktop: true,
    notes:
      'Desktop only, for a saved request in a file collection that sits in a subfolder of a Git repository. Saves only the observed and expected status (no URL, headers or body) to restura-regressions/ beside the collection after you confirm the folder and the exact file; never stages or commits. Web has no file access. Verify with `restura regression verify`',
  },
} as const satisfies Record<string, CapabilityRow>;
