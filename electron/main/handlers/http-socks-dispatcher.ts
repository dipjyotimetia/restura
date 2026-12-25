import type * as net from 'node:net';
import * as tls from 'node:tls';
import { Agent } from 'undici';
import { tlsIdentity } from '../security/proxy-tunnel';
import { tlsGroupOptions } from '../security/tls-groups';
import { skipContinue } from './http-skip-continue';
import { type HttpVersionPlan, h2NotNegotiatedError } from './http-version';

/**
 * Creates an Agent that routes connections through a pre-established proxy tunnel:
 * SOCKS, or an HTTP proxy with NTLM or Kerberos sign-in.
 * Replaces the Node http.Agent / https.Agent subclass that overrode createConnection
 * in the previous implementation — same idea, expressed via undici's connect factory.
 */
export interface SocksTlsKnobs {
  serverCipherOrder?: boolean;
  cipherSuites?: string;
  minTlsVersion?: 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';
}

export function createTunnelDispatcher(
  tunnelSocket: net.Socket,
  targetUrl: URL,
  isHttps: boolean,
  verifySsl: boolean,
  versionPlan: HttpVersionPlan,
  tlsKnobs?: SocksTlsKnobs,
  /**
   * mTLS client cert + custom CA material from `buildTlsClientMaterial`. Spread
   * into the SOCKS TLS handshake so certificates work through a SOCKS proxy
   * exactly as they do on the direct/HTTP-proxy paths. Omitting this silently
   * dropped mTLS and custom-CA settings whenever a SOCKS proxy was configured.
   */
  certMaterial?: Record<string, unknown>,
  /** Extra Agent options — the NTLM single-connection pin (`factory`). */
  agentOptions?: Pick<Agent.Options, 'factory'> & { proxyTunnel?: boolean },
  /** Receives the negotiated ALPN so the response viewer can surface it. */
  alpnHolder?: { alpn?: string }
): Agent {
  const { allowH2 } = versionPlan;
  return new Agent({
    ...(agentOptions?.factory ? { factory: agentOptions.factory } : {}),
    allowH2,
    connect: (_opts, cb) => {
      try {
        if (isHttps) {
          // Match the per-request TLS knobs honoured by buildConnectOptions so
          // SOCKS-tunneled requests get the same hardening (cipher list, min
          // protocol, server cipher order) plus mTLS client cert + custom CA.
          const tlsSocket = tls.connect({
            socket: tunnelSocket,
            ...tlsIdentity(targetUrl.hostname),
            rejectUnauthorized: verifySsl,
            ...tlsGroupOptions(),
            ALPNProtocols: allowH2 ? ['h2', 'http/1.1'] : ['http/1.1'],
            ...(tlsKnobs?.serverCipherOrder && { honorCipherOrder: true }),
            ...(tlsKnobs?.cipherSuites && { ciphers: tlsKnobs.cipherSuites }),
            ...(tlsKnobs?.minTlsVersion && { minVersion: tlsKnobs.minTlsVersion }),
            ...(certMaterial ?? {}),
          });
          tlsSocket.once('secureConnect', () => {
            if (alpnHolder && tlsSocket.alpnProtocol) {
              alpnHolder.alpn = tlsSocket.alpnProtocol;
            }
            if (versionPlan.requireH2 && tlsSocket.alpnProtocol !== 'h2') {
              tlsSocket.destroy();
              cb(h2NotNegotiatedError(tlsSocket.alpnProtocol || undefined), null);
              return;
            }
            skipContinue(tlsSocket);
            cb(null, tlsSocket);
          });
          tlsSocket.once('error', (err) => cb(err, null));
        } else {
          // Match undici's socket contract: the dispatcher picks H1 vs H2 from
          // alpnProtocol on the raw socket. Plaintext is HTTP/1.1 unless the
          // request asked for h2c prior knowledge (no Upgrade path exists).
          const alpn = versionPlan.h2cPriorKnowledge ? 'h2' : 'http/1.1';
          Object.assign(tunnelSocket, { alpnProtocol: alpn });
          if (alpnHolder && versionPlan.h2cPriorKnowledge) alpnHolder.alpn = alpn;
          skipContinue(tunnelSocket);
          // Hand the socket over asynchronously: undici's dispatch loop is not
          // re-entrant, so a synchronous callback (the tunnel is already open)
          // drops the resume and the HTTP/1.1 request is never written.
          process.nextTick(() => cb(null, tunnelSocket));
        }
      } catch (err) {
        cb(err as Error, null);
      }
    },
  });
}
