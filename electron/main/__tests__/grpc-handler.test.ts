// @vitest-environment node
import './setup';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockRunConnectStream = vi.hoisted(() => vi.fn());
const mockResolveGrpcDialAddress = vi.hoisted(() => vi.fn());
const mockExecuteConnectUnary = vi.hoisted(() => vi.fn());
const mockExecuteConnectServerStreamCollect = vi.hoisted(() => vi.fn());

vi.mock('../handlers/grpc-connect', () => ({
  executeConnectServerStreamCollect: mockExecuteConnectServerStreamCollect,
  executeConnectUnary: mockExecuteConnectUnary,
  resolveGrpcDialAddress: mockResolveGrpcDialAddress,
  runConnectStream: mockRunConnectStream,
}));

const mockMaterializeAuth = vi.hoisted(() => vi.fn(async (auth: unknown) => auth));

vi.mock('../security/external-secret-materializer', () => ({
  materializeExternalProtocolAuth: mockMaterializeAuth,
}));

vi.mock('../handlers/grpc-credentials', () => ({
  resolveGrpcExecutionPolicy: (config: unknown) => config,
  grpcTlsConfig: () => ({}),
}));

// Resolve handle ids deterministically so the gRPC auth merge is testable
// without the real OS-keychain-backed store.
vi.mock('../security/secret-handle-store', () => ({
  unwrapSecretValueMain: (v: unknown) =>
    v && typeof v === 'object' && (v as { kind?: string }).kind === 'handle'
      ? 'resolved-secret'
      : typeof v === 'object' && v !== null
        ? (v as { value?: string }).value
        : v,
}));

import { ipcMain } from 'electron';
import { IPC } from '../../shared/channels';
import {
  DEFAULT_SYNC_DEADLINE_MS,
  registerGrpcHandlerIPC,
  STREAM_IDLE_TIMEOUT_MS,
  stopStreamCleanup,
  sweepIdleStreams,
} from '../handlers/grpc-handler';
import { mergeMainSideAuth } from '../handlers/grpc-metadata';
import { activeUnaryCallCount } from '../handlers/grpc-unary-calls';

type StreamControls = {
  cancel: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
};

type StreamCallbacks = {
  onMessage: (message: unknown) => void;
  onHeaders: (headers: Record<string, string>) => void;
  onTrailers: (trailers: Record<string, string>) => void;
  onClose: (code: number, details: string, statusDetails?: unknown[]) => void;
  onCancelled: () => void;
};

type IpcListener = (event: unknown, ...args: unknown[]) => void;

const mockOn = vi.mocked(ipcMain.on);
const TRUSTED_URL = 'file:///app/dist/web/index.html';
let nextSenderId = 4000;

function listenerFor(channel: string): IpcListener {
  const call = mockOn.mock.calls.find((entry) => entry[0] === channel);
  return call?.[1] as IpcListener;
}

function makeEvent(frameUrl = TRUSTED_URL, senderId?: number) {
  const id = senderId ?? nextSenderId++;
  const destroyedListeners: Array<() => void> = [];
  let destroyed = false;
  const send = vi.fn();
  return {
    senderId: id,
    send,
    event: {
      sender: {
        id,
        isDestroyed: () => destroyed,
        once: (name: string, callback: () => void) => {
          if (name === 'destroyed') destroyedListeners.push(callback);
        },
        send,
      },
      senderFrame: { url: frameUrl, parent: null },
    },
    destroy: () => {
      destroyed = true;
      destroyedListeners.splice(0).forEach((callback) => callback());
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const pinnedDial = {
  host: 'grpc.example.com',
  ip: '203.0.113.10',
  port: 443,
  family: 4 as const,
  authority: 'grpc.example.com:443',
};

const validStream = (id: string) => ({
  id,
  url: 'https://grpc.example.com',
  service: 'echo.EchoService',
  method: 'Chat',
  methodType: 'bidirectional-streaming' as const,
  metadata: {},
  message: {},
  protoContent: 'syntax = "proto3"; service EchoService {}',
});

function makeControls(): StreamControls {
  return {
    cancel: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
  };
}

async function waitForStreamCount(expected: number): Promise<void> {
  await vi.waitFor(() => expect(mockRunConnectStream).toHaveBeenCalledTimes(expected));
}

describe('grpc stream ownership', () => {
  beforeEach(() => {
    mockOn.mockClear();
    mockRunConnectStream.mockReset();
    mockResolveGrpcDialAddress.mockReset();
    mockResolveGrpcDialAddress.mockResolvedValue(pinnedDial);
    mockRunConnectStream.mockImplementation(() => makeControls());
    registerGrpcHandlerIPC();
  });

  afterEach(() => {
    stopStreamCleanup();
    vi.clearAllTimers();
  });

  it('lets two renderers independently use the same stream id and cleans up only one owner', async () => {
    const first = makeEvent();
    const second = makeEvent();
    const firstControls = makeControls();
    const secondControls = makeControls();
    mockRunConnectStream.mockReturnValueOnce(firstControls).mockReturnValueOnce(secondControls);

    listenerFor(IPC.grpc.startStream)(first.event, validStream('shared'));
    await waitForStreamCount(1);
    listenerFor(IPC.grpc.sendMessage)(second.event, 'shared', { text: 'not-owned' });
    listenerFor(IPC.grpc.endStream)(second.event, 'shared');
    listenerFor(IPC.grpc.cancelStream)(second.event, 'shared');
    expect(firstControls.write).not.toHaveBeenCalled();
    expect(firstControls.end).not.toHaveBeenCalled();
    expect(firstControls.cancel).not.toHaveBeenCalled();

    listenerFor(IPC.grpc.startStream)(second.event, validStream('shared'));
    await waitForStreamCount(2);
    listenerFor(IPC.grpc.sendMessage)(first.event, 'shared', { text: 'first' });
    listenerFor(IPC.grpc.sendMessage)(second.event, 'shared', { text: 'second' });
    expect(firstControls.write).toHaveBeenCalledWith({ text: 'first' });
    expect(secondControls.write).toHaveBeenCalledWith({ text: 'second' });

    first.destroy();
    expect(firstControls.cancel).toHaveBeenCalledOnce();
    expect(secondControls.cancel).not.toHaveBeenCalled();
    listenerFor(IPC.grpc.endStream)(second.event, 'shared');
    expect(secondControls.end).toHaveBeenCalledOnce();
  });

  it('buffers only the pending creator messages and half-close while DNS is in flight', async () => {
    const owner = makeEvent();
    const nonOwner = makeEvent();
    const dns = deferred<typeof pinnedDial>();
    const controls = makeControls();
    mockResolveGrpcDialAddress.mockReturnValueOnce(dns.promise);
    mockRunConnectStream.mockReturnValueOnce(controls);

    listenerFor(IPC.grpc.startStream)(owner.event, validStream('pending'));
    listenerFor(IPC.grpc.sendMessage)(owner.event, 'pending', { text: 'owner' });
    listenerFor(IPC.grpc.sendMessage)(nonOwner.event, 'pending', { text: 'intruder' });
    listenerFor(IPC.grpc.endStream)(nonOwner.event, 'pending');
    listenerFor(IPC.grpc.cancelStream)(nonOwner.event, 'pending');
    listenerFor(IPC.grpc.endStream)(owner.event, 'pending');

    dns.resolve(pinnedDial);
    await waitForStreamCount(1);

    expect(controls.write).toHaveBeenCalledTimes(1);
    expect(controls.write).toHaveBeenCalledWith({ text: 'owner' });
    expect(controls.end).toHaveBeenCalledOnce();
    expect(controls.cancel).not.toHaveBeenCalled();
    expect(nonOwner.send).not.toHaveBeenCalled();
  });

  it('fails the stream (not a silent truncation) when pending writes overflow', async () => {
    const owner = makeEvent();
    const dns = deferred<typeof pinnedDial>();
    const controls = makeControls();
    mockResolveGrpcDialAddress.mockReturnValueOnce(dns.promise);
    mockRunConnectStream.mockReturnValueOnce(controls);

    listenerFor(IPC.grpc.startStream)(owner.event, validStream('flood'));
    for (let i = 0; i < 257; i++) {
      listenerFor(IPC.grpc.sendMessage)(owner.event, 'flood', { text: `m${i}` });
    }
    listenerFor(IPC.grpc.endStream)(owner.event, 'flood');

    dns.resolve(pinnedDial);
    await waitForStreamCount(1);

    // Nothing of the truncated stream is sent, the call is aborted, and the
    // renderer gets one terminal RESOURCE_EXHAUSTED explaining why.
    expect(controls.write).not.toHaveBeenCalled();
    expect(controls.end).not.toHaveBeenCalled();
    expect(controls.cancel).toHaveBeenCalled();
    const errors = owner.send.mock.calls.filter(([ch]) => String(ch).includes('flood'));
    expect(errors).toHaveLength(1);
    expect(errors[0]?.[1]).toMatchObject({ status: 8 });
    expect(String((errors[0]?.[1] as { details: string }).details)).toMatch(/256 messages/);
  });

  it('does not let controls for an unknown id seed a future owner pending buffer', async () => {
    const attacker = makeEvent();
    const owner = makeEvent();
    const controls = makeControls();
    mockRunConnectStream.mockReturnValueOnce(controls);

    listenerFor(IPC.grpc.cancelStream)(attacker.event, 'future');
    listenerFor(IPC.grpc.sendMessage)(attacker.event, 'future', { text: 'seeded' });
    listenerFor(IPC.grpc.endStream)(attacker.event, 'future');
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('future'));
    await waitForStreamCount(1);

    expect(controls.write).not.toHaveBeenCalled();
    expect(controls.end).not.toHaveBeenCalled();
    expect(controls.cancel).not.toHaveBeenCalled();
    expect(attacker.send).not.toHaveBeenCalled();
  });

  it('reserves the same pending stream id independently for each renderer', async () => {
    const first = makeEvent();
    const second = makeEvent();
    const firstDns = deferred<typeof pinnedDial>();
    mockResolveGrpcDialAddress.mockReturnValueOnce(firstDns.promise);

    listenerFor(IPC.grpc.startStream)(first.event, validStream('reserved'));
    listenerFor(IPC.grpc.startStream)(second.event, validStream('reserved'));

    expect(mockResolveGrpcDialAddress).toHaveBeenCalledTimes(2);
    await waitForStreamCount(1);

    firstDns.resolve(pinnedDial);
    await waitForStreamCount(2);
    expect(first.send).not.toHaveBeenCalled();
    expect(second.send).not.toHaveBeenCalled();
  });

  it('releases a destroyed pending owner and rejects its late stream setup', async () => {
    const first = makeEvent();
    const successor = makeEvent();
    const firstDns = deferred<typeof pinnedDial>();
    const successorControls = makeControls();
    mockResolveGrpcDialAddress
      .mockReturnValueOnce(firstDns.promise)
      .mockResolvedValueOnce(pinnedDial);
    mockRunConnectStream.mockReturnValueOnce(successorControls);

    listenerFor(IPC.grpc.startStream)(first.event, validStream('released'));
    first.destroy();
    listenerFor(IPC.grpc.startStream)(successor.event, validStream('released'));
    await waitForStreamCount(1);

    firstDns.resolve(pinnedDial);
    await Promise.resolve();
    await Promise.resolve();

    expect(mockRunConnectStream).toHaveBeenCalledTimes(1);
    expect(successorControls.cancel).not.toHaveBeenCalled();
  });

  it('settles quietly when the stream is cancelled while auth is materialising', async () => {
    const owner = makeEvent();
    const auth = deferred<unknown>();
    mockMaterializeAuth.mockImplementationOnce(() => auth.promise as Promise<never>);

    listenerFor(IPC.grpc.startStream)(owner.event, validStream('auth-cancel'));
    await vi.waitFor(() => expect(mockMaterializeAuth).toHaveBeenCalled());
    listenerFor(IPC.grpc.cancelStream)(owner.event, 'auth-cancel');
    auth.resolve(undefined);
    await new Promise((r) => setTimeout(r, 0));

    expect(mockRunConnectStream).not.toHaveBeenCalled();
    expect(owner.send).not.toHaveBeenCalled();
  });

  it('sanitises user metadata like the other backends, then merges main-side auth', async () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, {
      ...validStream('sanitised'),
      metadata: {
        Connection: 'keep-alive',
        'transfer-encoding': 'chunked',
        'proxy-authorization': 'Basic leak',
        'grpc-timeout': '1S',
        'Content-Type': 'application/json',
        'connect-timeout-ms': '5',
        'x-grpc-web': '1',
        'x-trace': 'kept',
      },
      auth: { type: 'bearer', bearer: { token: { kind: 'handle', id: 'h-9' } } },
    });
    await waitForStreamCount(1);
    const args = mockRunConnectStream.mock.calls[0]![0] as {
      metadata: () => Record<string, string>;
    };
    expect(args.metadata()).toEqual({
      'x-trace': 'kept',
      authorization: 'Bearer resolved-secret',
    });
  });

  it('cancels an active stream when its owner renderer is destroyed', async () => {
    const owner = makeEvent();
    const controls = makeControls();
    mockRunConnectStream.mockReturnValueOnce(controls);

    listenerFor(IPC.grpc.startStream)(owner.event, validStream('lifecycle'));
    await waitForStreamCount(1);
    owner.destroy();

    expect(controls.cancel).toHaveBeenCalledOnce();
  });

  it('forwards decoded status details on the stream error event (#883)', async () => {
    const owner = makeEvent();
    let callbacks: StreamCallbacks | undefined;
    mockRunConnectStream.mockImplementation((_args: unknown, cb: StreamCallbacks) => {
      callbacks = cb;
      return makeControls();
    });
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('details'));
    await waitForStreamCount(1);
    const statusDetails = [{ type: 'google.rpc.ErrorInfo', value: { reason: 'QUOTA' } }];
    callbacks?.onClose(3, 'bad', statusDetails);
    expect(owner.send).toHaveBeenCalledWith(
      'grpc:error:details',
      expect.objectContaining({ status: 3, statusDetails })
    );
  });

  it.each([
    ['onCancelled', (callbacks: StreamCallbacks) => callbacks.onCancelled()],
    ['onClose', (callbacks: StreamCallbacks) => callbacks.onClose(0, 'OK')],
    [
      'oversized onMessage',
      (callbacks: StreamCallbacks) =>
        callbacks.onMessage({ payload: 'x'.repeat(10 * 1024 * 1024) }),
    ],
  ])(
    'ignores stale %s callbacks after a successor reuses the stream id',
    async (_label, fireStaleCallback) => {
      const first = makeEvent();
      const successor = makeEvent();
      const firstControls = makeControls();
      const successorControls = makeControls();
      const callbackSets: StreamCallbacks[] = [];
      mockRunConnectStream.mockImplementation((_args: unknown, callbacks: StreamCallbacks) => {
        callbackSets.push(callbacks);
        return callbackSets.length === 1 ? firstControls : successorControls;
      });

      listenerFor(IPC.grpc.startStream)(first.event, validStream('reused'));
      await waitForStreamCount(1);
      listenerFor(IPC.grpc.cancelStream)(first.event, 'reused');

      listenerFor(IPC.grpc.startStream)(successor.event, validStream('reused'));
      await waitForStreamCount(2);
      first.send.mockClear();

      fireStaleCallback(callbackSets[0]!);

      expect(first.send).not.toHaveBeenCalled();
      expect(successorControls.cancel).not.toHaveBeenCalled();

      listenerFor(IPC.grpc.sendMessage)(successor.event, 'reused', {
        text: 'still-current',
      });
      listenerFor(IPC.grpc.endStream)(successor.event, 'reused');
      expect(successorControls.write).toHaveBeenCalledWith({
        text: 'still-current',
      });
      expect(successorControls.end).toHaveBeenCalledOnce();
    }
  );

  it('reports a schema-invalid start-stream to its safe id instead of hanging', () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, { ...validStream('bad-url'), url: 'nope' });
    expect(mockRunConnectStream).not.toHaveBeenCalled();
    expect(owner.send.mock.calls).toEqual([
      [
        'grpc:error:bad-url',
        {
          status: 3,
          details: expect.stringMatching(/^Invalid stream request: .*url: Invalid gRPC URL/),
        },
      ],
    ]);
  });

  it('sends nothing for a schema-invalid start-stream whose id is unsafe', () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, { ...validStream('x'), id: 'a:b/../c' });
    listenerFor(IPC.grpc.startStream)(owner.event, { ...validStream('x'), id: undefined, url: 1 });
    expect(owner.send).not.toHaveBeenCalled();
  });

  it('does not report a schema-invalid start-stream to an untrusted sender', () => {
    const untrusted = makeEvent('https://attacker.example/');
    listenerFor(IPC.grpc.startStream)(untrusted.event, { ...validStream('u1'), url: 'nope' });
    expect(untrusted.send).not.toHaveBeenCalled();
  });

  it('reports RESOURCE_EXHAUSTED when the pending-stream cap is reached', () => {
    const owner = makeEvent();
    mockResolveGrpcDialAddress.mockReturnValue(new Promise(() => {}));
    for (let i = 0; i < 100; i++) {
      listenerFor(IPC.grpc.startStream)(owner.event, validStream(`p${i}`));
    }
    expect(owner.send).not.toHaveBeenCalled();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('over-cap'));
    expect(owner.send.mock.calls).toEqual([
      ['grpc:error:over-cap', { status: 8, details: 'Too many pending streams' }],
    ]);
  });

  it('retains trusted-sender validation on fire-and-forget stream controls', async () => {
    const owner = makeEvent();
    const untrusted = makeEvent('https://attacker.example/', owner.senderId);
    const streamControls = makeControls();
    mockRunConnectStream.mockReturnValueOnce(streamControls);
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('trusted-boundary'));
    await waitForStreamCount(1);

    const controls = [
      [IPC.grpc.sendMessage, ['trusted-boundary', { value: 1 }]],
      [IPC.grpc.endStream, ['trusted-boundary']],
      [IPC.grpc.cancelStream, ['trusted-boundary']],
    ] as const;

    for (const [channel, args] of controls) {
      listenerFor(channel)(untrusted.event, ...args);
    }

    expect(streamControls.write).not.toHaveBeenCalled();
    expect(streamControls.end).not.toHaveBeenCalled();
    expect(streamControls.cancel).not.toHaveBeenCalled();
    expect(untrusted.send).not.toHaveBeenCalled();
  });
});

describe('mergeMainSideAuth (SecretRef handle resolution)', () => {
  it('returns metadata unchanged when no auth descriptor is present', () => {
    const md = { traceparent: 'x' };
    expect(mergeMainSideAuth(md, undefined)).toBe(md);
  });

  it('resolves a bearer handle main-side and adds a lowercase authorization metadata key', () => {
    const merged = mergeMainSideAuth({ traceparent: 'x' }, {
      type: 'bearer',
      bearer: { token: { kind: 'handle', id: 'h-1' } },
    } as never);
    expect(merged['authorization']).toBe('Bearer resolved-secret');
    expect(merged['traceparent']).toBe('x');
  });

  it('resolves an api-key handle into its (lowercased) header key', () => {
    const merged = mergeMainSideAuth({}, {
      type: 'api-key',
      apiKey: { key: 'X-API-Key', value: { kind: 'handle', id: 'h-2' }, in: 'header' },
    } as never);
    expect(merged['x-api-key']).toBe('resolved-secret');
  });

  it('base64-encodes a main-applied api-key credential placed on a -bin key', () => {
    const merged = mergeMainSideAuth(
      {},
      {
        type: 'api-key',
        apiKey: { key: 'x-token-bin', value: 'opaque token ✓', in: 'header' },
      }
    );
    expect(merged['x-token-bin']).toBe(Buffer.from('opaque token ✓').toString('base64'));
  });

  it('does not mutate the input metadata object', () => {
    const original = { traceparent: 'x' };
    const merged = mergeMainSideAuth(original, {
      type: 'bearer',
      bearer: { token: { kind: 'handle', id: 'h-3' } },
    } as never);
    expect(original['traceparent' as keyof typeof original]).toBe('x');
    expect(Object.keys(original)).toEqual(['traceparent']);
    expect(merged).not.toBe(original);
  });
});

// GRPC-3 (#879): long-lived streams — idle (not age) sweep, a terminal event on
// every termination path, and opt-in "no deadline" for streaming only.
describe('grpc stream lifetime', () => {
  let callbacks: StreamCallbacks[];
  let controls: StreamControls[];

  beforeEach(() => {
    mockOn.mockClear();
    mockRunConnectStream.mockReset();
    mockResolveGrpcDialAddress.mockReset();
    mockResolveGrpcDialAddress.mockResolvedValue(pinnedDial);
    callbacks = [];
    controls = [];
    mockRunConnectStream.mockImplementation((_args: unknown, cb: StreamCallbacks) => {
      callbacks.push(cb);
      const c = makeControls();
      controls.push(c);
      return c;
    });
    registerGrpcHandlerIPC();
  });

  afterEach(() => {
    stopStreamCleanup();
    vi.restoreAllMocks();
  });

  const errorEvents = (send: ReturnType<typeof vi.fn>, id: string) =>
    send.mock.calls.filter(([channel]) => channel === `grpc:error:${id}`).map(([, p]) => p);

  it('does not sweep a stream that stays active past the old 5-minute age limit', async () => {
    const owner = makeEvent();
    const t0 = Date.now();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('active'));
    await waitForStreamCount(1);

    // Traffic keeps arriving well past 5 minutes of age.
    vi.spyOn(Date, 'now').mockReturnValue(t0 + STREAM_IDLE_TIMEOUT_MS - 1000);
    callbacks[0]!.onMessage({ tick: 1 });
    sweepIdleStreams(t0 + STREAM_IDLE_TIMEOUT_MS + 60_000);

    expect(controls[0]!.cancel).not.toHaveBeenCalled();
    expect(errorEvents(owner.send, 'active')).toEqual([]);
    // Still registered: outbound writes reach the call.
    listenerFor(IPC.grpc.sendMessage)(owner.event, 'active', { text: 'still-open' });
    expect(controls[0]!.write).toHaveBeenCalledWith({ text: 'still-open' });
  });

  it('counts outbound writes as activity', async () => {
    const owner = makeEvent();
    const t0 = Date.now();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('outbound'));
    await waitForStreamCount(1);

    vi.spyOn(Date, 'now').mockReturnValue(t0 + STREAM_IDLE_TIMEOUT_MS - 1000);
    listenerFor(IPC.grpc.sendMessage)(owner.event, 'outbound', { text: 'ping' });
    sweepIdleStreams(t0 + STREAM_IDLE_TIMEOUT_MS + 60_000);

    expect(controls[0]!.cancel).not.toHaveBeenCalled();
  });

  it('sweeps an idle stream and emits a final CANCELLED event so the UI settles', async () => {
    const owner = makeEvent();
    const t0 = Date.now();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('idle'));
    await waitForStreamCount(1);
    callbacks[0]!.onHeaders({ 'x-server': 'a' });

    sweepIdleStreams(t0 + STREAM_IDLE_TIMEOUT_MS + 60_000);

    expect(controls[0]!.cancel).toHaveBeenCalledOnce();
    const errors = errorEvents(owner.send, 'idle');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      status: 1,
      details: expect.stringMatching(/idle/i),
      headers: { 'x-server': 'a' },
    });

    // The late onCancelled from the aborted call does not emit a second event.
    callbacks[0]!.onCancelled();
    expect(errorEvents(owner.send, 'idle')).toHaveLength(1);
    // And the stream is gone.
    listenerFor(IPC.grpc.sendMessage)(owner.event, 'idle', { text: 'late' });
    expect(controls[0]!.write).not.toHaveBeenCalled();
  });

  it('emits a final CANCELLED event on an explicit cancel', async () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('cancel-me'));
    await waitForStreamCount(1);

    listenerFor(IPC.grpc.cancelStream)(owner.event, 'cancel-me');

    expect(controls[0]!.cancel).toHaveBeenCalledOnce();
    expect(errorEvents(owner.send, 'cancel-me')).toEqual([expect.objectContaining({ status: 1 })]);
  });

  it('emits a final CANCELLED event when the call aborts on its own', async () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('aborted'));
    await waitForStreamCount(1);

    callbacks[0]!.onCancelled();

    expect(errorEvents(owner.send, 'aborted')).toEqual([expect.objectContaining({ status: 1 })]);
  });

  it('caps each live message, not the stream total, so long streams are not cut at 10 MB', async () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('long'));
    await waitForStreamCount(1);

    const chunk = { payload: 'x'.repeat(1024 * 1024) };
    for (let i = 0; i < 12; i++) callbacks[0]!.onMessage(chunk);
    expect(controls[0]!.cancel).not.toHaveBeenCalled();
    expect(errorEvents(owner.send, 'long')).toEqual([]);

    // A single message over the cap still ends the stream with RESOURCE_EXHAUSTED.
    callbacks[0]!.onMessage({ payload: 'x'.repeat(10 * 1024 * 1024 + 1) });
    expect(controls[0]!.cancel).toHaveBeenCalledOnce();
    expect(errorEvents(owner.send, 'long')).toEqual([expect.objectContaining({ status: 8 })]);
  });

  it('ends the stream with INVALID_ARGUMENT when an outbound message fails to encode (#944)', async () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, validStream('bad-write'));
    await waitForStreamCount(1);
    controls[0]!.write.mockImplementation(() => {
      throw Object.assign(new Error('[invalid_argument] Unknown field(s)'), {
        rawMessage: 'Unknown field(s) in Chat request message: nmae',
      });
    });

    expect(() =>
      listenerFor(IPC.grpc.sendMessage)(owner.event, 'bad-write', { nmae: 'x' })
    ).not.toThrow();

    expect(controls[0]!.cancel).toHaveBeenCalledOnce();
    expect(errorEvents(owner.send, 'bad-write')).toEqual([
      expect.objectContaining({ status: 3, details: expect.stringContaining('nmae') }),
    ]);
    // The stream is gone; later sends are dropped.
    controls[0]!.write.mockReset();
    listenerFor(IPC.grpc.sendMessage)(owner.event, 'bad-write', { name: 'x' });
    expect(controls[0]!.write).not.toHaveBeenCalled();
  });

  it('forwards "no deadline" (timeoutMs 0) for a stream without a deadline', async () => {
    const owner = makeEvent();
    listenerFor(IPC.grpc.startStream)(owner.event, { ...validStream('forever'), timeoutMs: 0 });
    await waitForStreamCount(1);
    const args = mockRunConnectStream.mock.calls[0]![0] as { timeoutMs?: number };
    expect(args.timeoutMs ?? 0).toBe(0);
  });
});

describe('grpc:request deadlines', () => {
  type Handler = (event: unknown, config: unknown) => Promise<unknown>;
  const mockHandle = vi.mocked(ipcMain.handle);

  beforeEach(() => {
    mockHandle.mockClear();
    mockExecuteConnectUnary.mockReset();
    mockExecuteConnectServerStreamCollect.mockReset();
    mockResolveGrpcDialAddress.mockReset();
    mockResolveGrpcDialAddress.mockResolvedValue(pinnedDial);
    mockExecuteConnectUnary.mockResolvedValue({
      status: 0,
      statusText: 'OK',
      headers: {},
      trailers: {},
    });
    mockExecuteConnectServerStreamCollect.mockResolvedValue({
      status: 0,
      statusText: 'OK',
      headers: {},
      trailers: {},
      messages: [],
    });
    registerGrpcHandlerIPC();
  });

  afterEach(() => stopStreamCleanup());

  const invoke = (config: unknown) => {
    const call = mockHandle.mock.calls.find(([channel]) => channel === IPC.grpc.request);
    return (call?.[1] as Handler)(makeEvent().event, config);
  };

  it('applies the default deadline to a unary call that omits one', async () => {
    await invoke({ ...validStream('u1'), methodType: 'unary' });
    const args = mockExecuteConnectUnary.mock.calls[0]![0] as { timeoutMs?: number };
    expect(args.timeoutMs).toBe(DEFAULT_SYNC_DEADLINE_MS);
  });

  it('keeps an explicit unary deadline', async () => {
    await invoke({ ...validStream('u2'), methodType: 'unary', timeoutMs: 5000 });
    const args = mockExecuteConnectUnary.mock.calls[0]![0] as { timeoutMs?: number };
    expect(args.timeoutMs).toBe(5000);
  });

  it('lets one window send a collection-run burst (> 30 calls / minute)', async () => {
    const call = mockHandle.mock.calls.find(([channel]) => channel === IPC.grpc.request);
    const handler = call?.[1] as Handler;
    const window = makeEvent().event; // one renderer, one rate-limit bucket
    for (let i = 0; i < 120; i++) {
      await expect(
        handler(window, { ...validStream(`burst-${i}`), methodType: 'unary' })
      ).resolves.toMatchObject({ status: 0 });
    }
    expect(mockExecuteConnectUnary).toHaveBeenCalledTimes(120);
  });

  it('labels a setup failure with the real name of code 2 (UNKNOWN)', async () => {
    mockExecuteConnectUnary.mockRejectedValueOnce(new Error('Service "x" not found in proto'));
    const res = (await invoke({ ...validStream('u3'), methodType: 'unary' })) as {
      status: number;
      statusText: string;
      error: string;
    };
    expect(res.status).toBe(2);
    expect(res.statusText).toBe('UNKNOWN');
    expect(res.error).toMatch(/not found in proto/);
  });

  it('never runs a buffered server-stream collect without a deadline', async () => {
    await invoke({ ...validStream('s1'), methodType: 'server-streaming', timeoutMs: 0 });
    const args = mockExecuteConnectServerStreamCollect.mock.calls[0]![0] as {
      timeoutMs?: number;
    };
    expect(args.timeoutMs).toBe(DEFAULT_SYNC_DEADLINE_MS);
  });
});

describe('grpc:cancel-request (unary cancel)', () => {
  type Handler = (event: unknown, payload: unknown) => Promise<unknown>;
  const mockHandle = vi.mocked(ipcMain.handle);
  const handlerFor = (channel: string) =>
    mockHandle.mock.calls.find(([c]) => c === channel)?.[1] as Handler;

  // A unary executor that parks until its signal aborts, then settles the way
  // connect-node does (CANCELLED), recording the signal it was handed.
  let seenSignals: AbortSignal[] = [];
  const parkUntilAbort = (args: { signal?: AbortSignal }) => {
    if (args.signal) seenSignals.push(args.signal);
    return new Promise((resolve) => {
      args.signal?.addEventListener('abort', () =>
        resolve({ status: 1, statusText: 'CANCELLED', headers: {}, trailers: {} })
      );
    });
  };

  beforeEach(() => {
    mockHandle.mockClear();
    seenSignals = [];
    mockExecuteConnectUnary.mockReset();
    mockExecuteConnectServerStreamCollect.mockReset();
    mockResolveGrpcDialAddress.mockReset();
    mockResolveGrpcDialAddress.mockResolvedValue(pinnedDial);
    mockExecuteConnectUnary.mockImplementation(parkUntilAbort);
    mockExecuteConnectServerStreamCollect.mockImplementation(parkUntilAbort);
    registerGrpcHandlerIPC();
  });

  afterEach(() => stopStreamCleanup());

  it('cancels an in-flight unary call: transport aborted, invoke settles CANCELLED, registry empty', async () => {
    const owner = makeEvent();
    const pending = handlerFor(IPC.grpc.request)(owner.event, {
      ...validStream('unary-1'),
      methodType: 'unary',
    });
    await vi.waitFor(() => expect(mockExecuteConnectUnary).toHaveBeenCalledOnce());
    expect(activeUnaryCallCount()).toBe(1);

    await expect(
      handlerFor(IPC.grpc.cancelRequest)(owner.event, { requestId: 'unary-1' })
    ).resolves.toEqual({ ok: true });
    expect(seenSignals[0]?.aborted).toBe(true);

    await expect(pending).resolves.toMatchObject({ status: 1, statusText: 'CANCELLED' });
    expect(activeUnaryCallCount()).toBe(0);
  });

  it('cancels a buffered server-stream collect the same way', async () => {
    const owner = makeEvent();
    const pending = handlerFor(IPC.grpc.request)(owner.event, {
      ...validStream('collect-1'),
      methodType: 'server-streaming',
    });
    await vi.waitFor(() => expect(mockExecuteConnectServerStreamCollect).toHaveBeenCalledOnce());
    await handlerFor(IPC.grpc.cancelRequest)(owner.event, { requestId: 'collect-1' });
    await expect(pending).resolves.toMatchObject({ status: 1 });
    expect(activeUnaryCallCount()).toBe(0);
  });

  it('settles CANCELLED when the cancel lands during the DNS pre-flight', async () => {
    const dns = deferred<typeof pinnedDial>();
    mockResolveGrpcDialAddress.mockReturnValueOnce(dns.promise);
    const owner = makeEvent();
    const pending = handlerFor(IPC.grpc.request)(owner.event, {
      ...validStream('early'),
      methodType: 'unary',
    });
    await vi.waitFor(() => expect(mockResolveGrpcDialAddress).toHaveBeenCalledOnce());
    await handlerFor(IPC.grpc.cancelRequest)(owner.event, { requestId: 'early' });
    dns.resolve(pinnedDial);
    await expect(pending).resolves.toMatchObject({ status: 1, statusText: 'CANCELLED' });
    expect(mockExecuteConnectUnary).not.toHaveBeenCalled();
    expect(activeUnaryCallCount()).toBe(0);
  });

  it('ignores a cancel from another renderer for the same id', async () => {
    const owner = makeEvent();
    const other = makeEvent();
    const pending = handlerFor(IPC.grpc.request)(owner.event, {
      ...validStream('mine'),
      methodType: 'unary',
    });
    await vi.waitFor(() => expect(mockExecuteConnectUnary).toHaveBeenCalledOnce());

    await expect(
      handlerFor(IPC.grpc.cancelRequest)(other.event, { requestId: 'mine' })
    ).resolves.toEqual({ ok: true });
    expect(seenSignals[0]?.aborted).toBe(false);
    expect(activeUnaryCallCount()).toBe(1);

    await handlerFor(IPC.grpc.cancelRequest)(owner.event, { requestId: 'mine' });
    await pending;
  });

  it('a cancel for an unknown or finished id is a no-op success', async () => {
    mockExecuteConnectUnary.mockResolvedValueOnce({
      status: 0,
      statusText: 'OK',
      headers: {},
      trailers: {},
    });
    const owner = makeEvent();
    await handlerFor(IPC.grpc.request)(owner.event, {
      ...validStream('done'),
      methodType: 'unary',
    });
    expect(activeUnaryCallCount()).toBe(0);
    await expect(
      handlerFor(IPC.grpc.cancelRequest)(owner.event, { requestId: 'done' })
    ).resolves.toEqual({ ok: true });
    await expect(
      handlerFor(IPC.grpc.cancelRequest)(owner.event, { requestId: 'never-seen' })
    ).resolves.toEqual({ ok: true });
  });

  it('aborts and drops a renderer’s in-flight unary calls when it is destroyed', async () => {
    const owner = makeEvent();
    const pending = handlerFor(IPC.grpc.request)(owner.event, {
      ...validStream('orphan'),
      methodType: 'unary',
    });
    await vi.waitFor(() => expect(mockExecuteConnectUnary).toHaveBeenCalledOnce());
    owner.destroy();
    expect(seenSignals[0]?.aborted).toBe(true);
    await pending;
    expect(activeUnaryCallCount()).toBe(0);
  });

  it('rejects malformed cancel payloads at the schema', async () => {
    const owner = makeEvent();
    for (const bad of [
      undefined,
      {},
      { requestId: '' },
      { requestId: 'has spaces' },
      { requestId: '../etc' },
      { requestId: 'x'.repeat(65) },
      { requestId: 'ok', extra: 1 },
      'bare-string',
    ]) {
      await expect(handlerFor(IPC.grpc.cancelRequest)(owner.event, bad)).rejects.toThrow();
    }
  });

  it('refuses a cancel from an untrusted frame', async () => {
    const owner = makeEvent();
    const untrusted = makeEvent('https://attacker.example/', owner.senderId);
    const pending = handlerFor(IPC.grpc.request)(owner.event, {
      ...validStream('guarded'),
      methodType: 'unary',
    });
    await vi.waitFor(() => expect(mockExecuteConnectUnary).toHaveBeenCalledOnce());
    await expect(
      handlerFor(IPC.grpc.cancelRequest)(untrusted.event, { requestId: 'guarded' })
    ).rejects.toThrow();
    expect(seenSignals[0]?.aborted).toBe(false);
    await handlerFor(IPC.grpc.cancelRequest)(owner.event, { requestId: 'guarded' });
    await pending;
  });
});
