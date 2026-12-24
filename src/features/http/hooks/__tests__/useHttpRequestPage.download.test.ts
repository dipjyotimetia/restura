import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useUiStore } from '@/store/useUiStore';

type Listener = (progress: Record<string, unknown>) => void;
const electron = vi.hoisted(() => ({
  request: vi.fn(),
  download: vi.fn(),
  listener: undefined as Listener | undefined,
}));
const toast = vi.hoisted(() => ({
  dismiss: vi.fn(),
  loading: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
}));

vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isElectron: () => true,
  getElectronAPI: () => ({
    http: {
      request: electron.request,
      download: electron.download,
      cancel: vi.fn(async () => ({ ok: true })),
      onDownloadProgress: (callback: Listener) => {
        electron.listener = callback;
        return () => undefined;
      },
    },
  }),
}));
vi.mock('@/components/shared/AriaLiveAnnouncer', () => ({
  useRequestAnnouncements: () => ({
    announceRequestComplete: vi.fn(),
    announceRequestFailed: vi.fn(),
  }),
}));

import { useHttpRequestPage } from '../useHttpRequestPage';

const inFlight = () => useUiStore.getState().inFlightByTab.tab1;

describe('useHttpRequestPage — Send and download', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useHistoryStore.setState({ history: [] });
    useConsoleStore.setState({ entries: [] });
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab1',
          isDirty: false,
          request: {
            id: 'req-1',
            name: 'Export',
            type: 'http',
            method: 'GET',
            url: 'https://example.com/export',
            headers: [],
            params: [],
            body: { type: 'none' },
            auth: { type: 'none' },
          },
        },
      ],
      activeTabId: 'tab1',
      isLoading: false,
    });
  });

  it('shows progress, then the outcome, and keeps the path out of history and the console', async () => {
    const seen: unknown[] = [];
    electron.download.mockImplementation(async ({ requestId }: { requestId: string }) => {
      electron.listener?.({ requestId, phase: 'choosing', received: 0 });
      seen.push(inFlight()?.download);
      electron.listener?.({ requestId, phase: 'saving', received: 9, total: 10 });
      seen.push(inFlight()?.download);
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        data: '',
        size: 10,
        download: {
          state: 'saved',
          requestId,
          path: '/home/me/export.csv',
          fileName: 'export.csv',
          pausedMs: 0,
        },
      };
    });
    const { result } = renderHook(() => useHttpRequestPage());
    await act(async () => {
      await result.current.handlers.downloadRequest();
    });

    expect(electron.request).not.toHaveBeenCalled();
    expect(seen).toEqual([
      { phase: 'choosing', received: 0 },
      { phase: 'saving', received: 9, total: 10 },
    ]);
    expect(toast.dismiss).toHaveBeenCalledWith('request');
    expect(inFlight()).toBeUndefined();
    const response = useRequestStore.getState().tabs[0]?.response;
    expect(response?.download).toMatchObject({ state: 'saved', path: '/home/me/export.csv' });

    const [entry] = useHistoryStore.getState().history;
    const [logged] = useConsoleStore.getState().entries;
    for (const kept of [entry?.response, logged?.response]) {
      expect(kept?.bodyNotice).toBe('Saved to a file: export.csv (10 Bytes).');
      expect(JSON.stringify(kept)).not.toContain('/home/me');
    }
  });

  it('sends the ordinary way with Send', async () => {
    electron.request.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, data: 'x' });
    const { result } = renderHook(() => useHttpRequestPage());
    await act(async () => {
      await result.current.handlers.sendRequest();
    });
    expect(electron.download).not.toHaveBeenCalled();
    expect(electron.request).toHaveBeenCalledOnce();
  });
});
