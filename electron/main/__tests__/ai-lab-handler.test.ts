import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const mockRemoveHandler = vi.hoisted(() => vi.fn());
const mockResolveSecret = vi.hoisted(() => vi.fn());
const mockEmitTo = vi.hoisted(() => vi.fn());
const mockBindCleanup = vi.hoisted(() => vi.fn());
const mockDispose = vi.hoisted(() =>
  vi.fn(
    (
      entries: Map<string, { webContentsId: number }>,
      deadId: number,
      dispose: (entry: { webContentsId: number }) => void
    ) => {
      for (const [id, entry] of entries) {
        if (entry.webContentsId !== deadId) continue;
        dispose(entry);
        entries.delete(id);
      }
    }
  )
);
const mockRunToCompletion = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, text: 'hi', toolCalls: [] }))
);
const mockListModels = vi.hoisted(() => vi.fn(async () => [{ id: 'llama3.2' }]));
const mockTestConnection = vi.hoisted(() => vi.fn(async () => ({ ok: true, modelCount: 1 })));
const mockExecuteAiChat = vi.hoisted(() => vi.fn());
// Shared across the stream / complete / discovery limiters; default-allow, flipped
// per-test to assert the rate-limit ceilings reject.
const mockRateCheck = vi.hoisted(() => vi.fn(() => true));

// safe-connect fake mimicking the real loopback-only SSRF policy so we can assert
// the handler resolves+pins the right host with the correct `allowLocalhost` flag
// on every outbound path. resolveSafeAddress both validates AND returns a pinned
// address; the fetch itself is irrelevant to these assertions.
const mockResolveSafe = vi.hoisted(() =>
  vi.fn(async (url: string, opts: { allowLocalhost: boolean }) => {
    const host = new URL(url).hostname.toLowerCase();
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (isLoopback && !opts.allowLocalhost) {
      throw new Error('Localhost URLs are not allowed');
    }
    return { host, ip: '203.0.113.1', port: 443, family: 4 as const };
  })
);

vi.mock('electron', () => ({
  ipcMain: { handle: mockHandle, removeHandler: mockRemoveHandler },
}));
vi.mock('../security/secret-handle-store', () => ({ resolveSecretHandle: mockResolveSecret }));
vi.mock('../security/safe-connect', () => ({
  resolveSafeAddress: mockResolveSafe,
  createClosablePinnedFetch: () => ({ fetch: vi.fn(), close: async () => {} }),
}));
vi.mock('../ipc/ipc-utils', () => ({ emitTo: mockEmitTo }));
vi.mock('../ipc/connection-cleanup', () => ({
  bindRendererCleanup: mockBindCleanup,
  disposeByOwner: mockDispose,
}));
vi.mock('../ipc/ipc-rate-limiter', () => ({
  createKeyedRateLimiter: () => ({ check: mockRateCheck }),
}));
// fetch-fetcher is left REAL so `makePinnedFetcher` forwards to the mocked
// safe-connect below — that's what the resolveSafeAddress assertions verify.
vi.mock('@shared/protocol/ai/ai-complete', () => ({ runToCompletion: mockRunToCompletion }));
vi.mock('@shared/protocol/ai/ai-proxy', () => ({ executeAiChat: mockExecuteAiChat }));
vi.mock('@shared/protocol/ai/model-discovery', () => ({
  listModels: mockListModels,
  testConnection: mockTestConnection,
}));

import {
  registerAiLabHandlers,
  resolveDesktopTelemetryCredential,
  unregisterAiLabHandlers,
} from '../handlers/ai-lab-handler';
import { setExecutionPolicy } from '../security/execution-policy';

beforeEach(() => {
  setExecutionPolicy({
    security: { allowLocalhost: true, allowPrivateIPs: false },
    proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
    timeout: 30_000,
    tls: { verifySsl: true, serverCipherOrder: false },
    certificates: { clientCertificates: [], caCertificates: [] },
  });
});

describe('resolveDesktopTelemetryCredential', () => {
  afterEach(() => {
    delete process.env.RESTURA_TEST_EXFIL_SECRET;
  });

  it('refuses renderer-chosen environment variable refs (no env exfiltration)', async () => {
    process.env.RESTURA_TEST_EXFIL_SECRET = 'super-secret';
    await expect(
      resolveDesktopTelemetryCredential({ source: 'env', name: 'RESTURA_TEST_EXFIL_SECRET' })
    ).rejects.toThrow(/not supported/i);
  });

  it('resolves secret-handle refs through the handle store', async () => {
    mockResolveSecret.mockReturnValueOnce('handle-value');
    await expect(
      resolveDesktopTelemetryCredential({
        source: 'secret-handle',
        id: '11111111-1111-4111-8111-111111111111',
      })
    ).resolves.toBe('handle-value');
  });
});

const TRUSTED = {
  sender: { id: 1, isDestroyed: () => false },
  senderFrame: { url: 'file:///app/dist/web/index.html' },
};
const OTHER_SENDER = {
  sender: { id: 2, isDestroyed: () => false },
  senderFrame: { url: 'file:///app/dist/web/index.html' },
};
const THIRD_SENDER = {
  sender: { id: 3, isDestroyed: () => false },
  senderFrame: { url: 'file:///app/dist/web/index.html' },
};
const OPERATION_ID = '66666666-6666-4666-8666-666666666666';
const STREAM_ID = '77777777-7777-4777-8777-777777777777';
const STREAM_REQUEST = {
  streamId: STREAM_ID,
  provider: 'ollama',
  model: 'm',
  messages: [{ role: 'user', content: 'hi' }],
  rawMode: false,
  baseUrlOverride: 'http://localhost:11434',
};

function handlerFor(channel: string) {
  const call = mockHandle.mock.calls.find((c) => c[0] === channel);
  return call?.[1] as (e: unknown, p: unknown) => Promise<{ ok?: boolean; error?: string }>;
}

function deferLabStream() {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let signal: AbortSignal | undefined;
  mockExecuteAiChat.mockImplementationOnce((spec: { signal?: AbortSignal }) => {
    signal = spec.signal;
    return (async function* () {
      await gate;
    })();
  });
  return { finish, getSignal: () => signal };
}

function deferLabAbortFailure() {
  let fail!: () => void;
  let signal: AbortSignal | undefined;
  mockExecuteAiChat.mockImplementationOnce((spec: { signal?: AbortSignal }) => {
    signal = spec.signal;
    return (async function* () {
      await new Promise<void>((_resolve, reject) => {
        fail = () => reject(new Error('aborted'));
      });
    })();
  });
  return { fail: () => fail(), getSignal: () => signal, isReady: () => Boolean(fail) };
}

function deferSafeAddress() {
  let finish!: () => void;
  const pending = new Promise<{
    host: string;
    ip: string;
    port: number;
    family: 4;
  }>((resolve) => {
    finish = () =>
      resolve({
        host: 'localhost',
        ip: '127.0.0.1',
        port: 11434,
        family: 4,
      });
  });
  mockResolveSafe.mockImplementationOnce(() => pending);
  return { finish };
}

describe('ai-lab-handler', () => {
  beforeEach(() => {
    mockHandle.mockClear();
    mockResolveSafe.mockClear();
    mockResolveSecret.mockReset();
    mockRunToCompletion.mockClear();
    mockListModels.mockClear();
    mockTestConnection.mockClear();
    mockExecuteAiChat.mockReset();
    mockBindCleanup.mockClear();
    mockDispose.mockClear();
    mockRateCheck.mockReset();
    mockRateCheck.mockReturnValue(true);
    registerAiLabHandlers();
  });
  afterEach(() => unregisterAiLabHandlers());

  it('registers all six AI Lab channels', () => {
    const channels = mockHandle.mock.calls.map((c) => c[0]);
    expect(channels).toEqual(
      expect.arrayContaining([
        'ai-lab:complete',
        'ai-lab:complete:cancel',
        'ai-lab:stream',
        'ai-lab:stream:cancel',
        'ai-lab:list-models',
        'ai-lab:test-connection',
      ])
    );
  });

  it('rejects calls from an untrusted frame', async () => {
    const untrusted = {
      sender: { id: 1, isDestroyed: () => false },
      senderFrame: { url: 'https://attacker.example' },
    };
    await expect(handlerFor('ai-lab:complete')(untrusted, {})).rejects.toThrow(/untrusted frame/);
  });

  describe('complete: secret check follows the pinned address (#1028)', () => {
    const base = {
      operationId: OPERATION_ID,
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      rawMode: false,
    };
    const run = async (provider: string, ip: string, rawMode = false) => {
      mockResolveSafe.mockResolvedValueOnce({ host: 'h', ip, port: 443, family: 4 as const });
      await handlerFor('ai-lab:complete')(TRUSTED, {
        ...base,
        rawMode,
        provider,
        baseUrlOverride: 'http://h.example:8080',
      });
      const call = mockRunToCompletion.mock.calls.at(-1) as unknown as [{ rawMode: boolean }];
      return call[0].rawMode;
    };

    it('skips the check for a local kind on loopback or RFC1918', async () => {
      expect(await run('openai-compatible', '127.0.0.1')).toBe(true);
      expect(await run('ollama', '192.168.1.20')).toBe(true);
    });

    it('keeps the check for a local kind that resolves to a public host', async () => {
      expect(await run('openai-compatible', '104.18.2.1')).toBe(false);
    });

    it('honours the explicit renderer override for any address', async () => {
      expect(await run('openai-compatible', '104.18.2.1', true)).toBe(true);
    });
  });

  describe('complete: SSRF carve-out', () => {
    const base = {
      operationId: OPERATION_ID,
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      rawMode: false,
    };

    it('rejects a cloud provider whose base URL override targets localhost', async () => {
      const res = await handlerFor('ai-lab:complete')(TRUSTED, {
        ...base,
        provider: 'openai',
        baseUrlOverride: 'http://localhost:8080',
        apiKeyHandleId: '11111111-1111-4111-8111-111111111111',
      });
      expect(res.ok).toBe(false);
      expect(mockResolveSafe).toHaveBeenCalledWith('http://localhost:8080', {
        allowLocalhost: false,
      });
      expect(mockRunToCompletion).not.toHaveBeenCalled();
    });

    it('allows a local provider to target localhost and proceeds to the completion', async () => {
      const res = await handlerFor('ai-lab:complete')(TRUSTED, {
        ...base,
        provider: 'ollama',
        baseUrlOverride: 'http://localhost:11434',
      });
      expect(mockResolveSafe).toHaveBeenCalledWith('http://localhost:11434', {
        allowLocalhost: true,
        localRuntime: true,
      });
      expect(res.ok).toBe(true);
      expect(mockRunToCompletion).toHaveBeenCalledOnce();
    });
  });

  describe('listModels: SSRF carve-out', () => {
    it('rejects a cloud provider pointed at a localhost base URL', async () => {
      const res = await handlerFor('ai-lab:list-models')(TRUSTED, {
        provider: 'openai',
        baseUrl: 'http://localhost:1234',
        apiKeyHandleId: '11111111-1111-4111-8111-111111111111',
      });
      expect(res.ok).toBe(false);
      expect(mockResolveSafe).toHaveBeenCalledWith('http://localhost:1234', {
        allowLocalhost: false,
      });
      expect(mockListModels).not.toHaveBeenCalled();
    });

    it('allows a local provider to discover models on localhost', async () => {
      const res = await handlerFor('ai-lab:list-models')(TRUSTED, {
        provider: 'ollama',
        baseUrl: 'http://localhost:11434',
      });
      expect(res.ok).toBe(true);
      expect(mockResolveSafe).toHaveBeenCalledWith('http://localhost:11434', {
        allowLocalhost: true,
        localRuntime: true,
      });
      expect(mockListModels).toHaveBeenCalledOnce();
    });
  });

  it('rejects invalid input', async () => {
    const res = await handlerFor('ai-lab:complete')(TRUSTED, { not: 'valid' });
    expect(res.ok).toBe(false);
  });

  describe('rate-limit ceilings', () => {
    const completeArgs = {
      operationId: OPERATION_ID,
      provider: 'ollama',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      rawMode: false,
      baseUrlOverride: 'http://localhost:11434',
    };

    it('complete rejects (without an upstream call) when the limiter denies', async () => {
      mockRateCheck.mockReturnValue(false);
      const res = await handlerFor('ai-lab:complete')(TRUSTED, completeArgs);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/rate limit/i);
      expect(mockRunToCompletion).not.toHaveBeenCalled();
    });

    it('does not let the limiter fail a local runtime at a loopback/private address', async () => {
      mockRateCheck.mockReturnValue(false);
      mockResolveSafe.mockResolvedValueOnce({
        host: 'localhost',
        ip: '127.0.0.1',
        port: 11434,
        family: 4 as const,
      });
      const res = await handlerFor('ai-lab:complete')(TRUSTED, completeArgs);
      expect(res.ok).toBe(true);
      expect(mockRateCheck).not.toHaveBeenCalled();
      expect(mockRunToCompletion).toHaveBeenCalledOnce();
    });

    it('still limits a local kind that resolves to a public host (a remote call)', async () => {
      mockRateCheck.mockReturnValue(false);
      mockResolveSafe.mockResolvedValueOnce({
        host: 'api.example.com',
        ip: '104.18.2.1',
        port: 443,
        family: 4 as const,
      });
      const res = await handlerFor('ai-lab:complete')(TRUSTED, {
        ...completeArgs,
        provider: 'openai-compatible',
        baseUrlOverride: 'https://api.example.com/v1',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/rate limit/i);
      expect(mockRunToCompletion).not.toHaveBeenCalled();
    });

    it('counts a remote call when it takes a slot, not while it waits in the queue', async () => {
      const releases: Array<(value: { ok: true; text: string; toolCalls: never[] }) => void> = [];
      mockRunToCompletion.mockImplementation(
        () =>
          new Promise((resolve) => {
            releases.push(resolve);
          })
      );
      const complete = handlerFor('ai-lab:complete');
      const calls = Array.from({ length: 12 }, (_, index) =>
        complete(TRUSTED, {
          ...completeArgs,
          operationId: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
        })
      );
      // Eight run (the concurrency ceiling); four wait without touching the budget.
      await vi.waitFor(() => expect(mockRunToCompletion).toHaveBeenCalledTimes(8));
      expect(mockRateCheck).toHaveBeenCalledTimes(8);

      releases[0]?.({ ok: true, text: 'done', toolCalls: [] });
      await vi.waitFor(() => expect(mockRunToCompletion).toHaveBeenCalledTimes(9));
      expect(mockRateCheck).toHaveBeenCalledTimes(9);

      for (let index = 1; index < 12; index++) {
        await vi.waitFor(() => expect(releases[index]).toBeDefined());
        releases[index]?.({ ok: true, text: 'done', toolCalls: [] });
      }
      await Promise.all(calls);
      expect(mockRateCheck).toHaveBeenCalledTimes(12);
    });

    it('telemetry export rejects when the limiter denies', async () => {
      mockRateCheck.mockReturnValue(false);
      const res = await handlerFor('ai-lab:telemetry:export')(TRUSTED, {
        config: {
          enabled: false,
          target: 'otlp',
          endpoint: 'https://collector.example/v1/traces',
          environment: 'ci',
          sampleRate: 1,
          auth: { mode: 'none' },
        },
        trace: {
          id: 't',
          suiteId: 's',
          taskId: 'k',
          trial: 1,
          agentId: 'a',
          startedAt: 1,
          events: [],
        },
      });
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/rate limit/i);
    });

    it('discovery (list-models) rejects when the limiter denies', async () => {
      mockRateCheck.mockReturnValue(false);
      const res = await handlerFor('ai-lab:list-models')(TRUSTED, {
        provider: 'ollama',
        baseUrl: 'http://localhost:11434',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/rate limit/i);
      expect(mockListModels).not.toHaveBeenCalled();
    });
  });

  it('makes another renderer completion cancellation indistinguishable from missing', async () => {
    let resolveComplete!: (value: { ok: true; text: string; toolCalls: never[] }) => void;
    mockRunToCompletion.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveComplete = resolve;
        })
    );
    const pending = handlerFor('ai-lab:complete')(TRUSTED, {
      operationId: OPERATION_ID,
      provider: 'ollama',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      rawMode: false,
      baseUrlOverride: 'http://localhost:11434',
    });
    await vi.waitFor(() => expect(mockRunToCompletion).toHaveBeenCalledOnce());

    const missingCancel = await handlerFor('ai-lab:complete:cancel')(OTHER_SENDER, {
      operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    await expect(
      handlerFor('ai-lab:complete:cancel')(OTHER_SENDER, { operationId: OPERATION_ID })
    ).resolves.toEqual(missingCancel);
    expect(missingCancel).toEqual({ ok: true, alreadyDone: true });

    resolveComplete({ ok: true, text: 'done', toolCalls: [] });
    await pending;
  });

  it('scopes the same completion operation ID per renderer and isolates cancellation', async () => {
    const completions: Array<{
      signal?: AbortSignal;
      reject: (error: Error) => void;
    }> = [];
    mockRunToCompletion.mockImplementation(
      (spec?: { signal?: AbortSignal }) =>
        new Promise<{ ok: true; text: string; toolCalls: never[] }>((_resolve, reject) => {
          completions.push({ signal: spec?.signal, reject });
        })
    );
    const args = {
      operationId: OPERATION_ID,
      provider: 'ollama',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      rawMode: false,
      baseUrlOverride: 'http://localhost:11434',
    };
    const ownerPending = handlerFor('ai-lab:complete')(TRUSTED, args);
    const otherPending = handlerFor('ai-lab:complete')(OTHER_SENDER, args);
    await vi.waitFor(() => expect(mockRunToCompletion).toHaveBeenCalledTimes(2));

    const missingCancel = await handlerFor('ai-lab:complete:cancel')(THIRD_SENDER, {
      operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    await expect(
      handlerFor('ai-lab:complete:cancel')(THIRD_SENDER, { operationId: OPERATION_ID })
    ).resolves.toEqual(missingCancel);
    expect(completions[0]?.signal?.aborted).toBe(false);
    expect(completions[1]?.signal?.aborted).toBe(false);

    await handlerFor('ai-lab:complete:cancel')(TRUSTED, { operationId: OPERATION_ID });
    expect(completions[0]?.signal?.aborted).toBe(true);
    expect(completions[1]?.signal?.aborted).toBe(false);
    completions[0]?.reject(new Error('aborted'));
    await ownerPending;

    await expect(
      handlerFor('ai-lab:complete:cancel')(TRUSTED, { operationId: OPERATION_ID })
    ).resolves.toEqual({ ok: true, alreadyDone: true });
    expect(completions[1]?.signal?.aborted).toBe(false);

    await handlerFor('ai-lab:complete:cancel')(OTHER_SENDER, { operationId: OPERATION_ID });
    expect(completions[1]?.signal?.aborted).toBe(true);
    completions[1]?.reject(new Error('aborted'));
    await otherPending;
  });

  it('clears a destroyed DNS-pending completion without late deletion of its successor', async () => {
    const safeAddress = deferSafeAddress();
    let resolveReplacement!: (value: { ok: true; text: string; toolCalls: never[] }) => void;
    mockRunToCompletion.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReplacement = resolve;
        })
    );
    const args = {
      operationId: OPERATION_ID,
      provider: 'ollama',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      rawMode: false,
      baseUrlOverride: 'http://localhost:11434',
    };
    const original = handlerFor('ai-lab:complete')(TRUSTED, args);
    await vi.waitFor(() => expect(mockResolveSafe).toHaveBeenCalledOnce());
    expect(mockBindCleanup).toHaveBeenCalledOnce();

    const teardown = mockBindCleanup.mock.calls[0]?.[2] as (deadId: number) => void;
    teardown(TRUSTED.sender.id);
    const replacement = handlerFor('ai-lab:complete')(OTHER_SENDER, args);
    await vi.waitFor(() => expect(mockRunToCompletion).toHaveBeenCalledOnce());

    safeAddress.finish();
    await expect(original).resolves.toEqual({ ok: false, error: 'Operation cancelled.' });
    await expect(handlerFor('ai-lab:complete')(OTHER_SENDER, args)).resolves.toEqual({
      ok: false,
      error: 'A completion with this operation ID is already active.',
    });

    resolveReplacement({ ok: true, text: 'done', toolCalls: [] });
    await replacement;
  });

  it('rejects a duplicate active completion operation ID', async () => {
    let resolveComplete!: (value: { ok: true; text: string; toolCalls: never[] }) => void;
    mockRunToCompletion.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveComplete = resolve;
        })
    );
    const args = {
      operationId: OPERATION_ID,
      provider: 'ollama',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      rawMode: false,
      baseUrlOverride: 'http://localhost:11434',
    };
    const pending = handlerFor('ai-lab:complete')(TRUSTED, args);
    await vi.waitFor(() => expect(mockRunToCompletion).toHaveBeenCalledOnce());

    await expect(handlerFor('ai-lab:complete')(TRUSTED, args)).resolves.toEqual({
      ok: false,
      error: 'A completion with this operation ID is already active.',
    });

    resolveComplete({ ok: true, text: 'done', toolCalls: [] });
    await pending;
  });

  it('settles a cancelled queued completion before an occupied slot is released', async () => {
    const releases: Array<(value: { ok: true; text: string; toolCalls: never[] }) => void> = [];
    mockRunToCompletion.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(resolve);
        })
    );
    const complete = handlerFor('ai-lab:complete');
    const cancel = handlerFor('ai-lab:complete:cancel');
    const operationIds = Array.from(
      { length: 9 },
      (_, index) => `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`
    );
    const calls = operationIds.map((operationId) =>
      complete(TRUSTED, {
        operationId,
        provider: 'ollama',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        rawMode: false,
        baseUrlOverride: 'http://localhost:11434',
      })
    );

    await vi.waitFor(() => expect(mockRunToCompletion).toHaveBeenCalledTimes(8));
    expect(releases).toHaveLength(8);
    await cancel(TRUSTED, { operationId: operationIds[8] });

    const queuedResult = await Promise.race([
      calls[8],
      new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 25)),
    ]);

    for (const release of releases) release({ ok: true, text: 'done', toolCalls: [] });
    await Promise.all(calls);
    expect(queuedResult).toEqual({ ok: false, error: 'Operation cancelled.' });
  });

  it('treats another renderer stream ID as missing without crossing ownership', async () => {
    const ownerStream = deferLabStream();
    const otherStream = deferLabStream();
    await expect(handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST)).resolves.toMatchObject({
      ok: true,
      streamId: STREAM_ID,
    });
    await vi.waitFor(() => expect(ownerStream.getSignal()).toBeDefined());

    await expect(handlerFor('ai-lab:stream')(OTHER_SENDER, STREAM_REQUEST)).resolves.toEqual({
      ok: true,
      streamId: STREAM_ID,
    });
    await vi.waitFor(() => expect(otherStream.getSignal()).toBeDefined());

    const missingCancel = await handlerFor('ai-lab:stream:cancel')(THIRD_SENDER, {
      streamId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    await expect(
      handlerFor('ai-lab:stream:cancel')(THIRD_SENDER, { streamId: STREAM_ID })
    ).resolves.toEqual(missingCancel);
    expect(missingCancel).toEqual({ ok: true, alreadyDone: true });
    expect(ownerStream.getSignal()?.aborted).toBe(false);
    expect(otherStream.getSignal()?.aborted).toBe(false);

    await expect(
      handlerFor('ai-lab:stream:cancel')(TRUSTED, { streamId: STREAM_ID })
    ).resolves.toEqual({ ok: true });
    expect(ownerStream.getSignal()?.aborted).toBe(true);
    expect(otherStream.getSignal()?.aborted).toBe(false);
    expect(mockEmitTo).toHaveBeenCalledWith(1, `ai-lab:end:${STREAM_ID}`, {
      reason: 'cancelled',
    });
    await expect(
      handlerFor('ai-lab:stream:cancel')(OTHER_SENDER, { streamId: STREAM_ID })
    ).resolves.toEqual({ ok: true });
    expect(otherStream.getSignal()?.aborted).toBe(true);
    ownerStream.finish();
    otherStream.finish();
  });

  it('scopes a DNS-pending stream reservation to its renderer', async () => {
    const safeAddress = deferSafeAddress();
    mockExecuteAiChat.mockImplementation(() => (async function* () {})());
    const ownerPending = handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST);
    await vi.waitFor(() => expect(mockResolveSafe).toHaveBeenCalledOnce());

    await expect(handlerFor('ai-lab:stream')(OTHER_SENDER, STREAM_REQUEST)).resolves.toEqual({
      ok: true,
      streamId: STREAM_ID,
    });
    expect(mockResolveSafe).toHaveBeenCalledTimes(2);

    safeAddress.finish();
    await expect(ownerPending).resolves.toMatchObject({ ok: true, streamId: STREAM_ID });
  });

  it('rejects a destroyed renderer pending stream when address resolution finishes late', async () => {
    const safeAddress = deferSafeAddress();
    mockExecuteAiChat.mockImplementation(() => (async function* () {})());
    const ownerPending = handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST);
    await vi.waitFor(() => expect(mockResolveSafe).toHaveBeenCalledOnce());
    expect(mockBindCleanup).toHaveBeenCalledOnce();

    const teardown = mockBindCleanup.mock.calls[0]?.[2] as (deadId: number) => void;
    teardown(TRUSTED.sender.id);
    safeAddress.finish();

    await expect(ownerPending).resolves.toEqual({
      ok: false,
      error: 'Renderer closed before stream started.',
    });
    expect(mockExecuteAiChat).not.toHaveBeenCalled();
  });

  it('a stream that ends without done is reported as a truncated error, not done', async () => {
    mockExecuteAiChat.mockImplementationOnce(() =>
      (async function* () {
        yield { type: 'delta', text: 'Partial' };
      })()
    );
    await handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST);
    await vi.waitFor(() =>
      expect(mockEmitTo).toHaveBeenCalledWith(1, `ai-lab:end:${STREAM_ID}`, { reason: 'error' })
    );
    expect(mockEmitTo).toHaveBeenCalledWith(
      1,
      `ai-lab:chunk:${STREAM_ID}`,
      expect.objectContaining({ type: 'error', message: expect.stringMatching(/truncated/i) })
    );
    expect(mockEmitTo).not.toHaveBeenCalledWith(1, `ai-lab:end:${STREAM_ID}`, {
      reason: 'done',
    });
  });

  it('ignores a replaced stream late completion without deleting its successor', async () => {
    const firstStream = deferLabStream();
    const secondStream = deferLabStream();
    await handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST);
    await vi.waitFor(() => expect(firstStream.getSignal()).toBeDefined());

    await expect(handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST)).resolves.toMatchObject({
      ok: true,
      streamId: STREAM_ID,
    });
    await vi.waitFor(() => expect(secondStream.getSignal()).toBeDefined());
    expect(firstStream.getSignal()?.aborted).toBe(true);

    mockEmitTo.mockClear();
    firstStream.finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockEmitTo).not.toHaveBeenCalled();

    await expect(
      handlerFor('ai-lab:stream:cancel')(TRUSTED, { streamId: STREAM_ID })
    ).resolves.toEqual({ ok: true });
    expect(secondStream.getSignal()?.aborted).toBe(true);
    secondStream.finish();
  });

  it('suppresses a cancelled stream late error after same-ID reuse', async () => {
    const cancelledStream = deferLabAbortFailure();
    const successorStream = deferLabStream();
    await handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST);
    await vi.waitFor(() => expect(cancelledStream.isReady()).toBe(true));

    await handlerFor('ai-lab:stream:cancel')(TRUSTED, { streamId: STREAM_ID });
    expect(cancelledStream.getSignal()?.aborted).toBe(true);
    await handlerFor('ai-lab:stream')(TRUSTED, STREAM_REQUEST);
    await vi.waitFor(() => expect(successorStream.getSignal()).toBeDefined());

    mockEmitTo.mockClear();
    cancelledStream.fail();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockEmitTo).not.toHaveBeenCalled();

    await expect(
      handlerFor('ai-lab:stream:cancel')(TRUSTED, { streamId: STREAM_ID })
    ).resolves.toEqual({ ok: true });
    expect(successorStream.getSignal()?.aborted).toBe(true);
    successorStream.finish();
  });
});
