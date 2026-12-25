import { handleSecret } from '@shared/secrets/secret-ref';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveInheritedAuthForSend } from '@/features/auth/lib/resolveInheritedAuthFor';
import { executeRequest } from '@/features/http/lib/requestExecutor';
import {
  buildActiveRequestVariableResolution,
  collectionScopedResolver,
} from '@/lib/shared/activeRequestScopes';
import { useLoadTestStore } from '@/store/useLoadTestStore';
import type { AuthConfig, Collection, HttpRequest } from '@/types';
import {
  clampLoadTestOptions,
  MAX_LOAD_CONCURRENCY,
  MAX_LOAD_ITERATIONS,
  runLoadTest,
} from '../loadTestRunner';

// The runner reuses the real send path + several stores. We only care about its
// orchestration (concurrency, abort, outcome classification, single summary),
// so stub the dependencies down to controllable shapes.
const { addEntry } = vi.hoisted(() => ({ addEntry: vi.fn() }));

vi.mock('@/features/http/lib/requestExecutor', () => ({ executeRequest: vi.fn() }));
vi.mock('@/store/useEnvironmentStore', () => ({
  useEnvironmentStore: {
    getState: () => ({ getActiveEnvironment: () => null, resolveVariables: (t: string) => t }),
  },
}));
vi.mock('@/store/useSettingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: {} }) },
}));
vi.mock('@/store/useConsoleStore', () => ({
  useConsoleStore: { getState: () => ({ addEntry }) },
  createProtocolConsoleEntry: (entry: unknown) => entry,
}));
// Folder/collection auth inheritance reads the collection store; stub it so the
// runner's inheritance application is controllable (default: nothing inherited).
vi.mock('@/features/auth/lib/resolveInheritedAuthFor', () => ({
  resolveInheritedAuthForSend: vi.fn(() => undefined),
}));
// Variable scopes an interactive send resolves (env chain, globals, collection,
// folders, SecretRef handles) — controllable per test.
vi.mock('@/lib/shared/activeRequestScopes', () => ({
  buildActiveRequestVariableResolution: vi.fn(() => ({
    values: {},
    environmentValues: { envOnly: 'e' },
    secretVariables: {},
    secretNames: [],
    sendSecretNames: [],
    collectionId: null,
    runtimeKey: 'none',
  })),
  collectionScopedResolver: vi.fn(() => (text: string) => text),
}));
const { activeCollection } = vi.hoisted(() => ({
  activeCollection: { current: undefined as Collection | undefined },
}));
const { updateRequestForTab, persistRefreshedInheritedAuth } = vi.hoisted(() => ({
  updateRequestForTab: vi.fn(),
  persistRefreshedInheritedAuth: vi.fn(),
}));
vi.mock('@/store/useRequestStore', () => ({
  useRequestStore: {
    getState: () => ({
      getActiveTab: () => ({ id: 'tab-1', savedRequestId: 'saved-1' }),
      updateRequestForTab,
    }),
  },
}));
// Same routing as the real persistRefreshedSendAuth, with the owner write spied.
vi.mock('@/features/auth/lib/persistInheritedAuth', () => ({
  persistRefreshedSendAuth: (
    request: { id: string; auth?: AuthConfig },
    inherited: boolean,
    refreshed: AuthConfig | undefined,
    saveOwn: (auth: AuthConfig) => void
  ) => {
    if (!refreshed) return;
    if (request.auth?.type === 'oauth2') saveOwn(refreshed);
    else if (inherited) persistRefreshedInheritedAuth(request.id, refreshed);
  },
}));
vi.mock('@/store/useCollectionStore', () => ({
  useCollectionStore: {
    getState: () => ({ getCollectionByItemId: () => activeCollection.current }),
  },
}));

const mockExec = vi.mocked(executeRequest);
const mockInherit = vi.mocked(resolveInheritedAuthForSend);
const mockResolution = vi.mocked(buildActiveRequestVariableResolution);

function req(): HttpRequest {
  return {
    id: 'r1',
    name: 'Load me',
    url: 'https://x.test/api',
    method: 'GET',
    auth: { type: 'none' },
  } as HttpRequest;
}
function ok(status = 200, time = 5) {
  return { response: { status, time } } as Awaited<ReturnType<typeof executeRequest>>;
}

beforeEach(() => {
  useLoadTestStore.setState({ runs: [] });
  updateRequestForTab.mockReset();
  persistRefreshedInheritedAuth.mockReset();
  mockExec.mockReset();
  addEntry.mockReset();
  mockInherit.mockReset();
  mockInherit.mockReturnValue(undefined);
  mockExec.mockResolvedValue(ok());
});

describe('runLoadTest', () => {
  it('refuses a Postman-guard-blocked request before any iteration (#1232)', async () => {
    mockInherit.mockImplementation(() => {
      throw new Error('not sent: Postman auth is "No Auth"');
    });
    const onProgress = vi.fn();
    await expect(
      runLoadTest(
        req(),
        { iterations: 5, concurrency: 2 },
        onProgress,
        new AbortController().signal
      )
    ).rejects.toThrow(/not sent: Postman auth/);
    expect(mockExec).not.toHaveBeenCalled();
    expect(onProgress).not.toHaveBeenCalled();
  });

  it('fires exactly `iterations` requests and reports completion', async () => {
    const onProgress = vi.fn();
    const final = await runLoadTest(
      req(),
      { iterations: 5, concurrency: 2 },
      onProgress,
      new AbortController().signal
    );

    expect(mockExec).toHaveBeenCalledTimes(5);
    expect(final.completed).toBe(5);
    expect(final.total).toBe(5);
    expect(final.done).toBe(true);
    expect(final.samples).toHaveLength(5);
  });

  it('clamps iterations and concurrency up to a minimum of 1', async () => {
    const final = await runLoadTest(
      req(),
      { iterations: 0, concurrency: 0 },
      vi.fn(),
      new AbortController().signal
    );
    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(final.total).toBe(1);
    expect(final.completed).toBe(1);
  });

  it('clamps iterations and concurrency down to the stated maximums', () => {
    expect(clampLoadTestOptions({ iterations: 250_000, concurrency: 9_999 })).toEqual({
      iterations: MAX_LOAD_ITERATIONS,
      concurrency: MAX_LOAD_CONCURRENCY,
    });
    expect(MAX_LOAD_ITERATIONS).toBe(100_000);
    expect(MAX_LOAD_CONCURRENCY).toBe(500);
    expect(clampLoadTestOptions({ iterations: Number.NaN, concurrency: 2.7 })).toEqual({
      iterations: 1,
      concurrency: 2,
    });
  });

  it('classifies 2xx/3xx as ok and everything else as not ok', async () => {
    mockExec
      .mockResolvedValueOnce(ok(200))
      .mockResolvedValueOnce(ok(302))
      .mockResolvedValueOnce(ok(404))
      .mockResolvedValueOnce(ok(500));

    const final = await runLoadTest(
      req(),
      { iterations: 4, concurrency: 1 },
      vi.fn(),
      new AbortController().signal
    );
    expect(final.samples.map((s) => s.ok)).toEqual([true, true, false, false]);
  });

  it('records a failed sample when a request throws', async () => {
    mockExec.mockRejectedValue(new Error('network down'));
    const final = await runLoadTest(
      req(),
      { iterations: 3, concurrency: 3 },
      vi.fn(),
      new AbortController().signal
    );

    expect(final.completed).toBe(3);
    expect(final.samples).toEqual([
      { timeMs: 0, status: 0, ok: false },
      { timeMs: 0, status: 0, ok: false },
      { timeMs: 0, status: 0, ok: false },
    ]);
  });

  it.each([
    ['desktop', { status: 0, body: 'Rate limit exceeded' }],
    ['web', { status: 429, body: 'Rate limit exceeded. Maximum 100 requests per minute.' }],
  ])(
    "sends again what Restura's own limit refused, and counts no error (%s)",
    async (_, refusal) => {
      vi.useFakeTimers();
      try {
        mockExec
          .mockResolvedValueOnce(ok())
          .mockResolvedValueOnce({ transportOk: false, response: refusal } as Awaited<
            ReturnType<typeof executeRequest>
          >);
        const onProgress = vi.fn();
        const running = runLoadTest(
          req(),
          { iterations: 3, concurrency: 1 },
          onProgress,
          new AbortController().signal
        );
        await vi.advanceTimersByTimeAsync(500);
        expect(mockExec).toHaveBeenCalledTimes(2);
        expect(onProgress.mock.lastCall?.[0]).toMatchObject({ completed: 1, throttled: true });
        await vi.advanceTimersByTimeAsync(600);
        const final = await running;
        expect(mockExec).toHaveBeenCalledTimes(4);
        expect(mockExec).toHaveBeenCalledWith(expect.objectContaining({ bulk: true }));
        expect(final.samples.map((s) => s.ok)).toEqual([true, true, true]);
        expect(final.throttled).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('Stop ends the wait for its own limit at once', async () => {
    mockExec.mockResolvedValue({
      transportOk: false,
      response: { status: 0, body: 'Rate limit exceeded' },
    } as Awaited<ReturnType<typeof executeRequest>>);
    const controller = new AbortController();
    const running = runLoadTest(
      req(),
      { iterations: 3, concurrency: 1 },
      (p) => p.throttled && controller.abort(),
      controller.signal
    );
    expect((await running).completed).toBe(0);
    expect(useLoadTestStore.getState().runs).toHaveLength(0);
  });

  it('records a finished run and a stopped one for the Runs panel', async () => {
    await runLoadTest(
      { ...req(), name: '' },
      { iterations: 2, concurrency: 9_999 },
      vi.fn(),
      new AbortController().signal
    );
    const controller = new AbortController();
    await runLoadTest(
      req(),
      { iterations: 5, concurrency: 1 },
      (p) => p.completed === 2 && controller.abort(),
      controller.signal
    );
    expect(useLoadTestStore.getState().runs).toEqual([
      expect.objectContaining({ requestName: 'Load me', iterations: 5, stopped: true }),
      expect.objectContaining({
        requestName: 'https://x.test/api',
        stopped: false,
        concurrency: MAX_LOAD_CONCURRENCY,
        stats: expect.objectContaining({ count: 2, errors: 0 }),
      }),
    ]);
  });

  it('launches nothing when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const final = await runLoadTest(
      req(),
      { iterations: 10, concurrency: 4 },
      vi.fn(),
      controller.signal
    );

    expect(mockExec).not.toHaveBeenCalled();
    expect(final.completed).toBe(0);
    expect(final.done).toBe(true);
  });

  it('emits a terminal done:true progress update', async () => {
    const onProgress = vi.fn();
    await runLoadTest(
      req(),
      { iterations: 2, concurrency: 1 },
      onProgress,
      new AbortController().signal
    );

    const last = onProgress.mock.calls.at(-1)?.[0];
    expect(last.done).toBe(true);
    expect(last.completed).toBe(2);
  });

  it('applies folder/collection auth inheritance to every fired request', async () => {
    // A request with no auth of its own that inherits an ancestor's bearer must
    // fire authenticated — matching a real send. Pre-fix the runner sent the
    // raw request, so inherited auth was silently dropped on every iteration.
    const inheritedBearer: AuthConfig = {
      type: 'bearer',
      bearer: { token: 'inherited-token' },
    } as AuthConfig;
    mockInherit.mockReturnValue({ auth: inheritedBearer } as ReturnType<
      typeof resolveInheritedAuthForSend
    >);

    await runLoadTest(
      req(),
      { iterations: 2, concurrency: 1 },
      vi.fn(),
      new AbortController().signal
    );

    expect(mockExec).toHaveBeenCalledTimes(2);
    for (const call of mockExec.mock.calls) {
      expect(call[0].request.auth).toEqual(inheritedBearer);
    }
  });

  it('keeps a request’s own auth over an inherited one', async () => {
    const ownBearer: AuthConfig = { type: 'bearer', bearer: { token: 'own' } } as AuthConfig;
    // Own auth is configured ⇒ resolveInheritedAuthFor returns undefined (no inheritance).
    mockInherit.mockReturnValue(undefined);
    const ownReq = { ...req(), auth: ownBearer };

    await runLoadTest(
      ownReq,
      { iterations: 1, concurrency: 1 },
      vi.fn(),
      new AbortController().signal
    );

    expect(mockExec.mock.calls[0]?.[0].request.auth).toEqual(ownBearer);
  });

  it('passes the abort signal so Stop cancels in-flight requests (L1)', async () => {
    const controller = new AbortController();
    let started = () => {};
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockExec.mockImplementation(
      ({ signal }) =>
        new Promise((resolve, reject) => {
          started();
          // A real transport rejects with AbortError once its signal fires.
          // Without the signal the request would only settle at its timeout.
          const timer = setTimeout(() => resolve(ok()), 60_000);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('aborted', 'AbortError'));
          });
        })
    );

    const run = runLoadTest(req(), { iterations: 3, concurrency: 1 }, vi.fn(), controller.signal);
    await inFlight;
    controller.abort();
    const final = await run;

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExec.mock.calls[0]?.[0].signal).toBe(controller.signal);
    expect(final.done).toBe(true);
    // The cancelled request is not counted as a failure.
    expect(final.samples).toEqual([]);
  });

  it('resolves variables exactly like an interactive send (L2)', async () => {
    const secretRef = handleSecret('handle-1');
    mockResolution.mockReturnValue({
      values: { baseUrl: 'https://col.test', folderVar: 'f' },
      environmentValues: {},
      secretVariables: { apiKey: secretRef },
      secretNames: [],
      sendSecretNames: ['apiKey', 'token'],
      collectionId: 'c1',
      runtimeKey: 'c1',
    });
    activeCollection.current = {
      id: 'c1',
      name: 'C',
      items: [],
      variables: [{ id: 'v1', key: 'colVar', value: 'cv', enabled: true }],
    };

    await runLoadTest(
      req(),
      { iterations: 2, concurrency: 1 },
      vi.fn(),
      new AbortController().signal
    );

    expect(mockExec).toHaveBeenCalledTimes(2);
    const [first, second] = mockExec.mock.calls.map((call) => call[0]);
    expect(first?.envVars).toEqual({ baseUrl: 'https://col.test', folderVar: 'f' });
    expect(first?.secretVariables).toEqual({ apiKey: secretRef });
    expect(first?.secretNames).toEqual(['apiKey', 'token']);
    expect(first?.collectionVars).toEqual({ colVar: 'cv' });
    // The executor mutates envVars with pre-request writes: never share one map.
    expect(first?.envVars).not.toBe(second?.envVars);
    // The store pass is pinned to the request's collection for the whole run.
    expect(vi.mocked(collectionScopedResolver)).toHaveBeenCalledWith('c1');
    activeCollection.current = undefined;
  });

  it('pushes exactly one aggregate summary to the console', async () => {
    await runLoadTest(
      req(),
      { iterations: 8, concurrency: 4 },
      vi.fn(),
      new AbortController().signal
    );
    expect(addEntry).toHaveBeenCalledTimes(1);
  });
});

describe('runLoadTest — OAuth2 refresh near expiry', () => {
  const expiring = (): AuthConfig => ({
    type: 'oauth2',
    oauth2: {
      accessToken: 'old',
      refreshToken: 'rt-1',
      tokenUrl: 'https://auth.test/token',
      clientId: 'c',
      expiresAt: Date.now() + 5_000,
    },
  });
  const refreshed = (): AuthConfig => ({
    type: 'oauth2',
    oauth2: {
      accessToken: 'new',
      refreshToken: 'rt-2',
      tokenUrl: 'https://auth.test/token',
      clientId: 'c',
      expiresAt: Date.now() + 3_600_000,
    },
  });
  /** Stands in for executeRequest: refreshes (and counts it) whenever the auth it gets is near expiry. */
  function refreshingExecutor(result: () => AuthConfig | undefined) {
    const seen: string[] = [];
    let refreshes = 0;
    mockExec.mockImplementation(async (options) => {
      const o = options.request.auth.oauth2;
      const near = o?.expiresAt !== undefined && o.expiresAt - Date.now() < 60_000;
      seen.push(String(o?.accessToken));
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (!near) return ok();
      refreshes++;
      const auth = result();
      return { ...ok(), ...(auth ? { refreshedAuth: auth } : {}) } as Awaited<
        ReturnType<typeof executeRequest>
      >;
    });
    return { seen, refreshes: () => refreshes };
  }

  it('refreshes once, sends later iterations with the new token, and persists it', async () => {
    const exec = refreshingExecutor(refreshed);
    const final = await runLoadTest(
      { ...req(), auth: expiring() },
      { iterations: 10, concurrency: 5 },
      vi.fn(),
      new AbortController().signal
    );
    expect(final.completed).toBe(10);
    expect(exec.refreshes()).toBe(1);
    expect(exec.seen.filter((token) => token === 'old')).toHaveLength(1);
    expect(updateRequestForTab).toHaveBeenCalledTimes(1);
    expect(updateRequestForTab.mock.calls[0]?.[0]).toBe('tab-1');
    expect(updateRequestForTab.mock.calls[0]?.[1].auth.oauth2.accessToken).toBe('new');
    expect(persistRefreshedInheritedAuth).not.toHaveBeenCalled();
  });

  it('persists a refreshed inherited auth onto its owner, not the request', async () => {
    mockInherit.mockReturnValue({ auth: expiring() } as ReturnType<
      typeof resolveInheritedAuthForSend
    >);
    const exec = refreshingExecutor(refreshed);
    await runLoadTest(
      req(),
      { iterations: 6, concurrency: 3 },
      vi.fn(),
      new AbortController().signal
    );
    expect(exec.refreshes()).toBe(1);
    expect(persistRefreshedInheritedAuth).toHaveBeenCalledTimes(1);
    expect(persistRefreshedInheritedAuth.mock.calls[0]?.[0]).toBe('r1');
    expect(updateRequestForTab).not.toHaveBeenCalled();
  });

  it('attempts a failed refresh once, then sends the rest with the existing token', async () => {
    const exec = refreshingExecutor(() => undefined);
    const final = await runLoadTest(
      { ...req(), auth: expiring() },
      { iterations: 8, concurrency: 4 },
      vi.fn(),
      new AbortController().signal
    );
    expect(final.completed).toBe(8);
    expect(exec.refreshes()).toBe(1);
    expect(updateRequestForTab).not.toHaveBeenCalled();
  });

  it('passes the environment-only values for pm.environment', async () => {
    mockResolution.mockReturnValue({
      values: { envOnly: 'e', col: 'c' },
      environmentValues: { envOnly: 'e' },
      secretVariables: {},
      secretNames: [],
      sendSecretNames: [],
      collectionId: null,
      runtimeKey: 'none',
    });
    await runLoadTest(
      req(),
      { iterations: 1, concurrency: 1 },
      vi.fn(),
      new AbortController().signal
    );
    expect(mockExec.mock.calls[0]?.[0].environmentVars).toEqual({ envOnly: 'e' });
  });
});
