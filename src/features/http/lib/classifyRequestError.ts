import { RESPONSE_LIMIT_MB } from '@shared/protocol/proxy-limits';
import type { Response } from '@/types';

export interface RequestErrorInfo {
  title: string;
  /** What to do next; omitted when we have no honest advice. */
  hint?: string | undefined;
  /** The original message, always shown so nothing is hidden behind the summary. */
  raw: string;
  /** Offers what gets past the response size limit (desktop). */
  tooLarge?: true;
}

/**
 * Turns a transport-level failure into a summary + next step. Runs at render
 * time on the existing `Response` (no persisted field) so history, the
 * collection runner and the viewer all get it for free.
 *
 * Patterns match the strings the backends actually emit: the renderer validator
 * (`urlValidator.ts` / `shared/protocol/url-validation.ts`), the Worker/proxy
 * core (`shared/protocol/http-proxy.ts`), and the desktop DNS guard. Unknown
 * messages fall through to a generic title with the raw text — never a guess.
 *
 * Platform matters for advice: the Settings "Allow private network addresses" toggle only
 * feeds the renderer validator. The hosted Worker's private-IP policy is an
 * env var (`ALLOW_PRIVATE_IPS`), so pointing web users at Settings would be wrong.
 */
export function classifyRequestError(
  response: Pick<Response, 'status' | 'statusText' | 'body'>,
  isDesktop: boolean
): RequestErrorInfo | null {
  const failed = response.status === 0 || response.statusText === 'Proxy Error';
  if (!failed) return null;

  const raw = response.body;
  const hit = (re: RegExp) => re.test(raw);

  // The message says why; nothing half-written is left behind.
  if (hit(/^Download not saved:/)) {
    return { title: 'Download not saved', raw, hint: 'No partial file was kept.' };
  }
  // Refused before sending (see unresolvedVariables); the message says what to do.
  if (hit(/^Unresolved variable/)) return { title: 'Variable not set', raw };
  if (hit(/Private\/internal IP addresses are not allowed/)) {
    return {
      title: 'Private or internal address blocked',
      raw,
      hint: isDesktop
        ? 'Enable “Allow private network addresses” in Settings → Security to reach internal hosts.'
        : 'The hosted web proxy can’t reach private networks. Use the desktop app, or self-host Restura with ALLOW_PRIVATE_IPS=true.',
    };
  }
  if (hit(/Cloud metadata endpoint is blocked/)) {
    return {
      title: 'Cloud metadata endpoint blocked',
      raw,
      hint: 'Cloud metadata addresses (such as 169.254.169.254) are blocked on every platform to protect credentials. Use the provider’s CLI or SDK to read instance metadata instead.',
    };
  }
  // A blocklisted host (cloud metadata, cluster-internal names, …) is refused by
  // the shared SSRF guard on every platform — the desktop app won't reach it
  // either. Only loopback names are a web-vs-desktop matter (handled below).
  const blockedHost = /Hostname "([^"]*)" is blocked for security reasons/.exec(raw)?.[1];
  if (blockedHost !== undefined && !/(^|\.)localhost$/.test(blockedHost)) {
    return {
      title: 'Reserved host blocked',
      raw,
      hint: 'This host is blocked on every platform as a security measure (SSRF protection).',
    };
  }
  if (blockedHost !== undefined || hit(/Localhost URLs are not allowed/)) {
    return {
      title: 'Local or reserved host blocked',
      raw,
      hint: isDesktop
        ? hit(/Localhost URLs are not allowed/)
          ? 'Turn on “Allow localhost” in Settings → Security to reach local servers.'
          : undefined
        : 'Localhost isn’t reachable from the web app. Use the desktop app.',
    };
  }
  if (hit(/desktop-only|Secret handles are desktop-only/i)) {
    return {
      title: 'Needs the desktop app',
      raw,
      hint: 'This feature isn’t available in the web client.',
    };
  }
  // The answer had begun, so nothing below about reaching the server applies.
  if (hit(/^The server answered \d+, but its body could not be read/)) return bodyFailure(raw);
  // Before the TLS and refused cases: a proxy failure carries those codes too.
  // undici words it two ways, the app's own tunnel a third.
  if (
    hit(
      /Proxy response \(407\)|Proxy Authentication Required|Proxy CONNECT failed: \S+ 407|SOCKS5 (authentication failed|no acceptable auth)|Kerberos (proxy )?sign-in|during the \S+ sign-in/i
    )
  ) {
    return {
      title: 'Proxy sign-in required',
      raw,
      hint: isDesktop
        ? 'Check the sign-in method (Basic, NTLM or Kerberos), username and password in Settings → Proxy. Kerberos needs a ticket: sign in to your company account on this computer first.'
        : 'The server’s outbound proxy refused its credentials. Check the username and password in its HTTPS_PROXY setting, and RESTURA_PROXY_AUTH if it needs NTLM or Kerberos.',
    };
  }
  if (
    hit(
      /Proxy response \(\d+\)|Proxy CONNECT failed|Proxy refused the connection|SOCKS\d (connection failed|proxy rejected)/i
    )
  ) {
    return {
      title: 'The proxy refused the connection',
      raw,
      hint: 'The proxy is reachable but did not open a connection to this host. Many company proxies only allow port 443. Add the host to the proxy bypass list if it is internal.',
    };
  }
  const unreachableProxy = /Could not reach the proxy (\S+):/.exec(raw)?.[1];
  if (unreachableProxy) {
    return {
      title: 'Couldn’t reach the proxy',
      raw,
      hint: `Nothing answered at the proxy ${unreachableProxy}. Check its address in Settings → Proxy, or in this request’s Settings tab if it has its own proxy.`,
    };
  }
  if (hit(/PAC (file|address)|proxy rules gave|Looking up the proxy/i)) {
    return {
      title: 'Couldn’t work out which proxy to use',
      raw,
      hint: 'Restura stops instead of going around your company’s proxy. Check the PAC file address in Settings → Proxy, or choose a proxy by name.',
    };
  }
  if (hit(/timeout after \d+\s*ms/i)) {
    return {
      title: 'Request timed out',
      raw,
      hint: 'The server didn’t answer in time. Raise the timeout in this request’s Settings tab, or “Default timeout” in Settings → Requests.',
    };
  }
  if (
    hit(
      /DNS lookup failed for|failed to lookup address|Name or service not known|ENOTFOUND|EAI_AGAIN/i
    )
  ) {
    return {
      title: 'Couldn’t resolve the host',
      raw,
      hint: 'Check the hostname for typos and your network connection.',
    };
  }
  if (!isDesktop && hit(/^Network Error$|Failed to fetch/i)) {
    return {
      title: 'Couldn’t reach the Restura proxy',
      raw,
      hint: 'The request never left the app. Check your connection and try again.',
    };
  }
  // Desktop: undici's messages pass through as "Request failed: <message>"
  // (e.g. "connect ECONNREFUSED 127.0.0.1:9", "other side closed").
  if (hit(/ECONNREFUSED/)) {
    return {
      title: 'Connection refused',
      raw,
      hint: 'Nothing is accepting connections at that host and port. Check the URL and that the server is running.',
    };
  }
  if (hit(/^Request failed: Header name|^Header name "/)) {
    return { title: 'Invalid header name', raw, hint: 'Correct the name in the Headers tab.' };
  }
  const tls = classifyTlsSetup(raw);
  if (tls) return { ...tls, raw };
  if (hit(/ECONNRESET|other side closed|socket hang up/i)) {
    return {
      title: 'Connection closed by the server',
      raw,
      hint: 'The server dropped the connection before sending a response.',
    };
  }
  if (hit(/certificate has expired|CERT_HAS_EXPIRED/i)) {
    return {
      title: 'The server’s certificate has expired',
      raw,
      hint: `The server needs a new certificate; adding a CA does not help. Check this computer’s clock too.${isDesktop ? VERIFY_OFF : ''}`,
    };
  }
  if (hit(/certificate is not yet valid|CERT_NOT_YET_VALID/i)) {
    return {
      title: 'The server’s certificate is not valid yet',
      raw,
      hint: 'Its start date is in the future. Check this computer’s clock, or the certificate on the server.',
    };
  }
  if (hit(/does not match certificate|ERR_TLS_CERT_ALTNAME_INVALID/i)) {
    return {
      title: 'The certificate is for another host',
      raw,
      hint: `The certificate does not list the host in the URL; adding a CA does not help. Use a host name the certificate lists, or fix it on the server.${isDesktop ? VERIFY_OFF : ''}`,
    };
  }
  if (
    hit(
      /self[- ]signed certificate|unable to get issuer certificate|unable to verify the first certificate|unable to get local issuer certificate|CERT_/i
    )
  ) {
    return {
      title: 'TLS certificate not trusted',
      raw,
      hint: isDesktop
        ? 'If your company installs its root certificate on this computer, restart the app after it is installed. Otherwise add the server’s CA in Settings → Certificates, or turn off SSL verification in this request’s Settings tab.'
        : 'The hosted proxy only trusts publicly issued certificates. Use the desktop app for self-signed or internal CAs.',
    };
  }
  if (hit(/Headers Overflow/i)) {
    return {
      title: 'Response headers too large',
      raw,
      hint: 'The server sent more header text than a client accepts, often because of too many or too long cookies.',
    };
  }
  if (hit(/bad upgrade/i)) {
    return {
      title: 'The server switched protocols',
      raw,
      hint: 'It answered 101 instead of with a normal response. Use a WebSocket request for this URL.',
    };
  }
  if (hit(/does not match the HTTP\/1\.1 protocol/i)) {
    return {
      title: 'Not an HTTP answer',
      raw,
      hint: 'What came back is not HTTP. Check the port, and whether the server expects https://.',
    };
  }
  if (hit(/Response too large/)) {
    const limit = Number(/max (\d+(?:\.\d+)?)\s*MB/i.exec(raw)?.[1] ?? Number.NaN);
    const stopped = Number.isNaN(limit)
      ? 'It is over the size limit.'
      : `Reading stops at ${limit} MB.`;
    if (!isDesktop) {
      return {
        title: 'Response too large',
        raw,
        hint: `${stopped} Request a smaller page or range, use Code (curl) to download the full body, or open the request in the desktop app, which reads larger responses and can save any size to a file.`,
      };
    }
    const raise =
      limit >= RESPONSE_LIMIT_MB.max
        ? ''
        : ` Raise “Response size limit” in Settings → Requests to read up to ${RESPONSE_LIMIT_MB.max} MB.`;
    return {
      title: 'Response too large',
      raw,
      tooLarge: true,
      hint: `${stopped}${raise}`,
    };
  }
  return { title: 'Request failed', raw };
}

const VERIFY_OFF = ' To send anyway, turn off SSL verification in this request’s Settings tab.';

/** zlib, brotli and zstd: the bytes are not what Content-Encoding says, or stop early. */
const DECODING =
  /incorrect header check|unexpected end of file|invalid (block|stored|distance|literal|code|bit|window)|incorrect (data|length) check|unknown compression|decompress|zstd|brotli/i;

function bodyFailure(raw: string): RequestErrorInfo {
  if (DECODING.test(raw)) {
    return {
      title: 'Response could not be decompressed',
      raw,
      hint: 'The body is not in the format its Content-Encoding header names, or it is cut short. Sending Accept-Encoding: identity asks the server for the plain body.',
    };
  }
  return {
    title: 'Response cut off',
    raw,
    hint: 'The connection closed before the whole response had arrived.',
  };
}

/**
 * TLS failures that come from the settings of the request rather than from an
 * untrusted certificate. OpenSSL and BoringSSL (the desktop app) word them as
 * codes such as `error:0b00007d:…:NO_START_LINE`.
 */
const TLS_SETUP: ReadonlyArray<{ match: RegExp; title: string; hint: string }> = [
  {
    match: /INCORRECT_PASSWORD|BAD_DECRYPT|mac verify failure|bad decrypt|BAD_PASSWORD_READ/i,
    title: 'Wrong or missing certificate passphrase',
    hint: 'The client certificate or its key could not be opened with this passphrase. Enter it again next to the certificate.',
  },
  {
    match: /NO_CIPHER_MATCH|no cipher match/i,
    title: 'Unknown cipher suites',
    hint: 'None of the names in Cipher suites is known. Correct the list, or clear it to use the defaults: under TLS (advanced) in Settings → Requests, or in this request’s Settings tab if it has its own.',
  },
  {
    match:
      /ALERT_PROTOCOL_VERSION|UNSUPPORTED_PROTOCOL|NO_SUPPORTED_VERSIONS|NO_PROTOCOLS_AVAILABLE|alert protocol version|unsupported protocol/i,
    title: 'No common TLS version',
    hint: 'The server does not offer the minimum TLS version. Lower “Minimum TLS version” in Settings → Requests, or in this request’s Settings tab if it has its own, or update the server.',
  },
  {
    match: /HANDSHAKE_FAILURE|NO_SHARED_CIPHER|alert handshake failure/i,
    title: 'TLS handshake refused',
    hint: 'The server accepted none of the offered ciphers or versions, or it wants a client certificate.',
  },
  {
    match: /CERTIFICATE_REQUIRED|alert certificate required|PEER_DID_NOT_RETURN_A_CERTIFICATE/i,
    title: 'The server wants a client certificate',
    hint: 'Add a certificate with its private key in this request’s Settings tab, or for the host in Settings → Certificates.',
  },
  {
    match: /KEY_VALUES_MISMATCH|key values mismatch/i,
    title: 'Certificate and key don’t belong together',
    hint: 'The private key is not the one of this client certificate. Choose the matching pair.',
  },
  {
    match: /NO_CERTIFICATE_ASSIGNED|NO_PRIVATE_KEY|no private key/i,
    title: 'Client certificate without a private key',
    hint: 'A client certificate only works with its private key. Add the key file next to the certificate.',
  },
  {
    match:
      /NO_START_LINE|BAD_PKCS12_DATA|BAD_BASE64_DECODE|BAD_END_LINE|no start line|bad base64 decode|not enough data|WRONG_TAG|DECODE_ERROR|PEM routines/i,
    title: 'Certificate can’t be read',
    hint: 'A CA, client certificate or key is not in the expected format. PEM text starts with -----BEGIN and has to be complete.',
  },
  {
    match: /WRONG_VERSION_NUMBER|wrong version number|packet length too long|:HTTP_REQUEST/i,
    title: 'The server isn’t using HTTPS here',
    hint: 'It answered without TLS. Use http://, or check the port.',
  },
];

function classifyTlsSetup(raw: string): Pick<RequestErrorInfo, 'title' | 'hint'> | undefined {
  const found = TLS_SETUP.find(({ match }) => match.test(raw));
  return found && { title: found.title, hint: found.hint };
}

/** The classified title for a failure message alone (no response), e.g. "Connection refused". */
export function failureTitle(message: string, isDesktop: boolean): string {
  return (
    classifyRequestError({ status: 0, statusText: 'Error', body: message }, isDesktop)?.title ??
    message
  );
}
