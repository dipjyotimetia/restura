import { connect, type Socket } from 'node:net';
import { createServer, type TLSSocket, type TlsOptions } from 'node:tls';
import { bindLocalhost, closeServer } from '../utils/serverHelpers';

/**
 * A TLS terminator in front of any plaintext mock on loopback: decrypts, then
 * pipes the bytes to `targetPort`. One helper turns every protocol mock into a
 * private-CA (or, with `requestCert`, mTLS) endpoint, and the HTTP proxy mock
 * into an `https://` proxy.
 */
export interface TlsFrontHandle {
  port: number;
  /** Subject CN of the client certificate of each accepted connection. */
  clientNames: () => string[];
  close: () => Promise<void>;
}

export async function startTlsFront(
  targetPort: number,
  options: TlsOptions
): Promise<TlsFrontHandle> {
  const clientNames: string[] = [];
  const live = new Set<Socket>();
  const server = createServer(options, (client: TLSSocket) => {
    clientNames.push(String(client.getPeerCertificate().subject?.CN ?? ''));
    const upstream = connect({ host: '127.0.0.1', port: targetPort });
    for (const [socket, peer] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      live.add(socket);
      socket.on('error', () => peer.destroy());
      socket.on('close', () => {
        live.delete(socket);
        peer.destroy();
      });
      socket.pipe(peer);
    }
  });
  server.on('tlsClientError', () => {});
  const port = await bindLocalhost(server);
  return {
    port,
    clientNames: () => clientNames.slice(),
    close: async () => {
      for (const socket of live) socket.destroy();
      await closeServer(server);
    },
  };
}
