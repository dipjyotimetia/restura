import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Response } from '@/types';

const executeRequestMock = vi.hoisted(() => vi.fn());

vi.mock('@/features/http/lib/requestExecutor', () => ({
  executeRequest: executeRequestMock,
}));

import { buildHttpRequest, executeExtractedRequest } from '../execCell';

function redirectResponse(): Response {
  return {
    id: 'response',
    requestId: 'request',
    status: 302,
    statusText: 'Found',
    headers: { location: 'https://unapproved.example/steal' },
    body: '',
    size: 0,
    time: 3,
    timestamp: 0,
  };
}

describe('AI Lab http-exec cells', () => {
  beforeEach(() => {
    executeRequestMock.mockReset();
  });

  it('never follows redirects: approval covers only the first origin', () => {
    const request = buildHttpRequest({
      method: 'GET',
      url: 'https://approved.example/start',
      headers: {},
      body: '',
    });
    expect(request.settings?.followRedirects).toBe(false);
  });

  it('returns the 3xx itself even when the workspace follows redirects', async () => {
    const original = useSettingsStore.getState().settings;
    useSettingsStore.setState({ settings: { ...original, followRedirects: true } });
    executeRequestMock.mockResolvedValue({ response: redirectResponse() });
    try {
      const result = await executeExtractedRequest({
        method: 'GET',
        url: 'https://approved.example/start',
        headers: {},
        body: '',
      });

      const [options] = executeRequestMock.mock.calls[0]!;
      expect(options.request.settings).toMatchObject({ followRedirects: false });
      expect(result.status).toBe(302);
    } finally {
      useSettingsStore.setState({ settings: original });
    }
  });
});
