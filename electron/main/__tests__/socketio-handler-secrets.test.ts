// @vitest-environment node
// Desktop secret variables in Socket.IO connects, emits and ack replies (#890).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const mockEmitTo = vi.hoisted(() => vi.fn());
const mockResolveSafe = vi.hoisted(() =>
  vi.fn(async (url: string) => ({
    host: new URL(url).hostname,
    ip: '203.0.113.1',
    port: 443,
    family: 4 as const,
  }))
);

const sioMock = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  class FakeSocket {
    static instances: FakeSocket[] = [];
    id = 'sock';
    connected = true;
    active = true;
    io = { on: vi.fn(), reconnection: () => true };
    emit = vi.fn();
    disconnect = vi.fn(() => {
      this.connected = false;
    });
    private listeners = new Map<string, Listener[]>();
    private anyListeners: Listener[] = [];
    url: string;
    opts: Record<string, unknown>;
    constructor(url: string, opts: Record<string, unknown>) {
      this.url = url;
      this.opts = opts;
      FakeSocket.instances.push(this);
    }
    on(evt: string, cb: Listener): this {
      this.listeners.set(evt, [...(this.listeners.get(evt) ?? []), cb]);
      return this;
    }
    onAny(cb: Listener): this {
      this.anyListeners.push(cb);
      return this;
    }
    fire(evt: string, ...args: unknown[]): void {
      for (const cb of this.listeners.get(evt) ?? []) cb(...args);
    }
    fireAny(eventName: string, ...args: unknown[]): void {
      for (const cb of this.anyListeners) cb(eventName, ...args);
    }
  }
  const io = vi.fn((url: string, opts: Record<string, unknown>) => new FakeSocket(url, opts));
  return { FakeSocket, io };
});

vi.mock('electron', () => ({ ipcMain: { handle: mockHandle, removeHandler: vi.fn() } }));
vi.mock('socket.io-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('socket.io-client')>()),
  io: sioMock.io,
}));
vi.mock('../ipc/ipc-utils', () => ({ emitTo: mockEmitTo }));
vi.mock('../security/safe-connect', () => ({
  resolveSafeAddress: mockResolveSafe,
  createPinnedLookup: () => vi.fn(),
}));
const KEYCHAIN: Record<string, string> = {
  'h-host': 'secret-host.example',
  'h-tok': 'tok-s3cret',
  'h-ns': 'hidden',
  'h-bad': 'ftp://x',
  'h-crlf': 'a\r\nb',
};
vi.mock('../security/secret-handle-store', () => ({
  unwrapSecretValueMain: (v: unknown): string | undefined => {
    const ref = v as { kind?: string; id?: string } | undefined;
    return ref?.kind === 'handle' && ref.id ? KEYCHAIN[ref.id] : undefined;
  },
}));
vi.mock('../security/external-secret-providers', () => ({
  desktopExternalSecretResolver: { resolve: vi.fn() },
}));

import { socketioChannels } from '@shared/socketio-constants';
import { IPC } from '../../shared/channels';
import { registerSocketIoHandlerIPC, stopSocketIoCleanup } from '../handlers/socketio-handler';
import { setExecutionPolicy } from '../security/execution-policy';

type Result = { success: boolean; error?: string };
type IpcHandler = (e: unknown, p: unknown) => Promise<Result>;
const handlerFor = (channel: string): IpcHandler =>
  mockHandle.mock.calls.find((c) => c[0] === channel)?.[1] as IpcHandler;

let nextSenderId = 9000;
function makeEvent() {
  const id = nextSenderId++;
  return {
    sender: { id, isDestroyed: () => false, once: vi.fn() },
    senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
  };
}

const handle = (id: string) => ({ kind: 'handle' as const, id });
const tok = handle('h-tok');

/** Every payload emitted to the renderer, as one string. */
const emitted = () => JSON.stringify(mockEmitTo.mock.calls.map((c) => c[2]));

describe('socketio-handler desktop secret variables (#890)', () => {
  beforeEach(() => {
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: false },
      proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    mockHandle.mockClear();
    mockEmitTo.mockClear();
    mockResolveSafe.mockClear();
    sioMock.io.mockClear();
    sioMock.FakeSocket.instances.length = 0;
    registerSocketIoHandlerIPC();
  });
  afterEach(() => stopSocketIoCleanup());

  async function connect(event = makeEvent(), extra: Record<string, unknown> = {}) {
    const res = await handlerFor(IPC.socketio.connect)(event, {
      connectionId: 'c1',
      url: 'https://{{host}}/?k=1',
      namespace: '/{{ns}}',
      path: '/socket.io',
      query: { '{{tok}}-key': '{{tok}}' },
      extraHeaders: { 'X-Token': 'Bearer {{tok}}' },
      auth: { token: '{{tok}}', nested: { list: ['{{tok}}', 3] }, other: '{{plain}}' },
      secretVariables: { host: handle('h-host'), tok, ns: handle('h-ns') },
      ...extra,
    });
    return { res, event, socket: sioMock.FakeSocket.instances.at(-1) };
  }

  it('substitutes every connect field just before io() and pins DNS to the final host', async () => {
    const { res, socket } = await connect();
    expect(res).toEqual({ success: true });
    expect(mockResolveSafe).toHaveBeenCalledWith(
      'https://secret-host.example/?k=1',
      expect.anything()
    );
    expect(socket?.url).toBe('https://secret-host.example/hidden?k=1');
    expect(socket?.opts).toMatchObject({
      query: { 'tok-s3cret-key': 'tok-s3cret' },
      extraHeaders: { 'X-Token': 'Bearer tok-s3cret' },
      auth: { token: 'tok-s3cret', nested: { list: ['tok-s3cret', 3] }, other: '{{plain}}' },
    });
  });

  it('scrubs a resolved secret from events, errors and close reasons', async () => {
    const { socket } = await connect();
    mockEmitTo.mockClear();
    socket?.fireAny('echo-tok-s3cret', { got: 'tok-s3cret' }, { $binary: btoa('tok-s3cret') });
    socket?.fire('connect_error', new Error('refused by secret-host.example'));
    socket?.fire('disconnect', 'kicked tok-s3cret');
    const out = emitted();
    expect(out).not.toContain('tok-s3cret');
    expect(out).not.toContain(btoa('tok-s3cret'));
    expect(out).not.toContain('secret-host.example');
    expect(out).toContain('echo-[redacted]');
  });

  it('refuses a connect whose secret is unavailable, naming the variable only', async () => {
    const res = await handlerFor(IPC.socketio.connect)(makeEvent(), {
      connectionId: 'c1',
      url: 'https://a.example/',
      auth: { t: '{{gone}}' },
      secretVariables: { gone: handle('missing'), tok },
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Secret variable unavailable: .*"gone"/);
    expect(res.error).not.toContain('tok-s3cret');
    expect(sioMock.io).not.toHaveBeenCalled();
  });

  it('re-checks the target once secrets are substituted', async () => {
    const badScheme = await handlerFor(IPC.socketio.connect)(makeEvent(), {
      connectionId: 'c1',
      url: 'https://a.example/',
      namespace: '{{bad}}',
      secretVariables: { bad: handle('h-bad') },
    });
    expect(badScheme.error).toContain('Namespace must start with /');
    const crlf = await handlerFor(IPC.socketio.connect)(makeEvent(), {
      connectionId: 'c2',
      url: 'https://a.example/',
      extraHeaders: { 'X-A': '{{crlf}}' },
      secretVariables: { crlf: handle('h-crlf') },
    });
    expect(crlf.error).toContain('Header "X-A" contains invalid characters');
    expect(crlf.error).not.toContain('a\r\nb');
    expect(sioMock.io).not.toHaveBeenCalled();
  });

  it('refuses a namespace or path token without secret variables at the schema', async () => {
    const res = handlerFor(IPC.socketio.connect)(makeEvent(), {
      connectionId: 'c1',
      url: 'https://a.example/',
      namespace: '/{{ns}}',
      path: '{{p}}',
    });
    await expect(res).rejects.toThrow(/Namespace must start with \/[\s\S]*Path must start with \//);
  });

  it('resolves secrets in an emit and its ack, scrubbing the ack reply', async () => {
    const { event, socket } = await connect();
    const emit = handlerFor(IPC.socketio.emit);
    const res = await emit(event, {
      connectionId: 'c1',
      eventName: 'auth:{{tok}}',
      args: [{ '{{tok}}': ['{{tok}}'] }, 1],
      ackId: 'a1',
      secretVariables: { tok },
    });
    expect(res).toEqual({ success: true });
    const [name, arg, n, ack] = socket?.emit.mock.calls[0] ?? [];
    expect(name).toBe('auth:tok-s3cret');
    expect(arg).toEqual({ 'tok-s3cret': ['tok-s3cret'] });
    expect(n).toBe(1);
    mockEmitTo.mockClear();
    (ack as (...a: unknown[]) => void)('ok tok-s3cret');
    expect(mockEmitTo).toHaveBeenCalledWith(event.sender.id, socketioChannels.ack('c1'), {
      ackId: 'a1',
      args: ['ok [redacted]'],
    });
  });

  it('keeps emits in call order while a secret resolves, and reports a missing one', async () => {
    const { event, socket } = await connect();
    const emit = handlerFor(IPC.socketio.emit);
    const first = emit(event, {
      connectionId: 'c1',
      eventName: 'e',
      args: ['{{tok}}'],
      secretVariables: { tok },
    });
    const second = emit(event, { connectionId: 'c1', eventName: 'plain', args: [] });
    await Promise.all([first, second]);
    expect(socket?.emit.mock.calls.map((c) => c[0])).toEqual(['e', 'plain']);

    const missing = await emit(event, {
      connectionId: 'c1',
      eventName: 'e',
      args: ['{{gone}}'],
      secretVariables: { gone: handle('missing') },
    });
    expect(missing.success).toBe(false);
    expect(missing.error).toMatch(/"gone"/);
    expect(socket?.emit).toHaveBeenCalledTimes(2);
  });

  it('refuses a secret emit when the socket went away while it resolved', async () => {
    const { event, socket } = await connect();
    const pending = handlerFor(IPC.socketio.emit)(event, {
      connectionId: 'c1',
      eventName: 'e',
      args: ['{{tok}}'],
      secretVariables: { tok },
    });
    if (socket) socket.connected = false;
    expect(await pending).toEqual({ success: false, error: 'Not connected' });
    expect(socket?.emit).not.toHaveBeenCalled();
  });

  it('resolves secrets in an ack reply and scrubs a failing ack', async () => {
    const { event, socket } = await connect();
    const answer = vi.fn();
    socket?.fireAny('question', answer);
    const serverAckId = (
      mockEmitTo.mock.calls.find((c) => c[1] === socketioChannels.event('c1'))?.[2] as {
        serverAckId: string;
      }
    ).serverAckId;
    const reply = handlerFor(IPC.socketio.replyAck);
    const missing = await reply(event, {
      connectionId: 'c1',
      serverAckId,
      args: ['{{gone}}'],
      secretVariables: { gone: handle('missing') },
    });
    expect(missing.success).toBe(false);
    // A failed resolve leaves the ack answerable.
    const res = await reply(event, {
      connectionId: 'c1',
      serverAckId,
      args: [{ t: '{{tok}}' }],
      secretVariables: { tok },
    });
    expect(res).toEqual({ success: true });
    expect(answer).toHaveBeenCalledWith({ t: 'tok-s3cret' });

    const throwing = vi.fn(() => {
      throw new Error('bad tok-s3cret');
    });
    socket?.fireAny('again', throwing);
    const second = (
      mockEmitTo.mock.calls.filter((c) => c[1] === socketioChannels.event('c1')).at(-1)?.[2] as {
        serverAckId: string;
      }
    ).serverAckId;
    const failed = await reply(event, { connectionId: 'c1', serverAckId: second, args: [] });
    expect(failed).toEqual({ success: false, error: 'bad [redacted]' });
  });

  it('leaves plain connections and their events untouched', async () => {
    const event = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, { connectionId: 'p', url: 'https://a.example/' });
    const socket = sioMock.FakeSocket.instances.at(-1);
    mockEmitTo.mockClear();
    socket?.fireAny('evt', { t: 'tok-s3cret' });
    expect(emitted()).toContain('tok-s3cret');
  });
});
