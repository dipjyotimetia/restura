/** What `WebSocket` in workerd and in the `ws` package have in common. */
export interface SocketLike {
  binaryType?: string;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error', listener: () => void): void;
}

/** Answer an upgrade request, and hand the server's end of the socket to `attach`. */
export function acceptWebSocket(attach: (socket: SocketLike) => void): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  attach(server as unknown as SocketLike);
  return new Response(null, { status: 101, webSocket: client });
}
