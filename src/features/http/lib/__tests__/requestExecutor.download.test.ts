import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, HttpRequest } from '@/types';

const downloadMock = vi.hoisted(() => vi.fn());
const requestMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/transport', () => ({
  executeProxiedRequest: requestMock,
  executeProxiedDownload: downloadMock,
  executeProxiedStreamingRequest: vi.fn(),
  ProxyTransportError: class ProxyTransportError extends Error {},
}));

import { executeRequest } from '../requestExecutor';

const request = (extra: Partial<HttpRequest> = {}): HttpRequest => ({
  id: 'r',
  name: 'r',
  type: 'http',
  method: 'GET',
  url: 'https://example.com/report',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...extra,
});

const run = (extra: Partial<HttpRequest>, download?: () => void) =>
  executeRequest({
    request: request(extra),
    envVars: {},
    globalSettings: { verifySsl: true } as AppSettings,
    resolveVariables: (text) => text,
    ...(download ? { download } : {}),
  });

const saved = { state: 'saved', requestId: 'id', path: '/tmp/a', fileName: 'a', pausedMs: 0 };
const testScript = `pm.test('ok', () => pm.response.to.have.status(200));`;

describe('executeRequest — download', () => {
  beforeEach(() => {
    requestMock.mockReset();
    downloadMock.mockReset().mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: '',
      size: 7,
      download: saved,
    });
  });

  it('sends through the download transport and hands progress on', async () => {
    const onProgress = vi.fn();
    const { response, transportOk } = await run({}, onProgress);
    expect(requestMock).not.toHaveBeenCalled();
    expect(downloadMock.mock.calls[0]?.[1]).toMatchObject({ onProgress });
    expect(transportOk).toBe(true);
    expect(response).toMatchObject({ size: 7, body: '', download: saved });
    expect(response.download).not.toHaveProperty('scriptsSkipped');
  });

  it('leaves the time the save dialog was open out of the response time', async () => {
    downloadMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        status: 200,
        statusText: '',
        headers: {},
        data: '',
        download: { ...saved, pausedMs: 50 },
      };
    });
    expect((await run({}, vi.fn())).response.time).toBeLessThan(45);
  });

  it('runs no test script on a body that went to a file, and says so', async () => {
    const result = await run({ testScript }, vi.fn());
    expect(result.scriptResult?.test).toBeUndefined();
    expect(result.response.download?.scriptsSkipped).toBe(true);
  });

  it('runs the test script when the response is shown instead', async () => {
    downloadMock.mockResolvedValue({ status: 404, statusText: '', headers: {}, data: 'gone' });
    const result = await run({ testScript }, vi.fn());
    expect(result.scriptResult?.test?.tests).toMatchObject([{ name: 'ok', passed: false }]);
  });
});
