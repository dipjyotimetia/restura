import { once } from 'node:events';
import * as http2 from 'node:http2';
import { type AddressInfo, connect, Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GrpcSessionManager } from '../handlers/grpc-session-manager';

let server: http2.Http2Server;
let url: string;
let manager: GrpcSessionManager;

beforeEach(async () => {
  server = http2.createServer((_req, res) => {
    res.setHeader('x-lead', 'yes');
    res.end('ok');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  manager.abort();
  server.close();
});

const dial = async (): Promise<Socket> => {
  const socket = connect(Number(new URL(url).port), '127.0.0.1');
  await once(socket, 'connect');
  return socket;
};

async function call(): Promise<http2.ClientHttp2Session> {
  const stream = await manager.request('GET', '/', {}, {});
  stream.resume();
  const { session } = stream;
  await once(stream, 'close');
  return session as http2.ClientHttp2Session;
}

describe('GrpcSessionManager', () => {
  it('opens the connection first and runs the session on that very socket', async () => {
    const openSocket = vi.fn(dial);
    manager = new GrpcSessionManager({ openSocket }, url);
    const session = await call();
    // A stand-in stream works in Node but cuts answers short in Electron.
    expect(session.socket).toBeInstanceOf(Socket);
    expect(session.socket.localPort).toBe((await openSocket.mock.results[0]?.value).localPort);

    expect(await call(), 'an idle session is used again').toBe(session);
    expect(openSocket).toHaveBeenCalledOnce();
  });

  it('dials again for a request after the session has gone', async () => {
    const openSocket = vi.fn(dial);
    manager = new GrpcSessionManager({ openSocket }, url);
    await call();
    manager.abort();
    await call();
    expect(openSocket).toHaveBeenCalledTimes(2);
  });

  it('fails the request with the reason the tunnel could not be opened', async () => {
    manager = new GrpcSessionManager(
      { openSocket: () => Promise.reject(new Error('Proxy refused')) },
      url
    );
    await expect(manager.request('GET', '/', {}, {})).rejects.toThrow('Proxy refused');
  });

  it('never dials past the tunnel', async () => {
    manager = new GrpcSessionManager({ openSocket: dial }, url);
    expect(await manager.connect(), 'no tunnel was opened for this session').toBe('error');
  });

  it('closes a tunnel no session took', async () => {
    const spare = new Duplex({ read() {}, write: (_c, _e, done) => done() });
    manager = new GrpcSessionManager({ openSocket: async () => spare }, url);
    vi.spyOn(manager, 'state').mockReturnValueOnce('closed');
    const ready = new GrpcSessionManager({}, url);
    await ready.connect();
    // Another request made the session ready while this one was dialling.
    Object.assign(manager, { s: (ready as unknown as { s: unknown }).s });
    await call();
    expect(spare.destroyed).toBe(true);
    ready.abort();
  });

  it('reports the leading headers of a response', async () => {
    const onLeadingHeaders = vi.fn();
    manager = new GrpcSessionManager({ onLeadingHeaders }, url);
    await call();
    expect(onLeadingHeaders).toHaveBeenCalledWith(expect.objectContaining({ 'x-lead': 'yes' }));
  });
});
