import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response as ApiResponse, HttpRequest } from '@/types';
import { HISTORY_BODY_LIMIT, useHistoryStore } from '../useHistoryStore';
import { useSettingsStore } from '../useSettingsStore';

const makeHttp = (overrides: Partial<HttpRequest> = {}): HttpRequest => ({
  id: `r-${Math.random().toString(36).slice(2)}`,
  name: 'Test',
  type: 'http',
  method: 'GET',
  url: 'https://example.com/',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...overrides,
});

const makeResponse = (requestId: string): ApiResponse => ({
  id: `res-${Math.random().toString(36).slice(2)}`,
  requestId,
  status: 200,
  statusText: 'OK',
  headers: {},
  body: '{}',
  size: 2,
  time: 50,
  timestamp: Date.now(),
});

describe('useHistoryStore — addHistoryItem', () => {
  // Capture default settings once so each test can fully restore them, even if
  // a previous run mutated the persisted store.
  const defaultSettings = { ...useSettingsStore.getState().settings };

  beforeEach(() => {
    useHistoryStore.setState({
      history: [],
      favorites: [],
      pageSize: 20,
    });
    useSettingsStore.setState({ settings: { ...defaultSettings } });
  });

  afterEach(() => {
    // Prevent test pollution: any test that mutates settings must not leak into
    // siblings (or other store test files run in the same worker).
    useSettingsStore.setState({ settings: { ...defaultSettings } });
  });

  it('adds a history item with default settings', () => {
    const req = makeHttp();
    useHistoryStore.getState().addHistoryItem(req, makeResponse(req.id));
    expect(useHistoryStore.getState().history).toHaveLength(1);
  });

  it('gives two sends in the same millisecond distinct ids', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const req = makeHttp();
      useHistoryStore.getState().addHistoryItem(req, makeResponse(req.id));
      useHistoryStore.getState().addHistoryItem(req, makeResponse(req.id));
    } finally {
      now.mockRestore();
    }
    const [a, b] = useHistoryStore.getState().history;
    expect(a?.id).toBeTruthy();
    expect(a?.id).not.toBe(b?.id);

    // Removing one must leave the other in place.
    useHistoryStore.getState().removeHistoryItem(a?.id ?? '');
    expect(useHistoryStore.getState().history.map((h) => h.id)).toEqual([b?.id]);
  });

  it('does not store an imported GraphQL schema on the history entry', () => {
    const req = makeHttp({
      body: { type: 'graphql', raw: '{ viewer { id } }' },
      graphqlSchema: { sdl: 'type Query { viewer: ID }', source: 'sdl', importedAt: 1 },
    });
    useHistoryStore.getState().addHistoryItem(req, makeResponse(req.id));

    const stored = useHistoryStore.getState().history[0]?.request as HttpRequest;
    expect(stored.graphqlSchema).toBeUndefined();
    expect(stored.body.raw).toBe('{ viewer { id } }');
    // The caller's (tab's) request keeps its schema.
    expect(req.graphqlSchema).toBeDefined();
  });

  it('respects settings.maxHistoryItems when capping', () => {
    useSettingsStore.setState({
      settings: { ...defaultSettings, maxHistoryItems: 3 },
    });

    for (let i = 0; i < 5; i++) {
      const req = makeHttp({ name: `req-${i}` });
      useHistoryStore.getState().addHistoryItem(req);
    }

    const { history } = useHistoryStore.getState();
    expect(history).toHaveLength(3);
    // Newest first
    expect(history[0]?.request.name).toBe('req-4');
    expect(history[2]?.request.name).toBe('req-2');
  });

  it('never evicts a favorite by the count cap and prunes dangling favorite ids', () => {
    useSettingsStore.setState({
      settings: { ...defaultSettings, maxHistoryItems: 2 },
    });
    const store = useHistoryStore.getState();
    store.addHistoryItem(makeHttp({ name: 'keep' }));
    const keepId = useHistoryStore.getState().history[0]!.id;
    useHistoryStore.getState().toggleFavorite(keepId);
    for (let i = 0; i < 4; i++) {
      useHistoryStore.getState().addHistoryItem(makeHttp({ name: `req-${i}` }));
    }
    const { history, favorites } = useHistoryStore.getState();
    expect(history.map((h) => h.request.name)).toEqual(['req-3', 'req-2', 'keep']);
    expect(favorites).toEqual([keepId]);

    useHistoryStore.setState({ favorites: [keepId, 'history-gone'] });
    const partialize = useHistoryStore.persist.getOptions().partialize!;
    expect((partialize(useHistoryStore.getState()) as { favorites: string[] }).favorites).toEqual([
      keepId,
    ]);
  });

  it('caps the persisted response body per entry', () => {
    const req = makeHttp();
    const big = 'x'.repeat(HISTORY_BODY_LIMIT + 500);
    useHistoryStore.getState().addHistoryItem(req, { ...makeResponse(req.id), body: big });
    const body = useHistoryStore.getState().history[0]!.response!.body;
    expect(body.length).toBeLessThan(big.length);
    expect(body).toContain('[truncated 500 chars]');

    useHistoryStore.getState().addHistoryItem(req, {
      ...makeResponse(req.id),
      body: big,
      bodyEncoding: 'base64',
    });
    const binary = useHistoryStore.getState().history[0]!.response!;
    expect(binary.body).toBe('');
    expect(binary.bodyNotice).toMatch(/omitted/);
  });

  it('skips when settings.autoSaveHistory is false', () => {
    useSettingsStore.setState({
      settings: { ...defaultSettings, autoSaveHistory: false },
    });

    useHistoryStore.getState().addHistoryItem(makeHttp());
    useHistoryStore.getState().addHistoryItem(makeHttp());

    expect(useHistoryStore.getState().history).toHaveLength(0);
  });

  it('treats missing maxHistoryItems as the 100 default', () => {
    useSettingsStore.setState({
      // Cast: simulate older persisted state where the field was absent.
      settings: {
        ...defaultSettings,
        maxHistoryItems: undefined,
      } as unknown as typeof defaultSettings,
    });

    for (let i = 0; i < 105; i++) {
      useHistoryStore.getState().addHistoryItem(makeHttp({ name: `r-${i}` }));
    }

    expect(useHistoryStore.getState().history).toHaveLength(100);
  });

  it('treats missing autoSaveHistory as enabled (default true)', () => {
    useSettingsStore.setState({
      settings: {
        ...defaultSettings,
        autoSaveHistory: undefined,
      } as unknown as typeof defaultSettings,
    });

    useHistoryStore.getState().addHistoryItem(makeHttp());
    expect(useHistoryStore.getState().history).toHaveLength(1);
  });

  it('clamps maxHistoryItems to a minimum of 1', () => {
    useSettingsStore.setState({
      settings: { ...defaultSettings, maxHistoryItems: 0 },
    });

    useHistoryStore.getState().addHistoryItem(makeHttp({ name: 'a' }));
    useHistoryStore.getState().addHistoryItem(makeHttp({ name: 'b' }));

    const { history } = useHistoryStore.getState();
    expect(history).toHaveLength(1);
    expect(history[0]?.request.name).toBe('b');
  });
});

describe('useHistoryStore — Set-Cookie persistence (#855)', () => {
  it('keeps setCookies through partialize and a JSON (Dexie) round-trip', () => {
    useHistoryStore.setState({ history: [], favorites: [], pageSize: 20 });
    const req = makeHttp();
    const setCookies = ['session=abc; Path=/', 'csrf=xyz; Expires=Wed, 21 Oct 2037 07:28:00 GMT'];
    useHistoryStore.getState().addHistoryItem(req, {
      ...makeResponse(req.id),
      headers: { 'set-cookie': 'csrf=xyz' },
      setCookies,
    });

    const partialize = useHistoryStore.persist.getOptions().partialize!;
    const persisted = JSON.parse(JSON.stringify(partialize(useHistoryStore.getState()))) as {
      history: Array<{ response?: ApiResponse }>;
    };
    // Names and known attributes survive; values are redacted (#924).
    expect(persisted.history[0]?.response?.setCookies).toEqual([
      'session=[REDACTED]; Path=/',
      'csrf=[REDACTED]; Expires=Wed, 21 Oct 2037 07:28:00 GMT',
    ]);
  });
});
