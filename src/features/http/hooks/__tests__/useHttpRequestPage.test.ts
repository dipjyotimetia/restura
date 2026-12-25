import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as requestExecutorModule from '@/features/http/lib/requestExecutor';
import type * as platformModule from '@/lib/shared/platform';
import type { HttpRequest } from '@/types';

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof platformModule>()),
  isElectron: () => false,
}));

const announceRequestComplete = vi.hoisted(() => vi.fn());
const announceRequestFailed = vi.hoisted(() => vi.fn());
vi.mock('@/components/shared/AriaLiveAnnouncer', () => ({
  useRequestAnnouncements: () => ({
    announceRequestSent: vi.fn(),
    announceRequestComplete,
    announceRequestFailed,
  }),
}));

// The web interactive Send converged on the shared executor, which posts the
// spec to the Worker `/api/proxy` via `axios.post` (see lib/shared/transport).
// Mock that wire shape: the Worker responds with a ProxyJsonResponse envelope.
vi.mock('axios', () => {
  const post = vi.fn().mockResolvedValue({
    data: { status: 200, statusText: 'OK', headers: {}, data: { ok: true } },
  });
  const mockAxios = Object.assign(vi.fn(), { post });
  return { default: mockAxios, isAxiosError: () => false };
});

describe('useHttpRequestPage — resolved URL persistence', () => {
  beforeEach(() => vi.resetModules());

  it('persists the resolved URL (not the raw {{var}} template) to history and console', async () => {
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const { useRequestStore } = await import('@/store/useRequestStore');
    const { useHistoryStore } = await import('@/store/useHistoryStore');
    const { useConsoleStore } = await import('@/store/useConsoleStore');

    useEnvironmentStore.setState({
      environments: [
        {
          id: 'env1',
          name: 'Env',
          variables: [{ id: 'v1', key: 'baseUrl', value: 'https://example.com', enabled: true }],
        },
      ],
      activeEnvironmentId: 'env1',
    });

    const httpRequest = {
      id: 'req-1',
      name: 'Templated request',
      type: 'http' as const,
      method: 'GET' as const,
      url: '{{baseUrl}}/anything',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };

    useRequestStore.setState({
      tabs: [{ id: 'tab1', request: httpRequest, isDirty: false }],
      activeTabId: 'tab1',
      isLoading: false,
    });
    useHistoryStore.setState({ history: [] });
    useConsoleStore.setState({ entries: [] });

    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());

    await act(async () => {
      await result.current.handlers.sendRequest();
    });

    // The resolved URL is recorded for display/copy…
    const lastHistoryEntry = useHistoryStore.getState().history[0];
    expect(lastHistoryEntry?.resolvedUrl).toBe('https://example.com/anything');
    const lastConsoleEntry = useConsoleStore.getState().entries[0];
    expect(lastConsoleEntry?.resolvedUrl).toBe('https://example.com/anything');

    // …but request.url keeps the original template so reopening/replaying
    // this entry still targets whichever environment is active.
    expect((lastHistoryEntry?.request as HttpRequest | undefined)?.url).toBe(
      '{{baseUrl}}/anything'
    );
    expect(lastConsoleEntry?.request.url).toBe('{{baseUrl}}/anything');
  });

  describe('records the URL that was sent', () => {
    async function sendWith(url: string) {
      const { useCollectionStore } = await import('@/store/useCollectionStore');
      const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
      const { useRequestStore } = await import('@/store/useRequestStore');
      const { useHistoryStore } = await import('@/store/useHistoryStore');
      const { useConsoleStore } = await import('@/store/useConsoleStore');
      const axios = (await import('axios')).default as unknown as {
        post: ReturnType<typeof vi.fn>;
      };
      axios.post.mockClear();

      useEnvironmentStore.setState({
        environments: [
          {
            id: 'env1',
            name: 'Env',
            variables: [{ id: 'v1', key: 'base', value: 'https://env.example.com', enabled: true }],
          },
        ],
        activeEnvironmentId: 'env1',
      });
      const httpRequest = {
        id: 'req-1',
        name: 'r',
        type: 'http' as const,
        method: 'GET' as const,
        url,
        headers: [],
        params: [],
        body: { type: 'none' as const },
        auth: { type: 'none' as const },
      };
      useCollectionStore.setState({
        collections: [
          {
            id: 'c1',
            name: 'c',
            items: [{ id: 'req-1', name: 'r', type: 'request', request: httpRequest }],
            variables: [
              { id: 'cv', key: 'base', value: 'https://collection.example.com', enabled: true },
            ],
          },
        ],
      } as never);
      useRequestStore.setState({
        tabs: [{ id: 'tab1', request: httpRequest, isDirty: false, savedRequestId: 'req-1' }],
        activeTabId: 'tab1',
        isLoading: false,
      } as never);
      useHistoryStore.setState({ history: [] });
      useConsoleStore.setState({ entries: [] });

      const { useHttpRequestPage } = await import('../useHttpRequestPage');
      const { result } = renderHook(() => useHttpRequestPage());
      await act(async () => {
        await result.current.handlers.sendRequest();
      });
      const wire = (axios.post.mock.calls[0]?.[1] as { url: string }).url;
      return {
        wire,
        history: useHistoryStore.getState().history[0]?.resolvedUrl,
        console: useConsoleStore.getState().entries[0]?.resolvedUrl,
      };
    }

    it('for a padded token whose key is in both the environment and the collection', async () => {
      const { wire, history, console } = await sendWith('{{ base }}/x');
      expect(wire).toBe('https://collection.example.com/x');
      expect(history).toBe(wire);
      expect(console).toBe(wire);
    });

    it('for a dynamic in the URL, recording the generated value', async () => {
      const { wire, history, console } = await sendWith('{{base}}/{{$randomUUID}}');
      expect(wire).toMatch(/^https:\/\/collection\.example\.com\/[0-9a-f-]{36}$/);
      expect(history).toBe(wire);
      expect(console).toBe(wire);
    });
  });

  it('persists the resolved URL on a failed send too', async () => {
    vi.doMock('axios', () => {
      const post = vi.fn().mockRejectedValue(new Error('Network Error'));
      const mockAxios = Object.assign(vi.fn().mockRejectedValue(new Error('Network Error')), {
        post,
      });
      return { default: mockAxios, isAxiosError: () => false };
    });

    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const { useRequestStore } = await import('@/store/useRequestStore');
    const { useHistoryStore } = await import('@/store/useHistoryStore');
    const { useConsoleStore } = await import('@/store/useConsoleStore');

    useEnvironmentStore.setState({
      environments: [
        {
          id: 'env1',
          name: 'Env',
          variables: [{ id: 'v1', key: 'baseUrl', value: 'https://example.com', enabled: true }],
        },
      ],
      activeEnvironmentId: 'env1',
    });

    const httpRequest = {
      id: 'req-2',
      name: 'Templated request',
      type: 'http' as const,
      method: 'GET' as const,
      url: '{{baseUrl}}/anything',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };

    useRequestStore.setState({
      tabs: [{ id: 'tab1', request: httpRequest, isDirty: false }],
      activeTabId: 'tab1',
      isLoading: false,
    });
    useHistoryStore.setState({ history: [] });
    useConsoleStore.setState({ entries: [] });

    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());

    await act(async () => {
      await result.current.handlers.sendRequest();
    });

    // The resolved URL is recorded for display/copy…
    const lastHistoryEntry = useHistoryStore.getState().history[0];
    expect(lastHistoryEntry?.resolvedUrl).toBe('https://example.com/anything');
    const lastConsoleEntry = useConsoleStore.getState().entries[0];
    expect(lastConsoleEntry?.resolvedUrl).toBe('https://example.com/anything');

    // …but request.url keeps the original template so reopening/replaying
    // this entry still targets whichever environment is active.
    expect((lastHistoryEntry?.request as HttpRequest | undefined)?.url).toBe(
      '{{baseUrl}}/anything'
    );
    expect(lastConsoleEntry?.request.url).toBe('{{baseUrl}}/anything');
  });

  it('web send goes through the Worker proxy, never direct browser HTTP (shared-executor convergence)', async () => {
    const axios = (await import('axios')).default as unknown as {
      (...args: unknown[]): unknown;
      post: ReturnType<typeof vi.fn>;
    };
    axios.post.mockClear();

    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const { useRequestStore } = await import('@/store/useRequestStore');

    useEnvironmentStore.setState({
      environments: [
        {
          id: 'env1',
          name: 'Env',
          variables: [{ id: 'v1', key: 'baseUrl', value: 'https://example.com', enabled: true }],
        },
      ],
      activeEnvironmentId: 'env1',
    });

    const httpRequest = {
      id: 'req-proxy',
      name: 'Proxy-routed request',
      type: 'http' as const,
      method: 'GET' as const,
      url: '{{baseUrl}}/anything',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };

    useRequestStore.setState({
      tabs: [{ id: 'tab1', request: httpRequest, isDirty: false }],
      activeTabId: 'tab1',
      isLoading: false,
    });

    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());

    await act(async () => {
      await result.current.handlers.sendRequest();
    });

    // Regression guard: the web interactive Send used to issue a direct
    // browser request to the upstream (dropping sign-at-wire auth, structured
    // bodies, redirect policy, and URL validation). It must POST the spec to
    // the Worker `/api/proxy` like every other execution path.
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [proxyUrl, spec] = axios.post.mock.calls[0]!;
    expect(String(proxyUrl)).toContain('/api/proxy');
    expect(spec).toMatchObject({ method: 'GET', url: 'https://example.com/anything' });
  });

  it('starts a settings override from the basics, not from the global proxy', async () => {
    const { useRequestStore } = await import('@/store/useRequestStore');
    const { useSettingsStore } = await import('@/store/useSettingsStore');
    const { settings } = useSettingsStore.getState();
    const proxy = { enabled: true, type: 'http' as const, host: 'proxy.corp', port: 8080 };
    useSettingsStore.setState({
      settings: { ...settings, defaultTimeout: 1234, proxy, minTlsVersion: 'TLSv1.3' },
    });
    const request = {
      id: 'req-override',
      name: 'R',
      type: 'http' as const,
      method: 'GET' as const,
      url: 'https://example.com',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    useRequestStore.setState({
      tabs: [{ id: 'tab1', request, isDirty: false }],
      activeTabId: 'tab1',
      isLoading: false,
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    act(() => result.current.handlers.toggleSettingsOverride(true));
    const saved = () => useRequestStore.getState().tabs[0]?.request as HttpRequest;
    expect(saved().settings).toEqual({
      timeout: 1234,
      followRedirects: settings.followRedirects,
      maxRedirects: settings.maxRedirects,
      verifySsl: settings.verifySsl,
    });
    act(() => result.current.handlers.changeProxyOverride(true));
    expect(saved().settings?.proxy).toMatchObject({ host: 'proxy.corp', port: 8080 });
  });

  it('reopening a console entry still replays the template, not the resolved URL', async () => {
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const { useRequestStore } = await import('@/store/useRequestStore');
    const { useHistoryStore } = await import('@/store/useHistoryStore');
    const { useConsoleStore } = await import('@/store/useConsoleStore');
    const { entryToHttpRequest } = await import('@/store/useConsoleStore');

    useEnvironmentStore.setState({
      environments: [
        {
          id: 'env1',
          name: 'Env',
          variables: [{ id: 'v1', key: 'baseUrl', value: 'https://example.com', enabled: true }],
        },
      ],
      activeEnvironmentId: 'env1',
    });

    const httpRequest = {
      id: 'req-3',
      name: 'Templated request',
      type: 'http' as const,
      method: 'GET' as const,
      url: '{{baseUrl}}/anything',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };

    useRequestStore.setState({
      tabs: [{ id: 'tab1', request: httpRequest, isDirty: false }],
      activeTabId: 'tab1',
      isLoading: false,
    });
    useHistoryStore.setState({ history: [] });
    useConsoleStore.setState({ entries: [] });

    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());

    await act(async () => {
      await result.current.handlers.sendRequest();
    });

    // A console is irreversible evidence: its safe native draft uses the
    // resolved wire URL, not a re-evaluable variable template.
    const lastConsoleEntry = useConsoleStore.getState().entries[0];
    expect(lastConsoleEntry).toBeDefined();
    const replayed = entryToHttpRequest(lastConsoleEntry!);
    expect(replayed).not.toBeNull();
    expect(replayed?.url).toBe('https://example.com/anything');
  });

  it('writes a delayed response and script result only to the tab that sent the request', async () => {
    let resolveExecution:
      | ((value: requestExecutorModule.RequestExecutionResult) => void)
      | undefined;
    const execution = new Promise<requestExecutorModule.RequestExecutionResult>((resolve) => {
      resolveExecution = resolve;
    });
    vi.doMock('@/features/http/lib/requestExecutor', async (importOriginal) => ({
      ...(await importOriginal<typeof requestExecutorModule>()),
      executeRequest: vi.fn(() => execution),
    }));

    const { useRequestStore } = await import('@/store/useRequestStore');
    const originRequest = {
      id: 'req-origin',
      name: 'Origin',
      type: 'http' as const,
      method: 'GET' as const,
      url: 'https://origin.example',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    const otherRequest = { ...originRequest, id: 'req-other', name: 'Other' };
    useRequestStore.setState({
      tabs: [
        { id: 'tab-origin', request: originRequest, isDirty: false },
        { id: 'tab-other', request: otherRequest, isDirty: false },
      ],
      activeTabId: 'tab-origin',
      isLoading: false,
    });

    const response = {
      id: 'resp-origin',
      requestId: originRequest.id,
      status: 200,
      statusText: 'OK',
      headers: {},
      body: 'origin response',
      size: 15,
      time: 10,
      timestamp: Date.now(),
    };
    const scriptResult = {
      preRequest: {
        success: true,
        logs: [],
        errors: [],
        variables: { destination: 'origin' },
      },
    };

    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    let sendPromise: Promise<void> | undefined;
    act(() => {
      sendPromise = result.current.handlers.sendRequest();
      useRequestStore.getState().switchTab('tab-other');
    });
    await act(async () => {
      resolveExecution?.({
        response,
        transportOk: true,
        sentUrl: 'https://example.com',
        sentHeaders: {},
        scriptResult,
      });
      await sendPromise;
    });

    const state = useRequestStore.getState();
    expect(state.activeTabId).toBe('tab-other');
    expect(state.tabs.find((tab) => tab.id === 'tab-origin')?.response).toEqual(response);
    expect(state.tabs.find((tab) => tab.id === 'tab-origin')?.scriptResult).toEqual(scriptResult);
    expect(state.tabs.find((tab) => tab.id === 'tab-other')?.response).toBeUndefined();
    expect(state.tabs.find((tab) => tab.id === 'tab-other')?.scriptResult).toBeUndefined();
  });

  it('ignores a second send fired before re-render, and keeps loading until the first settles', async () => {
    let resolveExecution:
      | ((value: requestExecutorModule.RequestExecutionResult) => void)
      | undefined;
    const executeRequest = vi.fn(
      () =>
        new Promise<requestExecutorModule.RequestExecutionResult>((resolve) => {
          resolveExecution = resolve;
        })
    );
    vi.doMock('@/features/http/lib/requestExecutor', async (importOriginal) => ({
      ...(await importOriginal<typeof requestExecutorModule>()),
      executeRequest,
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    const request = {
      id: 'req-1',
      name: 'One',
      type: 'http' as const,
      method: 'GET' as const,
      url: 'https://one.example',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    useRequestStore.setState({
      tabs: [{ id: 'tab-1', request, isDirty: false }],
      activeTabId: 'tab-1',
      isLoading: false,
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    let first: Promise<void> | undefined;
    let second: Promise<void> | undefined;
    act(() => {
      // Same render closure: `isLoading` is still false for both calls.
      first = result.current.handlers.sendRequest();
      second = result.current.handlers.sendRequest();
    });
    await act(async () => {
      await second;
    });
    await vi.waitFor(() => expect(executeRequest).toHaveBeenCalledTimes(1));
    expect(useRequestStore.getState().isLoading).toBe(true);
    await act(async () => {
      resolveExecution?.({
        response: {
          id: 'r',
          requestId: 'req-1',
          status: 200,
          statusText: 'OK',
          headers: {},
          body: '',
          size: 0,
          time: 1,
          timestamp: Date.now(),
        },
        transportOk: true,
        sentUrl: 'https://one.example',
        sentHeaders: {},
      });
      await first;
    });
    expect(useRequestStore.getState().isLoading).toBe(false);
  });

  it('tracks loading per tab: another tab can send, and Cancel aborts only the visible tab', async () => {
    const signals: AbortSignal[] = [];
    const executeRequest = vi.fn(
      (opts: { signal?: AbortSignal }) =>
        new Promise<requestExecutorModule.RequestExecutionResult>((_resolve, reject) => {
          if (opts.signal) signals.push(opts.signal);
          opts.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    vi.doMock('@/features/http/lib/requestExecutor', async (importOriginal) => ({
      ...(await importOriginal<typeof requestExecutorModule>()),
      executeRequest,
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    const base = {
      name: 'r',
      type: 'http' as const,
      method: 'GET' as const,
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-a',
          request: { ...base, id: 'req-a', url: 'https://a.example' },
          isDirty: false,
        },
        {
          id: 'tab-b',
          request: { ...base, id: 'req-b', url: 'https://b.example' },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-a',
      isLoading: false,
      loadingTabIds: [],
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());

    let sendA: Promise<void> | undefined;
    act(() => {
      sendA = result.current.handlers.sendRequest();
    });
    await vi.waitFor(() => expect(executeRequest).toHaveBeenCalledTimes(1));
    expect(result.current.isLoading).toBe(true);

    act(() => useRequestStore.getState().switchTab('tab-b'));
    // Tab B is idle while A is in flight…
    expect(result.current.isLoading).toBe(false);
    // …and can send meanwhile.
    let sendB: Promise<void> | undefined;
    act(() => {
      sendB = result.current.handlers.sendRequest();
    });
    await vi.waitFor(() => expect(executeRequest).toHaveBeenCalledTimes(2));
    expect(result.current.isLoading).toBe(true);

    // Cancel on B aborts B's request only.
    await act(async () => {
      result.current.handlers.cancelRequest();
      await sendB;
    });
    expect(signals[1]?.aborted).toBe(true);
    expect(signals[0]?.aborted).toBe(false);
    expect(useRequestStore.getState().loadingTabIds).toEqual(['tab-a']);
    expect(result.current.isLoading).toBe(false);

    act(() => useRequestStore.getState().switchTab('tab-a'));
    expect(result.current.isLoading).toBe(true);
    await act(async () => {
      result.current.handlers.cancelRequest();
      await sendA;
    });
    expect(signals[0]?.aborted).toBe(true);
    expect(useRequestStore.getState().loadingTabIds).toEqual([]);
    // Each cancel marks its tab so the pane can say "Cancelled after …".
    const { useCancelledSendStore } = await import('@/components/shared/lib/cancelledSends');
    const marks = useCancelledSendStore.getState().byTab;
    expect(Object.keys(marks).sort()).toEqual(['tab-a', 'tab-b']);
    expect(marks['tab-a']?.elapsedMs).toEqual(expect.any(Number));
    expect(marks['tab-a']?.responseId).toBeUndefined();
  });

  it("aborts a tab's in-flight send when the tab is closed (H-15)", async () => {
    const signals: AbortSignal[] = [];
    const executeRequest = vi.fn(
      (opts: { signal?: AbortSignal }) =>
        new Promise<requestExecutorModule.RequestExecutionResult>((_resolve, reject) => {
          if (opts.signal) signals.push(opts.signal);
          opts.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    vi.doMock('@/features/http/lib/requestExecutor', async (importOriginal) => ({
      ...(await importOriginal<typeof requestExecutorModule>()),
      executeRequest,
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    const base = {
      name: 'r',
      type: 'http' as const,
      method: 'GET' as const,
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-a',
          request: { ...base, id: 'req-a', url: 'https://a.example' },
          isDirty: false,
        },
        {
          id: 'tab-b',
          request: { ...base, id: 'req-b', url: 'https://b.example' },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-a',
      isLoading: false,
      loadingTabIds: [],
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());

    let send: Promise<void> | undefined;
    act(() => {
      send = result.current.handlers.sendRequest();
    });
    await vi.waitFor(() => expect(executeRequest).toHaveBeenCalledTimes(1));

    await act(async () => {
      useRequestStore.getState().closeTab('tab-a');
      await send;
    });

    expect(signals[0]?.aborted).toBe(true);
  });

  it("aborts a closed tab's send while no HTTP builder is mounted", async () => {
    const signals: AbortSignal[] = [];
    const executeRequest = vi.fn(
      (opts: { signal?: AbortSignal }) =>
        new Promise<requestExecutorModule.RequestExecutionResult>((_resolve, reject) => {
          if (opts.signal) signals.push(opts.signal);
          opts.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    vi.doMock('@/features/http/lib/requestExecutor', async (importOriginal) => ({
      ...(await importOriginal<typeof requestExecutorModule>()),
      executeRequest,
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    const base = {
      name: 'r',
      type: 'http' as const,
      method: 'GET' as const,
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-a',
          request: { ...base, id: 'req-a', url: 'https://a.example' },
          isDirty: false,
        },
        {
          id: 'tab-b',
          request: { ...base, id: 'req-b', url: 'https://b.example' },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-a',
      isLoading: false,
      loadingTabIds: [],
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result, unmount } = renderHook(() => useHttpRequestPage());

    let send: Promise<void> | undefined;
    act(() => {
      send = result.current.handlers.sendRequest();
    });
    await vi.waitFor(() => expect(executeRequest).toHaveBeenCalledTimes(1));

    // Switching to another protocol's tab unmounts the HTTP builder.
    unmount();
    await act(async () => {
      useRequestStore.getState().closeTab('tab-a');
      await send;
    });

    expect(signals[0]?.aborted).toBe(true);
  });

  it('applies the pre-request outcome carried by a send that failed before the wire (H-8)', async () => {
    const error = new Error('Invalid URL: nope');
    Object.defineProperty(error, Symbol.for('restura.failedSendScriptOutcome'), {
      value: {
        scriptResult: {
          preRequest: { logs: [{ level: 'log', message: 'ran' }], tests: [], variables: {} },
        },
      },
    });
    vi.doMock('@/features/http/lib/requestExecutor', async (importOriginal) => ({
      ...(await importOriginal<typeof requestExecutorModule>()),
      executeRequest: vi.fn(() => Promise.reject(error)),
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-h8',
          request: {
            id: 'req-h8',
            name: 'r',
            type: 'http' as const,
            method: 'GET' as const,
            url: 'https://a.example',
            headers: [],
            params: [],
            body: { type: 'none' as const },
            auth: { type: 'none' as const },
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-h8',
      isLoading: false,
      loadingTabIds: [],
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());

    await act(async () => {
      await result.current.handlers.sendRequest();
    });

    const tab = useRequestStore.getState().tabs[0];
    expect(tab?.scriptResult?.preRequest).toBeDefined();
    expect(tab?.response?.body).toBe('Invalid URL: nope');
  });

  it('writes a delayed thrown error only to the tab that sent the request', async () => {
    let rejectExecution: ((reason: Error) => void) | undefined;
    const execution = new Promise<requestExecutorModule.RequestExecutionResult>(
      (_resolve, reject) => {
        rejectExecution = reject;
      }
    );
    vi.doMock('@/features/http/lib/requestExecutor', async (importOriginal) => ({
      ...(await importOriginal<typeof requestExecutorModule>()),
      executeRequest: vi.fn(() => execution),
    }));

    const { useRequestStore } = await import('@/store/useRequestStore');
    const originRequest = {
      id: 'req-error-origin',
      name: 'Error origin',
      type: 'http' as const,
      method: 'GET' as const,
      url: 'https://origin.example',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    const otherRequest = { ...originRequest, id: 'req-error-other', name: 'Other' };
    useRequestStore.setState({
      tabs: [
        { id: 'tab-error-origin', request: originRequest, isDirty: false },
        { id: 'tab-error-other', request: otherRequest, isDirty: false },
      ],
      activeTabId: 'tab-error-origin',
      isLoading: false,
    });

    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    let sendPromise: Promise<void> | undefined;
    act(() => {
      sendPromise = result.current.handlers.sendRequest();
      useRequestStore.getState().switchTab('tab-error-other');
    });
    await act(async () => {
      rejectExecution?.(new Error('delayed failure'));
      await sendPromise;
    });

    const state = useRequestStore.getState();
    expect(state.activeTabId).toBe('tab-error-other');
    expect(state.tabs.find((tab) => tab.id === 'tab-error-origin')?.response).toMatchObject({
      requestId: 'req-error-origin',
      status: 0,
      body: 'delayed failure',
    });
    expect(state.tabs.find((tab) => tab.id === 'tab-error-other')?.response).toBeUndefined();
  });
});

describe('useHttpRequestPage — screen-reader announcements', () => {
  beforeEach(() => {
    // Earlier tests leave `vi.doMock` overrides behind (they survive resetModules).
    vi.doUnmock('@/features/http/lib/requestExecutor');
    vi.doMock('axios', () => {
      const post = vi.fn().mockResolvedValue({
        data: { status: 200, statusText: 'OK', headers: {}, data: { ok: true } },
      });
      return { default: Object.assign(vi.fn(), { post }), isAxiosError: () => false };
    });
    vi.resetModules();
    announceRequestComplete.mockClear();
    announceRequestFailed.mockClear();
  });

  const send = async (url: string) => {
    const { useRequestStore } = await import('@/store/useRequestStore');
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-a11y',
          request: {
            id: 'req-a11y',
            name: 'A11y',
            type: 'http' as const,
            method: 'GET' as const,
            url,
            headers: [],
            params: [],
            body: { type: 'none' as const },
            auth: { type: 'none' as const },
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-a11y',
      isLoading: false,
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    await act(async () => {
      await result.current.handlers.sendRequest();
    });
  };

  it('announces a completed response with its status and time', async () => {
    await send('https://example.com/ok');
    expect(announceRequestComplete).toHaveBeenCalledTimes(1);
    expect(announceRequestComplete).toHaveBeenCalledWith(200, expect.any(Number));
  });

  it('announces a transport failure by its classified title, not as a completed response', async () => {
    const axios = (await import('axios')).default as unknown as {
      post: ReturnType<typeof vi.fn>;
    };
    axios.post.mockRejectedValueOnce(new Error('Network Error'));
    await send('https://example.com/down');
    expect(announceRequestComplete).not.toHaveBeenCalled();
    expect(announceRequestFailed).toHaveBeenCalledExactlyOnceWith(
      'Couldn’t reach the Restura proxy'
    );
  });

  it('announces a send that fails before the wire (URL validation)', async () => {
    await send('not a url at all');
    expect(announceRequestFailed).toHaveBeenCalledTimes(1);
  });
});

describe('useHttpRequestPage — paste cURL', () => {
  beforeEach(() => vi.resetModules());

  const setUp = async (settings?: Record<string, unknown>) => {
    const { useRequestStore } = await import('@/store/useRequestStore');
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab1',
          isDirty: false,
          request: {
            id: 'req-1',
            name: 'Existing',
            type: 'http',
            method: 'GET',
            url: 'https://old.dev',
            headers: [],
            params: [],
            body: { type: 'none' },
            auth: { type: 'none' },
            ...(settings ? { settings: settings as never } : {}),
          },
        },
      ],
      activeTabId: 'tab1',
      isLoading: false,
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    const current = () =>
      useRequestStore.getState().tabs[0]?.request as { url: string; settings?: unknown };
    return { result, current };
  };

  it('keeps the request\u2019s own settings when the command sets none', async () => {
    const mine = { timeout: 60_000, followRedirects: true, maxRedirects: 3, verifySsl: true };
    const { result, current } = await setUp(mine);
    act(() => {
      expect(result.current.handlers.importCurl("curl -X POST 'https://new.dev/x'")).toBe(true);
    });
    expect(current().url).toBe('https://new.dev/x');
    expect(current().settings).toEqual(mine);
  });

  it('applies only the settings the command’s flags set', async () => {
    const mine = { timeout: 60_000, followRedirects: false, maxRedirects: 3, verifySsl: true };
    const { result, current } = await setUp(mine);
    act(() => {
      expect(result.current.handlers.importCurl("curl -L 'https://new.dev'")).toBe(true);
    });
    expect(current().settings).toEqual({ ...mine, followRedirects: true });
  });

  it('builds complete settings from the effective ones when the request had none', async () => {
    const { result, current } = await setUp();
    act(() => {
      expect(result.current.handlers.importCurl("curl -k 'https://new.dev'")).toBe(true);
    });
    const settings = current().settings as Record<string, unknown>;
    expect(settings.verifySsl).toBe(false);
    expect(Object.keys(settings).sort()).toEqual([
      'followRedirects',
      'maxRedirects',
      'timeout',
      'verifySsl',
    ]);
  });
});

describe('useHttpRequestPage — clearing a settings override key', () => {
  beforeEach(() => vi.resetModules());

  it('clears caCert / httpVersion while keeping every other setting', async () => {
    const { useRequestStore } = await import('@/store/useRequestStore');
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab1',
          isDirty: false,
          request: {
            id: 'req-1',
            name: 'Existing',
            type: 'http',
            method: 'GET',
            url: 'https://old.dev',
            headers: [],
            params: [],
            body: { type: 'none' },
            auth: { type: 'none' },
            settings: {
              timeout: 60_000,
              followRedirects: true,
              maxRedirects: 3,
              verifySsl: true,
              caCert: { pem: 'PEM' },
              httpVersion: 'http2',
            },
          },
        },
      ],
      activeTabId: 'tab1',
      isLoading: false,
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    const settings = () => {
      const request = useRequestStore.getState().tabs[0]?.request;
      return request?.type === 'http' ? request.settings : undefined;
    };

    act(() => result.current.handlers.changeSettings({ caCert: undefined }));
    expect(settings()?.caCert).toBeUndefined();
    expect(settings()?.httpVersion).toBe('http2');

    act(() => result.current.handlers.changeSettings({ httpVersion: undefined }));
    expect(settings()).toEqual({
      timeout: 60_000,
      followRedirects: true,
      maxRedirects: 3,
      verifySsl: true,
    });
  });
});

describe('useHttpRequestPage — cURL import Undo', () => {
  beforeEach(() => vi.resetModules());

  it('restores the tab the command was imported into, even after switching tabs', async () => {
    const toastSuccess = vi.fn();
    vi.doMock('sonner', () => ({
      toast: Object.assign(vi.fn(), {
        success: toastSuccess,
        error: vi.fn(),
        info: vi.fn(),
        loading: vi.fn(),
        dismiss: vi.fn(),
        warning: vi.fn(),
      }),
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    const httpTab = (tabId: string, url: string) => ({
      id: tabId,
      isDirty: false,
      request: {
        id: `req-${tabId}`,
        name: tabId,
        type: 'http' as const,
        method: 'GET' as const,
        url,
        headers: [],
        params: [],
        body: { type: 'none' as const },
        auth: { type: 'none' as const },
      },
    });
    useRequestStore.setState({
      tabs: [httpTab('tab1', 'https://one.dev'), httpTab('tab2', 'https://two.dev')],
      activeTabId: 'tab1',
      isLoading: false,
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    const url = (id: string) =>
      (useRequestStore.getState().tabs.find((t) => t.id === id)?.request as { url: string }).url;

    act(() => {
      expect(result.current.handlers.importCurl("curl 'https://new.dev/x'")).toBe(true);
    });
    expect(url('tab1')).toBe('https://new.dev/x');
    type UndoToast = [string, { action: { label: string; onClick: () => void } }];
    const [, options] = toastSuccess.mock.calls.at(-1) as UndoToast;
    act(() => useRequestStore.getState().switchTab('tab2'));
    act(() => options.action.onClick());
    expect(url('tab1')).toBe('https://one.dev');
    expect(url('tab2')).toBe('https://two.dev');
  });
});

describe('useHttpRequestPage — removing a param / header', () => {
  beforeEach(() => vi.resetModules());

  it('offers Undo that puts the removed row back in place on the tab it came from', async () => {
    const toastSuccess = vi.fn();
    vi.doMock('sonner', () => ({
      toast: Object.assign(vi.fn(), {
        success: toastSuccess,
        error: vi.fn(),
        info: vi.fn(),
        loading: vi.fn(),
        dismiss: vi.fn(),
        warning: vi.fn(),
      }),
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    const headers = [
      { id: 'h1', key: 'Accept', value: 'a', enabled: true },
      { id: 'h2', key: 'X-Two', value: 'b', enabled: true },
    ];
    const params = [{ id: 'p1', key: 'q', value: '1', enabled: true }];
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab1',
          isDirty: false,
          request: {
            id: 'req-rows',
            name: 'Rows',
            type: 'http',
            method: 'GET',
            url: 'https://x.dev',
            headers,
            params,
            body: { type: 'none' },
            auth: { type: 'none' },
          },
        },
        {
          id: 'tab2',
          isDirty: false,
          request: {
            id: 'req-other',
            name: 'Other',
            type: 'http',
            method: 'GET',
            url: 'https://y.dev',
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
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    const req = (id: string) =>
      useRequestStore.getState().tabs.find((t) => t.id === id)?.request as {
        headers: { id: string }[];
        params: { id: string }[];
      };
    type UndoToast = [string, { action: { label: string; onClick: () => void } }];

    act(() => result.current.handlers.removeHeader('h1'));
    expect(req('tab1').headers.map((h) => h.id)).toEqual(['h2']);
    const [message, options] = toastSuccess.mock.calls.at(-1) as UndoToast;
    expect(message).toMatch(/Accept/);
    expect(options.action.label).toBe('Undo');
    // Undo after switching tabs still restores on the originating tab.
    act(() => useRequestStore.getState().switchTab('tab2'));
    act(() => options.action.onClick());
    expect(req('tab1').headers.map((h) => h.id)).toEqual(['h1', 'h2']);
    expect(req('tab2').headers).toEqual([]);

    act(() => useRequestStore.getState().switchTab('tab1'));
    act(() => result.current.handlers.removeParam('p1'));
    expect(req('tab1').params).toEqual([]);
    const [, paramUndo] = toastSuccess.mock.calls.at(-1) as UndoToast;
    act(() => paramUndo.action.onClick());
    expect(req('tab1').params.map((p) => p.id)).toEqual(['p1']);
  });
});

describe('useHttpRequestPage — body type switch across binary', () => {
  beforeEach(() => vi.resetModules());

  it('keeps the text body when switching to binary and back, and offers Undo', async () => {
    const toastSuccess = vi.fn();
    vi.doMock('sonner', () => ({
      toast: Object.assign(vi.fn(), {
        success: toastSuccess,
        error: vi.fn(),
        info: vi.fn(),
        loading: vi.fn(),
        dismiss: vi.fn(),
        warning: vi.fn(),
      }),
    }));
    const { useRequestStore } = await import('@/store/useRequestStore');
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab1',
          isDirty: false,
          request: {
            id: 'req-body',
            name: 'Body',
            type: 'http',
            method: 'POST',
            url: 'https://x.dev',
            headers: [],
            params: [],
            body: { type: 'json', raw: '{"keep":true}' },
            auth: { type: 'none' },
          },
        },
      ],
      activeTabId: 'tab1',
      isLoading: false,
    });
    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    const body = () =>
      (useRequestStore.getState().tabs[0]?.request as { body: { type: string; raw?: string } })
        .body;
    type UndoToast = [string, { action: { label: string; onClick: () => void } }];

    act(() => result.current.handlers.changeBodyType('binary'));
    expect(body()).toMatchObject({ type: 'binary', raw: '' });
    // Clearing the text is announced with an Undo action.
    const [, first] = toastSuccess.mock.calls.at(-1) as UndoToast;
    expect(first.action.label).toBe('Undo');

    // Switching back restores the text.
    act(() => result.current.handlers.changeBodyType('json'));
    expect(body()).toMatchObject({ type: 'json', raw: '{"keep":true}' });

    act(() => result.current.handlers.changeBodyType('binary'));
    const [, again] = toastSuccess.mock.calls.at(-1) as UndoToast;
    act(() => again.action.onClick());
    expect(body()).toMatchObject({ type: 'json', raw: '{"keep":true}' });
  });
});
