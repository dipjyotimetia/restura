import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiLabProviderConfig } from '../../types';

const aiLab = vi.hoisted(() => ({
  batchSubmit: vi.fn(),
  batchStatus: vi.fn(),
  batchResults: vi.fn(),
  batchCancel: vi.fn(),
}));
const electron = vi.hoisted(() => ({ api: { aiLab } as unknown }));
vi.mock('@/lib/shared/platform', () => ({ getElectronAPI: () => electron.api }));

import { desktopBatchTransport } from '../batchTransport';

const cfg = (over: Partial<AiLabProviderConfig> = {}): AiLabProviderConfig => ({
  id: 'a',
  provider: 'anthropic',
  label: 'A',
  pricingKnown: true,
  isLocal: false,
  models: [],
  createdAt: 0,
  apiKeyHandleId: 'key-1',
  ...over,
});
const signal = new AbortController().signal;

describe('desktopBatchTransport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    electron.api = { aiLab };
  });

  it('has no transport without a batch API, a key or the desktop bridge', () => {
    expect(desktopBatchTransport(cfg({ provider: 'gemini' }), 'm', {})).toBeUndefined();
    expect(desktopBatchTransport(cfg({ apiKeyHandleId: undefined }), 'm', {})).toBeUndefined();
    electron.api = undefined;
    expect(desktopBatchTransport(cfg(), 'm', {})).toBeUndefined();
  });

  it('sends every call with the config target and unwraps the answers', async () => {
    const t = desktopBatchTransport(cfg({ baseUrl: 'https://proxy.example' }), 'claude', {
      effort: 'low',
      sendUnredactedToCloud: true,
    });
    aiLab.batchSubmit.mockResolvedValue({ ok: true, batchId: 'b1' });
    aiLab.batchStatus.mockResolvedValue({ ok: true, status: { state: 'ended' } });
    aiLab.batchResults.mockResolvedValue({ ok: true, results: { x: { ok: true } } });
    aiLab.batchCancel.mockResolvedValue({ ok: true });
    const items = [{ customId: 'case-0', messages: [{ role: 'user' as const, content: 'hi' }] }];
    expect(await t?.submit(items, signal)).toBe('b1');
    expect(aiLab.batchSubmit).toHaveBeenCalledWith({
      provider: 'anthropic',
      apiKeyHandleId: 'key-1',
      baseUrlOverride: 'https://proxy.example',
      model: 'claude',
      rawMode: true,
      effort: 'low',
      requests: items,
    });
    expect(await t?.status('b1', signal)).toEqual({ state: 'ended' });
    expect(await t?.results('b1', signal)).toEqual({ x: { ok: true } });
    await t?.cancel('b1');
    expect(aiLab.batchCancel).toHaveBeenCalledWith({
      provider: 'anthropic',
      apiKeyHandleId: 'key-1',
      baseUrlOverride: 'https://proxy.example',
      batchId: 'b1',
    });
  });

  it('throws the main-process error', async () => {
    const t = desktopBatchTransport(cfg({ provider: 'openai' }), 'gpt', {});
    aiLab.batchStatus.mockResolvedValue({ ok: false, error: 'Provider 401: bad key' });
    await expect(t?.status('b1', signal)).rejects.toThrow('Provider 401: bad key');
  });

  it('sends tools without effort, redaction on, and no base URL by default', async () => {
    const tools = [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }];
    const t = desktopBatchTransport(cfg({ provider: 'openai' }), 'gpt', { tools });
    aiLab.batchSubmit.mockResolvedValue({ ok: true, batchId: 'b2' });
    await t?.submit([], signal);
    expect(aiLab.batchSubmit).toHaveBeenCalledWith({
      provider: 'openai',
      apiKeyHandleId: 'key-1',
      model: 'gpt',
      rawMode: false,
      tools,
      requests: [],
    });
  });
});

