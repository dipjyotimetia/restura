import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const mockRemoveHandler = vi.hoisted(() => vi.fn());
const mockResolveSecret = vi.hoisted(() => vi.fn());
const mockRateCheck = vi.hoisted(() => vi.fn(() => true));
const mockResolveSafe = vi.hoisted(() =>
  vi.fn(async (url: string) => ({
    host: new URL(url).hostname,
    ip: '203.0.113.1',
    port: 443,
    family: 4 as const,
  }))
);
const batch = vi.hoisted(() => ({
  submitBatch: vi.fn(async () => 'msgbatch_1'),
  getBatchStatus: vi.fn(async () => ({ state: 'running', total: 1, done: 0, failed: 0 })),
  getBatchResults: vi.fn(async () => ({ 'case-0': { ok: true, text: 'hi', toolCalls: [] } })),
  cancelBatch: vi.fn(async () => undefined),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: mockHandle, removeHandler: mockRemoveHandler },
}));
vi.mock('../security/secret-handle-store', () => ({ resolveSecretHandle: mockResolveSecret }));
vi.mock('../security/safe-connect', () => ({
  resolveSafeAddress: mockResolveSafe,
  createClosablePinnedFetch: () => ({ fetch: vi.fn(), close: async () => {} }),
}));
vi.mock('../ipc/ipc-rate-limiter', () => ({
  createKeyedRateLimiter: () => ({ check: mockRateCheck }),
}));
vi.mock('@shared/protocol/ai/batch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/protocol/ai/batch')>()),
  ...batch,
}));

import { IPC } from '../../shared/channels';
import {
  registerAiLabBatchHandlers,
  unregisterAiLabBatchHandlers,
} from '../handlers/ai-lab-batch-handler';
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

const TRUSTED = {
  sender: { id: 1, isDestroyed: () => false },
  senderFrame: { url: 'file:///app/dist/web/index.html' },
};
const KEY = '11111111-1111-4111-8111-111111111111';
const target = { provider: 'anthropic', apiKeyHandleId: KEY };

function handler(channel: string) {
  const entry = mockHandle.mock.calls.find(([name]) => name === channel);
  if (!entry) throw new Error(`no handler for ${channel}`);
  return (payload: unknown) => entry[1](TRUSTED, payload);
}

describe('AI Lab batch handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRateCheck.mockReturnValue(true);
    mockResolveSecret.mockReturnValue('sk-live-key');
    registerAiLabBatchHandlers();
  });

  it('submits with the resolved key and the guarded request bodies', async () => {
    const res = await handler(IPC.aiLab.batchSubmit)({
      ...target,
      model: 'claude-opus-5-5',
      rawMode: true,
      effort: 'low',
      requests: [{ customId: 'case-0', messages: [{ role: 'user', content: 'hi' }] }],
    });
    expect(res).toEqual({ ok: true, batchId: 'msgbatch_1' });
    const [conn, provider, bodies] = batch.submitBatch.mock.calls[0] as unknown as [
      { apiKey: string },
      string,
      Array<{ customId: string; body: Record<string, unknown> }>,
    ];
    expect(conn.apiKey).toBe('sk-live-key');
    expect(provider).toBe('anthropic');
    expect(bodies[0]?.body.output_config).toEqual({ effort: 'low' });
    expect(mockResolveSafe).toHaveBeenCalledWith('https://api.anthropic.com', {
      allowLocalhost: false,
    });
  });

  it('applies the secret check unless the renderer asked for raw mode', async () => {
    const res = await handler(IPC.aiLab.batchSubmit)({
      ...target,
      model: 'claude-opus-5-5',
      rawMode: false,
      requests: [
        {
          customId: 'case-0',
          messages: [{ role: 'user', content: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789AB' }],
        },
      ],
    });
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/raw secrets/) });
    expect(batch.submitBatch).not.toHaveBeenCalled();
  });

  it('returns status, results and cancel answers', async () => {
    expect(await handler(IPC.aiLab.batchStatus)({ ...target, batchId: 'msgbatch_1' })).toEqual({
      ok: true,
      status: { state: 'running', total: 1, done: 0, failed: 0 },
    });
    expect(
      await handler(IPC.aiLab.batchResults)({ ...target, batchId: 'msgbatch_1', model: 'm' })
    ).toMatchObject({ ok: true, results: { 'case-0': { text: 'hi' } } });
    expect(await handler(IPC.aiLab.batchCancel)({ ...target, batchId: 'msgbatch_1' })).toEqual({
      ok: true,
    });
  });

  it('rejects bad payloads, missing keys and rate-limited senders, scrubbing the key', async () => {
    const status = handler(IPC.aiLab.batchStatus);
    await expect(status({ ...target, batchId: '../x' })).rejects.toThrow(/Invalid IPC payload/);
    mockResolveSecret.mockReturnValueOnce(undefined);
    expect(await status({ ...target, batchId: 'b' })).toEqual({
      ok: false,
      error: 'API key not found for handle.',
    });
    batch.getBatchStatus.mockRejectedValueOnce(new Error('echo sk-live-key'));
    const failed = (await status({ ...target, batchId: 'b' })) as { error: string };
    expect(failed.error).not.toContain('sk-live-key');
    mockRateCheck.mockReturnValueOnce(false);
    expect(await status({ ...target, batchId: 'b' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Rate limited/),
    });
  });

  it('unregisters every channel', () => {
    unregisterAiLabBatchHandlers();
    expect(mockRemoveHandler.mock.calls.map(([c]) => c).sort()).toEqual(
      [
        IPC.aiLab.batchCancel,
        IPC.aiLab.batchResults,
        IPC.aiLab.batchStatus,
        IPC.aiLab.batchSubmit,
      ].sort()
    );
  });
});
