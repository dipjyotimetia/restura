import type { Response } from '@/types';

export interface RequestErrorInfo {
  title: string;
  /** What to do next; omitted when we have no honest advice. */
  hint?: string | undefined;
  /** The original message, always shown so nothing is hidden behind the summary. */
  raw: string;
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
 * Platform matters for advice: the Settings "Allow private IPs" toggle only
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

  // Refused before sending (see unresolvedVariables); the message says what to do.
  if (hit(/^Unresolved variable/)) return { title: 'Variable not set', raw };
  if (hit(/Private\/internal IP addresses are not allowed/)) {
    return {
      title: 'Private or internal address blocked',
      raw,
      hint: isDesktop
        ? hit(/^Invalid URL:/)
          ? 'Blocked by the app’s network safety policy for this host.'
          : 'Enable “Allow private / internal IPs” in Settings → Security to reach internal hosts.'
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
      hint: 'The server didn’t answer in time. Raise the timeout in the request’s Settings tab.',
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
  if (hit(/ECONNRESET|other side closed|socket hang up/i)) {
    return {
      title: 'Connection closed by the server',
      raw,
      hint: 'The server dropped the connection before sending a response.',
    };
  }
  if (
    hit(
      /self[- ]signed certificate|unable to get issuer certificate|unable to verify the first certificate|unable to get local issuer certificate|certificate has expired|does not match certificate|CERT_/i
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
  if (hit(/Response too large/)) {
    const limit = /max (\d+(?:\.\d+)?)\s*MB/i.exec(raw)?.[1];
    return {
      title: 'Response too large',
      raw,
      hint: `${limit ? `Responses are capped at ${limit} MB` : 'The response is over the size limit'}, on the web and in the desktop app. Request a smaller page or range, or use Code (curl) to download the full body.`,
    };
  }
  return { title: 'Request failed', raw };
}

/** The classified title for a failure message alone (no response), e.g. "Connection refused". */
export function failureTitle(message: string, isDesktop: boolean): string {
  return (
    classifyRequestError({ status: 0, statusText: 'Error', body: message }, isDesktop)?.title ??
    message
  );
}
