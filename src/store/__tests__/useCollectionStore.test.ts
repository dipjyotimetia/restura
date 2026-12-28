import { findInheritedAuth } from '@shared/auth/inheritance';
import { postmanBlockedReasonFor } from '@shared/collections/postman/auth-guard';
import { internalToOC } from '@shared/opencollection/from-internal';
import {
  parseOpenCollectionYAML,
  serializeOpenCollectionYAML,
} from '@shared/opencollection/serializer';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, CollectionItem, HttpRequest, McpRequest, SseRequest } from '@/types';
import { useCollectionStore } from '../useCollectionStore';

describe('useCollectionStore', () => {
  beforeEach(() => {
    useCollectionStore.setState({
      collections: [],
      activeCollectionId: null,
    });
    localStorage.clear();
  });

  describe('initial state', () => {
    it('should start with empty collections', () => {
      const state = useCollectionStore.getState();
      expect(state.collections).toEqual([]);
      expect(state.activeCollectionId).toBeNull();
    });
  });

  it('does not notify or persist when an item mutation leaves collections unchanged', () => {
    const collection: Collection = {
      id: 'col',
      name: 'Local',
      items: [{ id: 'folder', name: 'Folder', type: 'folder', items: [] }],
    };
    useCollectionStore.setState({ collections: [collection] });
    const baseline = useCollectionStore.getState();
    const storage = useCollectionStore.persist.getOptions().storage;
    if (!storage) throw new Error('Expected collection storage');
    const write = vi.spyOn(storage, 'setItem');
    const notify = vi.fn();
    const unsubscribe = useCollectionStore.subscribe(notify);
    try {
      baseline.updateCollectionItem('col', 'folder', { name: 'Folder' });
      baseline.removeCollectionItem('col', 'missing');
      baseline.moveCollectionItem('col', 'folder', {});
      expect(useCollectionStore.getState()).toBe(baseline);
      expect(notify).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();

      baseline.updateCollectionItem('col', 'folder', { name: 'Changed' });
      expect(notify).toHaveBeenCalledOnce();
      expect(write).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
      write.mockRestore();
    }
  });

  describe('createNewCollection', () => {
    it('should create collection with given name', () => {
      const { createNewCollection } = useCollectionStore.getState();
      const collection = createNewCollection('API Tests');

      expect(collection.name).toBe('API Tests');
      expect(collection.id).toBeDefined();
      expect(collection.items).toEqual([]);
    });
  });

  describe('addCollection', () => {
    it('should add collection to list', () => {
      const { createNewCollection, addCollection } = useCollectionStore.getState();
      const collection = createNewCollection('Test Collection');
      addCollection(collection);

      const state = useCollectionStore.getState();
      expect(state.collections).toHaveLength(1);
      expect(state.collections[0]).toEqual(collection);
    });
  });

  describe('applyCollectionVarMutations — write-back for pm.collectionVariables', () => {
    it('creates new keys, updates existing ones, and removes unset keys', () => {
      const { createNewCollection, addCollection, applyCollectionVarMutations } =
        useCollectionStore.getState();
      const collection: Collection = {
        ...createNewCollection('Vars'),
        variables: [{ id: 'v1', key: 'base', value: 'https://old.example.com', enabled: true }],
      };
      addCollection(collection);

      applyCollectionVarMutations(collection.id, {
        base: 'https://new.example.com',
        token: 'abc123',
        stale: null,
      });

      const stored = useCollectionStore.getState().getCollectionById(collection.id);
      const byKey = Object.fromEntries((stored?.variables ?? []).map((v) => [v.key, v.value]));
      expect(byKey).toEqual({ base: 'https://new.example.com', token: 'abc123' });
    });

    it('enables a disabled variable it sets and never writes over a secretRef row', () => {
      const { createNewCollection, addCollection, applyCollectionVarMutations } =
        useCollectionStore.getState();
      const secretRef = { kind: 'handle', id: 'secret-1' } as const;
      const collection: Collection = {
        ...createNewCollection('Vars'),
        variables: [
          { id: 'v1', key: 'base', value: 'https://old.example.com', enabled: false },
          { id: 'v2', key: 'token', value: '', enabled: true, secretRef },
        ],
      };
      addCollection(collection);

      applyCollectionVarMutations(collection.id, {
        base: 'https://old.example.com',
        token: 'plaintext-from-script',
      });
      applyCollectionVarMutations(collection.id, { token: null });

      const stored = useCollectionStore.getState().getCollectionById(collection.id);
      expect(stored?.variables).toMatchInlineSnapshot(`
        [
          {
            "enabled": true,
            "id": "v1",
            "key": "base",
            "value": "https://old.example.com",
          },
          {
            "enabled": true,
            "id": "v2",
            "key": "token",
            "secretRef": {
              "id": "secret-1",
              "kind": "handle",
            },
            "value": "",
          },
        ]
      `);
    });

    it('is a no-op for an unknown collection id', () => {
      const { createNewCollection, addCollection, applyCollectionVarMutations } =
        useCollectionStore.getState();
      const collection = createNewCollection('Vars');
      addCollection(collection);

      applyCollectionVarMutations('does-not-exist', { x: 'y' });

      expect(useCollectionStore.getState().getCollectionById(collection.id)?.variables).toEqual(
        undefined
      );
    });
  });

  describe('updateCollectionItem defeats a stale _oc bag on edit (audit Fix 7)', () => {
    it('re-exports a folder-nested request with the edit, not the stale imported bag', () => {
      const { addCollection, updateCollectionItem } = useCollectionStore.getState();

      // Simulate an imported OpenCollection: the request and its parent folder
      // both carry verbatim `_oc` passthrough bags (method GET).
      const reqOc = {
        info: { type: 'http', name: 'Get Thing' },
        http: { method: 'GET', url: 'https://api.example.com/thing' },
      };
      const reqItem = {
        id: 'req-1',
        type: 'request' as const,
        name: 'Get Thing',
        _oc: reqOc,
        request: {
          id: 'req-1',
          name: 'Get Thing',
          type: 'http' as const,
          method: 'GET' as const,
          url: 'https://api.example.com/thing',
          headers: [],
          params: [],
          body: { type: 'none' as const },
          auth: { type: 'none' as const },
        },
      };
      const folderItem = {
        id: 'folder-1',
        type: 'folder' as const,
        name: 'Folder',
        _oc: { info: { name: 'Folder' }, items: [reqOc] },
        items: [reqItem],
      };
      const collection = {
        id: 'col-1',
        name: 'Imported',
        _oc: { opencollection: '1.0.0', info: { name: 'Imported' }, items: [folderItem._oc] },
        items: [folderItem],
      } as unknown as Collection;
      addCollection(collection);

      // Edit the nested request in-app: GET -> POST.
      updateCollectionItem('col-1', 'req-1', {
        request: { ...reqItem.request, method: 'POST' },
      });

      const edited = useCollectionStore.getState().collections.find((c) => c.id === 'col-1')!;
      const oc = internalToOC(edited as Collection & { _oc?: unknown }) as {
        items: Array<{ items: Array<{ http: { method: string } }> }>;
      };
      expect(oc.items[0]!.items[0]!.http.method).toBe('POST');
    });

    it('re-exports edits to imported SSE/MCP requests (root and folder-nested, #863)', () => {
      const { addCollection, updateCollectionItem } = useCollectionStore.getState();
      const imported = ocToInternal(
        parseOpenCollectionYAML(`opencollection: 1.0.0
info:
  name: Streams
items:
  - info:
      name: Folder
    items: []
extensions:
  x-restura-sse:
    - info:
        type: sse
        name: Ticker
      sse:
        url: https://stream.example.test/events
        reconnectOnResume: true
  x-restura-mcp:
    - info:
        type: mcp
        name: Tools
      folderPath: ["Folder"]
      mcp:
        url: https://mcp.example.test/mcp
        transport: streamable-http
        defaultMethod: tools/list
`)
      ) as Collection;
      addCollection(imported);

      const sseItem = imported.items.find((i) => i.name === 'Ticker')!;
      const folder = imported.items.find((i) => i.name === 'Folder')!;
      const mcpItem = folder.items!.find((i) => i.name === 'Tools')!;
      const sseReq = sseItem.request as SseRequest;
      const mcpReq = mcpItem.request as McpRequest;

      updateCollectionItem(imported.id, sseItem.id, {
        request: {
          ...sseReq,
          params: [{ id: 'p', key: 'symbol', value: 'ACME', enabled: true }],
          reconnectOnResume: false,
          testScript: 'rs.test("t", () => {});',
        },
      });
      updateCollectionItem(imported.id, mcpItem.id, {
        request: {
          ...mcpReq,
          defaultMethod: 'tools/call',
          defaultParams: '{"name":"echo","arguments":{}}',
        },
      });

      const edited = useCollectionStore.getState().getCollectionById(imported.id)!;
      const back = ocToInternal(
        parseOpenCollectionYAML(
          serializeOpenCollectionYAML(internalToOC(edited as Collection & { _oc?: unknown }))
        )
      );
      const sseBack = back.items.find((i) => i.name === 'Ticker')!.request as SseRequest;
      expect(sseBack.params.map((p) => [p.key, p.value])).toEqual([['symbol', 'ACME']]);
      expect(sseBack.reconnectOnResume).toBe(false);
      expect(sseBack.testScript).toBe('rs.test("t", () => {});');
      const mcpBack = back.items
        .find((i) => i.name === 'Folder')!
        .items!.find((i) => i.name === 'Tools')!.request as McpRequest;
      expect(mcpBack.defaultMethod).toBe('tools/call');
      expect(mcpBack.defaultParams).toBe('{"name":"echo","arguments":{}}');
    });
  });

  describe('moveCollectionItem defeats stale _oc bags on move (audit Fix 7, move path)', () => {
    it('re-exports a moved request in its new folder, not the pre-move layout', () => {
      const { addCollection, moveCollectionItem } = useCollectionStore.getState();

      const reqOc = {
        info: { type: 'http', name: 'A' },
        http: { method: 'GET', url: 'https://api.example.com/a' },
      };
      const reqA = {
        id: 'a',
        type: 'request' as const,
        name: 'A',
        _oc: reqOc,
        request: {
          id: 'a',
          name: 'A',
          type: 'http' as const,
          method: 'GET' as const,
          url: 'https://api.example.com/a',
          headers: [],
          params: [],
          body: { type: 'none' as const },
          auth: { type: 'none' as const },
        },
      };
      const f1 = {
        id: 'f1',
        type: 'folder' as const,
        name: 'F1',
        _oc: { info: { name: 'F1' }, items: [reqOc] },
        items: [reqA],
      };
      const f2 = {
        id: 'f2',
        type: 'folder' as const,
        name: 'F2',
        _oc: { info: { name: 'F2' }, items: [] },
        items: [],
      };
      const collection = {
        id: 'c',
        name: 'Imp',
        _oc: { opencollection: '1.0.0', info: { name: 'Imp' }, items: [f1._oc, f2._oc] },
        items: [f1, f2],
      } as unknown as Collection;
      addCollection(collection);

      moveCollectionItem('c', 'a', { parentId: 'f2' });

      const edited = useCollectionStore.getState().collections.find((c) => c.id === 'c')!;
      const oc = internalToOC(edited as Collection & { _oc?: unknown }) as {
        items: Array<{ info: { name: string }; items: Array<{ info: { name: string } }> }>;
      };
      const ocF1 = oc.items.find((i) => i.info.name === 'F1')!;
      const ocF2 = oc.items.find((i) => i.info.name === 'F2')!;
      expect(ocF1.items).toHaveLength(0);
      expect(ocF2.items).toHaveLength(1);
      expect(ocF2.items[0]!.info.name).toBe('A');
    });

    it('handles a beforeId reorder into another folder (parentId undefined)', () => {
      const { addCollection, moveCollectionItem } = useCollectionStore.getState();

      const mk = (id: string, name: string) => ({
        id,
        type: 'request' as const,
        name,
        _oc: {
          info: { type: 'http', name },
          http: { method: 'GET', url: `https://api.example.com/${id}` },
        },
        request: {
          id,
          name,
          type: 'http' as const,
          method: 'GET' as const,
          url: `https://api.example.com/${id}`,
          headers: [],
          params: [],
          body: { type: 'none' as const },
          auth: { type: 'none' as const },
        },
      });
      const a = mk('a', 'A');
      const b = mk('b', 'B');
      const f1 = {
        id: 'f1',
        type: 'folder' as const,
        name: 'F1',
        _oc: { info: { name: 'F1' }, items: [a._oc] },
        items: [a],
      };
      const f2 = {
        id: 'f2',
        type: 'folder' as const,
        name: 'F2',
        _oc: { info: { name: 'F2' }, items: [b._oc] },
        items: [b],
      };
      const collection = {
        id: 'c',
        name: 'Imp',
        _oc: { opencollection: '1.0.0', info: { name: 'Imp' }, items: [f1._oc, f2._oc] },
        items: [f1, f2],
      } as unknown as Collection;
      addCollection(collection);

      // Drag A to sit before B (which lives in F2) — parentId is undefined.
      moveCollectionItem('c', 'a', { beforeId: 'b' });

      const edited = useCollectionStore.getState().collections.find((c) => c.id === 'c')!;
      const oc = internalToOC(edited as Collection & { _oc?: unknown }) as {
        items: Array<{ info: { name: string }; items: Array<{ info: { name: string } }> }>;
      };
      const ocF2 = oc.items.find((i) => i.info.name === 'F2')!;
      expect(ocF2.items.map((i) => i.info.name)).toEqual(['A', 'B']);
    });
  });

  describe('Postman _postman sidecar is stripped on mutation (#1199)', () => {
    const mkReq = (id: string) => ({
      id,
      type: 'request' as const,
      name: id,
      _postman: { response: [{ name: 'ok', body: 'x' }] },
      request: {
        id,
        name: id,
        type: 'http' as const,
        method: 'GET' as const,
        url: `https://api.example.com/${id}`,
        headers: [],
        params: [],
        body: { type: 'none' as const },
        auth: { type: 'none' as const },
      },
    });
    const mkCollection = () =>
      ({
        id: 'pc',
        name: 'P',
        items: [
          {
            id: 'pf',
            type: 'folder' as const,
            name: 'F',
            _postman: { protocolProfileBehavior: { strictSSL: false } },
            items: [mkReq('a'), mkReq('b')],
          },
        ],
      }) as unknown as Collection;
    type WithSidecar = CollectionItem & { _postman?: unknown };
    const find = (id: string): WithSidecar | undefined => {
      const walk = (items: CollectionItem[]): CollectionItem | undefined => {
        for (const i of items) {
          if (i.id === id) return i;
          const hit = i.items ? walk(i.items) : undefined;
          if (hit) return hit;
        }
        return undefined;
      };
      const col = useCollectionStore.getState().collections.find((c) => c.id === 'pc')!;
      return walk(col.items) as WithSidecar | undefined;
    };

    it('editing an item strips its sidecar and its ancestors; siblings keep theirs', () => {
      const { addCollection, updateCollectionItem } = useCollectionStore.getState();
      addCollection(mkCollection());
      updateCollectionItem('pc', 'a', { name: 'renamed' });
      expect(find('a')?._postman).toBeUndefined();
      expect(find('pf')?._postman).toBeUndefined();
      expect(find('b')?._postman).toEqual({ response: [{ name: 'ok', body: 'x' }] });
    });

    it('a value-identical item update (dialog re-save) keeps item and ancestor sidecars', () => {
      const { addCollection, updateCollectionItem } = useCollectionStore.getState();
      addCollection(mkCollection());
      const a = find('a')!;
      updateCollectionItem('pc', 'a', {
        name: a.name,
        request: structuredClone(a.request),
      });
      expect(find('a')?._postman).toEqual({ response: [{ name: 'ok', body: 'x' }] });
      expect(find('pf')?._postman).toEqual({ protocolProfileBehavior: { strictSSL: false } });
    });

    it('removing an item strips the parent folder sidecar', () => {
      const { addCollection, removeCollectionItem } = useCollectionStore.getState();
      addCollection(mkCollection());
      removeCollectionItem('pc', 'b');
      expect(find('pf')?._postman).toBeUndefined();
      expect(find('a')?._postman).toBeDefined();
    });

    const root = () =>
      useCollectionStore.getState().collections.find((c) => c.id === 'pc') as
        | (Collection & { _postman?: unknown })
        | undefined;
    const withRootBag = () =>
      ({ ...mkCollection(), _postman: { auth: { type: 'hawk' } } }) as unknown as Collection;

    // Stale root data is cleared; only the send-guard markers (#1228) survive
    // a non-auth edit, and an auth edit clears them too.
    const HAWK_MARKER = { auth: { type: 'hawk' } };
    it.each([
      ['auth', { auth: { type: 'bearer', bearer: { token: 't' } } }, undefined],
      ['variables', { variables: [] }, HAWK_MARKER],
      ['preRequestScript', { preRequestScript: 'rs.x()' }, HAWK_MARKER],
      ['testScript', { testScript: 'rs.y()' }, HAWK_MARKER],
    ])('updateCollection touching %s drops the stale root sidecar', (_field, updates, kept) => {
      const { addCollection, updateCollection } = useCollectionStore.getState();
      addCollection({
        ...withRootBag(),
        _postman: { auth: { type: 'hawk', hawk: [{ key: 'authId', value: 'id' }] }, event: [{}] },
      } as unknown as Collection);
      updateCollection('pc', updates as Partial<Collection>);
      expect(root()?._postman).toEqual(kept);
    });

    it('a rename keeps the root sidecar', () => {
      const { addCollection, updateCollection } = useCollectionStore.getState();
      addCollection(withRootBag());
      updateCollection('pc', { name: 'Renamed' });
      expect(root()?._postman).toEqual({ auth: { type: 'hawk' } });
    });

    describe('Postman auth-guard markers survive ancestor edits (#1232)', () => {
      const guarded = (folderBag: Record<string, unknown>) =>
        ({
          id: 'pc',
          name: 'P',
          auth: { type: 'bearer', bearer: { token: 'collection-secret' } },
          items: [
            {
              id: 'pf',
              type: 'folder' as const,
              name: 'F',
              _postman: { ...folderBag, protocolProfileBehavior: { strictSSL: false } },
              items: [mkReq('a'), mkReq('b')],
            },
          ],
        }) as unknown as Collection;
      const col = () => useCollectionStore.getState().collections.find((c) => c.id === 'pc')!;
      const reqId = (id: string) => find(id)?.request?.id ?? '';

      const hawk = { auth: { type: 'hawk', hawk: [{ key: 'authKey', value: 'K' }] } };
      it.each([
        ['noauth', { noauth: true }, false],
        ['hawk', hawk, true],
      ])('editing a sibling under a %s folder keeps its credential away', (_l, bag, refused) => {
        const expectKeptAway = () => {
          const reason = postmanBlockedReasonFor(col(), reqId('b'), 'Restura');
          expect(reason?.includes('"hawk"') ?? false).toBe(refused);
          if (!refused) expect(findInheritedAuth(col(), reqId('b'))).toBeUndefined();
        };
        const { addCollection, updateCollectionItem } = useCollectionStore.getState();
        addCollection(guarded(bag));
        expectKeptAway();
        const a = find('a')!;
        updateCollectionItem('pc', 'a', {
          request: { ...(a.request as HttpRequest), url: 'https://api.example.com/changed' },
        });
        expect(find('a')?._postman).toBeUndefined();
        expectKeptAway();
        // Only the guard markers survive: no stale constructs, no credentials.
        expect(JSON.stringify(find('pf'))).not.toMatch(/strictSSL|authKey/);
      });

      const noAuth = { type: 'none', inherit: false };
      it('removing a child keeps the folder on "No Auth"; editing the folder auth replaces it', () => {
        const { addCollection, removeCollectionItem, updateCollectionItem } =
          useCollectionStore.getState();
        addCollection(guarded({ noauth: true }));
        removeCollectionItem('pc', 'a');
        expect(find('pf')?.auth).toEqual(noAuth);
        updateCollectionItem('pc', 'pf', { name: 'Renamed' });
        expect(find('pf')?.auth).toEqual(noAuth);
        expect(findInheritedAuth(col(), reqId('b'))).toBeUndefined();
        updateCollectionItem('pc', 'pf', {
          auth: { type: 'basic', basic: { username: 'u', password: 'p' } },
        });
        expect(findInheritedAuth(col(), reqId('b'))?.type).toBe('basic');
      });

      it('a request stays on "No Auth" until its auth is edited', () => {
        const { addCollection, updateCollectionItem } = useCollectionStore.getState();
        const c = guarded({});
        (c.items[0]!.items![0] as WithSidecar)._postman = { noauth: true, response: [] };
        addCollection(c);
        const a = () => find('a')!;
        updateCollectionItem('pc', 'a', {
          request: { ...(a().request as HttpRequest), url: 'https://x/2' },
        });
        expect(a().request).toMatchObject({ url: 'https://x/2', auth: noAuth });
        expect(findInheritedAuth(col(), reqId('a'))).toBeUndefined();
        updateCollectionItem('pc', 'a', {
          request: {
            ...(a().request as HttpRequest),
            auth: { type: 'none' },
          },
        });
        expect(findInheritedAuth(col(), reqId('a'))?.type).toBe('bearer');
      });
    });

    it('a script variable write-back drops the root sidecar, keeps root _oc (same rule as updateCollection)', () => {
      const { addCollection, applyCollectionVarMutations } = useCollectionStore.getState();
      addCollection({
        ...withRootBag(),
        _postman: { auth: { type: 'hawk' }, event: [{}] },
        _oc: { info: { name: 'P' } },
        variables: [{ id: 'v1', key: 'token', value: 'old', enabled: true }],
      } as unknown as Collection);
      applyCollectionVarMutations('pc', { token: 'new' });
      const col = root() as (Collection & { _postman?: unknown; _oc?: unknown }) | undefined;
      expect(col?.variables?.map((v) => [v.key, v.value])).toEqual([['token', 'new']]);
      // Stale root data dropped; only the send-guard marker (#1228) survives.
      expect(col?._postman).toEqual({ auth: { type: 'hawk' } });
      // Root `_oc` is kept: internalToOC re-checks root variables freshness.
      expect(col?._oc).toEqual({ info: { name: 'P' } });
    });

    it('a no-op script variable write-back keeps the root sidecar', () => {
      const { addCollection, applyCollectionVarMutations } = useCollectionStore.getState();
      addCollection({
        ...withRootBag(),
        variables: [{ id: 'v1', key: 'token', value: 'same', enabled: true }],
      } as unknown as Collection);
      applyCollectionVarMutations('pc', { token: 'same', missing: null });
      expect(root()?._postman).toEqual({ auth: { type: 'hawk' } });
    });

    it('a whole-collection update with unchanged auth/variables/scripts keeps the root sidecar', () => {
      // useFileCollectionStore reloads pass the full collection back in.
      const { addCollection, updateCollection } = useCollectionStore.getState();
      addCollection({
        ...withRootBag(),
        auth: { type: 'bearer', bearer: { token: 't' } },
        variables: [],
        preRequestScript: 'rs.a()',
      } as unknown as Collection);
      const current = root()!;
      updateCollection('pc', {
        ...structuredClone(current),
        name: 'Reloaded',
      });
      expect(root()?._postman).toEqual({ auth: { type: 'hawk' } });
    });
  });

  describe('add/remove also defeat stale _oc bags (audit Fix 7, completeness)', () => {
    const mkReq = (id: string, name: string, method: 'GET' | 'POST' = 'GET') => ({
      id,
      type: 'request' as const,
      name,
      _oc: {
        info: { type: 'http', name },
        http: { method, url: `https://api.example.com/${id}` },
      },
      request: {
        id,
        name,
        type: 'http' as const,
        method,
        url: `https://api.example.com/${id}`,
        headers: [],
        params: [],
        body: { type: 'none' as const },
        auth: { type: 'none' as const },
      },
    });

    it('a request added to an imported folder appears on re-export', () => {
      const { addCollection, addItemToCollection } = useCollectionStore.getState();
      const a = mkReq('a', 'A');
      const f1 = {
        id: 'f1',
        type: 'folder' as const,
        name: 'F1',
        _oc: { info: { name: 'F1' }, items: [a._oc] },
        items: [a],
      };
      const collection = {
        id: 'c',
        name: 'Imp',
        _oc: { opencollection: '1.0.0', info: { name: 'Imp' }, items: [f1._oc] },
        items: [f1],
      } as unknown as Collection;
      addCollection(collection);

      const newReq = {
        id: 'b',
        type: 'request' as const,
        name: 'B',
        request: {
          id: 'b',
          name: 'B',
          type: 'http' as const,
          method: 'POST' as const,
          url: 'https://api.example.com/b',
          headers: [],
          params: [],
          body: { type: 'none' as const },
          auth: { type: 'none' as const },
        },
      } as unknown as CollectionItem;
      addItemToCollection('c', newReq, 'f1');

      const edited = useCollectionStore.getState().collections.find((c) => c.id === 'c')!;
      const oc = internalToOC(edited as Collection & { _oc?: unknown }) as {
        items: Array<{ info: { name: string }; items: Array<{ info: { name: string } }> }>;
      };
      const ocF1 = oc.items.find((i) => i.info.name === 'F1')!;
      expect(ocF1.items.map((i) => i.info.name)).toEqual(['A', 'B']);
    });

    it('a request removed from an imported folder stays removed on re-export', () => {
      const { addCollection, removeCollectionItem } = useCollectionStore.getState();
      const a = mkReq('a', 'A');
      const b = mkReq('b', 'B');
      const f1 = {
        id: 'f1',
        type: 'folder' as const,
        name: 'F1',
        _oc: { info: { name: 'F1' }, items: [a._oc, b._oc] },
        items: [a, b],
      };
      const collection = {
        id: 'c',
        name: 'Imp',
        _oc: { opencollection: '1.0.0', info: { name: 'Imp' }, items: [f1._oc] },
        items: [f1],
      } as unknown as Collection;
      addCollection(collection);

      removeCollectionItem('c', 'b');

      const edited = useCollectionStore.getState().collections.find((c) => c.id === 'c')!;
      const oc = internalToOC(edited as Collection & { _oc?: unknown }) as {
        items: Array<{ info: { name: string }; items: Array<{ info: { name: string } }> }>;
      };
      const ocF1 = oc.items.find((i) => i.info.name === 'F1')!;
      expect(ocF1.items.map((i) => i.info.name)).toEqual(['A']);
    });
  });

  describe('updateCollection', () => {
    it('should update collection properties', () => {
      const { createNewCollection, addCollection, updateCollection } =
        useCollectionStore.getState();
      const collection = createNewCollection('Old Name');
      addCollection(collection);

      updateCollection(collection.id, {
        name: 'New Name',
        description: 'Updated description',
      });

      const state = useCollectionStore.getState();
      expect(state.collections[0]?.name).toBe('New Name');
      expect(state.collections[0]?.description).toBe('Updated description');
    });
  });

  describe('removeCollection', () => {
    it('should remove collection from list', () => {
      const { createNewCollection, addCollection, removeCollection } =
        useCollectionStore.getState();
      const collection = createNewCollection('To Delete');
      addCollection(collection);

      removeCollection(collection.id);

      const state = useCollectionStore.getState();
      expect(state.collections).toHaveLength(0);
    });

    it('should clear activeCollectionId if deleted', () => {
      const { createNewCollection, addCollection, setActiveCollection, removeCollection } =
        useCollectionStore.getState();
      const collection = createNewCollection('Active');
      addCollection(collection);
      setActiveCollection(collection.id);

      removeCollection(collection.id);

      const state = useCollectionStore.getState();
      expect(state.activeCollectionId).toBeNull();
    });
  });

  describe('addItemToCollection', () => {
    it('should add item to root level', () => {
      const { createNewCollection, addCollection, addItemToCollection } =
        useCollectionStore.getState();
      const collection = createNewCollection('Test');
      addCollection(collection);

      const item: CollectionItem = {
        id: 'item-1',
        name: 'GET Users',
        type: 'request',
      };

      addItemToCollection(collection.id, item);

      const state = useCollectionStore.getState();
      expect(state.collections[0]?.items).toHaveLength(1);
      expect(state.collections[0]?.items[0]).toEqual(item);
    });

    it('should add item to folder', () => {
      const { createNewCollection, addCollection, addItemToCollection } =
        useCollectionStore.getState();
      const collection = createNewCollection('Test');
      addCollection(collection);

      const folder: CollectionItem = {
        id: 'folder-1',
        name: 'User APIs',
        type: 'folder',
        items: [],
      };

      addItemToCollection(collection.id, folder);

      const request: CollectionItem = {
        id: 'request-1',
        name: 'GET Users',
        type: 'request',
      };

      addItemToCollection(collection.id, request, 'folder-1');

      const state = useCollectionStore.getState();
      const folderItem = state.collections[0]?.items[0];
      expect(folderItem?.items).toHaveLength(1);
      expect(folderItem?.items?.[0]).toEqual(request);
    });
  });

  describe('updateCollectionItem', () => {
    it('should update item in collection', () => {
      const { createNewCollection, addCollection, addItemToCollection, updateCollectionItem } =
        useCollectionStore.getState();
      const collection = createNewCollection('Test');
      addCollection(collection);

      const item: CollectionItem = {
        id: 'item-1',
        name: 'Old Name',
        type: 'request',
      };

      addItemToCollection(collection.id, item);
      updateCollectionItem(collection.id, 'item-1', { name: 'New Name' });

      const state = useCollectionStore.getState();
      expect(state.collections[0]?.items[0]?.name).toBe('New Name');
    });

    it('should update nested item', () => {
      const { createNewCollection, addCollection, addItemToCollection, updateCollectionItem } =
        useCollectionStore.getState();
      const collection = createNewCollection('Test');
      addCollection(collection);

      const folder: CollectionItem = {
        id: 'folder-1',
        name: 'Folder',
        type: 'folder',
        items: [
          {
            id: 'nested-item',
            name: 'Old Name',
            type: 'request',
          },
        ],
      };

      addItemToCollection(collection.id, folder);
      updateCollectionItem(collection.id, 'nested-item', { name: 'New Name' });

      const state = useCollectionStore.getState();
      expect(state.collections[0]?.items[0]?.items?.[0]?.name).toBe('New Name');
    });
  });

  describe('removeCollectionItem', () => {
    it('should remove item from collection', () => {
      const { createNewCollection, addCollection, addItemToCollection, removeCollectionItem } =
        useCollectionStore.getState();
      const collection = createNewCollection('Test');
      addCollection(collection);

      const item: CollectionItem = {
        id: 'item-1',
        name: 'To Delete',
        type: 'request',
      };

      addItemToCollection(collection.id, item);
      removeCollectionItem(collection.id, 'item-1');

      const state = useCollectionStore.getState();
      expect(state.collections[0]?.items).toHaveLength(0);
    });

    it('should remove nested item', () => {
      const { createNewCollection, addCollection, addItemToCollection, removeCollectionItem } =
        useCollectionStore.getState();
      const collection = createNewCollection('Test');
      addCollection(collection);

      const folder: CollectionItem = {
        id: 'folder-1',
        name: 'Folder',
        type: 'folder',
        items: [
          {
            id: 'nested-item',
            name: 'To Delete',
            type: 'request',
          },
        ],
      };

      addItemToCollection(collection.id, folder);
      removeCollectionItem(collection.id, 'nested-item');

      const state = useCollectionStore.getState();
      expect(state.collections[0]?.items[0]?.items).toHaveLength(0);
    });
  });

  describe('getCollectionById', () => {
    it('should return collection by id', () => {
      const { createNewCollection, addCollection, getCollectionById } =
        useCollectionStore.getState();
      const collection = createNewCollection('Test');
      addCollection(collection);

      const found = getCollectionById(collection.id);
      expect(found).toEqual(collection);
    });

    it('should return undefined for non-existent id', () => {
      const { getCollectionById } = useCollectionStore.getState();
      const found = getCollectionById('non-existent');
      expect(found).toBeUndefined();
    });
  });

  describe('moveCollectionItem', () => {
    // Builds: collection "c" with [ folderA[req1], req2 ]
    function seed() {
      const req1: CollectionItem = { id: 'req1', name: 'Req 1', type: 'request' };
      const folderA: CollectionItem = { id: 'fA', name: 'Folder A', type: 'folder', items: [req1] };
      const req2: CollectionItem = { id: 'req2', name: 'Req 2', type: 'request' };
      useCollectionStore.setState({
        collections: [{ id: 'c', name: 'C', items: [folderA, req2] }],
        activeCollectionId: null,
      });
    }

    it('reparents a root item into a folder', () => {
      seed();
      useCollectionStore.getState().moveCollectionItem('c', 'req2', { parentId: 'fA' });
      const col = useCollectionStore.getState().collections[0]!;
      expect(col.items.map((i) => i.id)).toEqual(['fA']);
      expect(col.items[0]!.items!.map((i) => i.id)).toEqual(['req1', 'req2']);
    });

    it('reorders siblings via beforeId', () => {
      seed();
      // Move req2 before folderA at root.
      useCollectionStore.getState().moveCollectionItem('c', 'req2', { beforeId: 'fA' });
      const col = useCollectionStore.getState().collections[0]!;
      expect(col.items.map((i) => i.id)).toEqual(['req2', 'fA']);
    });

    it('no-ops a self-drop (beforeId === itemId)', () => {
      seed();
      useCollectionStore.getState().moveCollectionItem('c', 'fA', { beforeId: 'fA' });
      const col = useCollectionStore.getState().collections[0]!;
      expect(col.items.map((i) => i.id)).toEqual(['fA', 'req2']);
    });

    it('reorders before a folder-nested sibling, landing inside that folder', () => {
      seed(); // c: [ fA[req1], req2 ]
      // Drop req2 before req1, which lives inside folder fA.
      useCollectionStore.getState().moveCollectionItem('c', 'req2', { beforeId: 'req1' });
      const col = useCollectionStore.getState().collections[0]!;
      expect(col.items.map((i) => i.id)).toEqual(['fA']);
      expect(col.items[0]!.items!.map((i) => i.id)).toEqual(['req2', 'req1']);
    });

    it('is a no-op (no data loss) when parentId is not a folder', () => {
      seed();
      // req2 is a request, not a folder — dropping into it must not lose req1.
      useCollectionStore.getState().moveCollectionItem('c', 'req1', { parentId: 'req2' });
      const col = useCollectionStore.getState().collections[0]!;
      expect(col.items[0]!.items!.map((i) => i.id)).toEqual(['req1']);
      expect(col.items.map((i) => i.id)).toEqual(['fA', 'req2']);
    });

    it('is a no-op when beforeId does not exist (no data loss)', () => {
      seed();
      useCollectionStore.getState().moveCollectionItem('c', 'req2', { beforeId: 'ghost' });
      const col = useCollectionStore.getState().collections[0]!;
      expect(col.items.map((i) => i.id)).toEqual(['fA', 'req2']);
    });

    it('refuses to drop a folder into its own descendant', () => {
      // folderOuter[ folderInner[] ] — moving folderOuter into folderInner is a cycle.
      const inner: CollectionItem = { id: 'inner', name: 'Inner', type: 'folder', items: [] };
      const outer: CollectionItem = { id: 'outer', name: 'Outer', type: 'folder', items: [inner] };
      useCollectionStore.setState({
        collections: [{ id: 'c', name: 'C', items: [outer] }],
        activeCollectionId: null,
      });
      useCollectionStore.getState().moveCollectionItem('c', 'outer', { parentId: 'inner' });
      const col = useCollectionStore.getState().collections[0]!;
      // Unchanged: outer still at root containing inner.
      expect(col.items.map((i) => i.id)).toEqual(['outer']);
      expect(col.items[0]!.items!.map((i) => i.id)).toEqual(['inner']);
    });
  });

  describe('partialize', () => {
    it('persists only data fields, never action functions', () => {
      const opts = useCollectionStore.persist.getOptions();
      useCollectionStore.setState({ activeCollectionId: 'c1' });
      const persisted = opts.partialize?.(useCollectionStore.getState()) as object;
      expect(Object.keys(persisted).sort()).toEqual(['activeCollectionId', 'collections']);
      expect(Object.values(persisted).some((v) => typeof v === 'function')).toBe(false);
      expect((persisted as { activeCollectionId: string }).activeCollectionId).toBe('c1');
    });
  });

  describe('migrate', () => {
    it('passes a current-version blob through (with v<3 auth migration applied)', async () => {
      const opts = useCollectionStore.persist.getOptions();
      const result = await (opts.migrate as (s: unknown, v: number) => unknown)(
        { collections: [{ id: 'fresh', name: 'F', items: [] }] },
        3
      );
      expect((result as { collections: Array<{ id: string }> }).collections[0]!.id).toBe('fresh');
    });

    it('handles an empty/first-run blob without throwing', async () => {
      const opts = useCollectionStore.persist.getOptions();
      await expect(
        (opts.migrate as (s: unknown, v: number) => Promise<unknown>)({}, 3)
      ).resolves.toBeDefined();
    });

    it('v3 → v4 never rejects on a malformed collection: the others survive intact (#1209)', async () => {
      const opts = useCollectionStore.persist.getOptions();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const placeholder = {
        id: 'p',
        name: 'Feed (WebSocket)',
        type: 'folder',
        items: [],
        _postman: { item: { $kind: 'websocket-request', name: 'Feed', url: 'wss://x' } },
      };
      const good = { id: 'good', name: 'Good', items: [placeholder] };
      const nullItems = { id: 'nulls', name: 'Nulls', items: [null, { ...placeholder, id: 'p2' }] };
      const nested = {
        id: 'nested',
        name: 'Nested',
        items: [{ id: 'f', name: 'F', type: 'folder', items: [null, 7] }],
      };
      // A getter that throws stands in for any malformed shape a converter trips on.
      const exploding = { id: 'boom', name: 'Boom', items: [] as unknown[] };
      Object.defineProperty(exploding, '_oc', {
        enumerable: true,
        get() {
          throw new Error('corrupt');
        },
      });
      const migrate = opts.migrate as (s: unknown, v: number) => Promise<unknown>;
      const result = (await migrate(
        { collections: [good, nullItems, nested, exploding, null] },
        3
      )) as { collections: Array<Collection | null> };
      const [g, n, ne, boom, nil] = result.collections;
      expect(g!.items[0]).toMatchObject({ name: 'Feed', type: 'request' });
      // Null entries are tolerated; the placeholder next to them is still upgraded.
      expect(n!.items[0]).toBeNull();
      expect(n!.items[1]).toMatchObject({ name: 'Feed', type: 'request' });
      expect(ne).toBe(nested);
      expect(boom).toBe(exploding);
      expect(nil).toBeNull();
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('wss://x');
      warn.mockRestore();
    });

    it('addCollection materialises legacy x-restura-socketio entries too (#1209)', () => {
      useCollectionStore.setState({ collections: [] });
      useCollectionStore.getState().addCollection({
        id: 'c',
        name: 'Legacy',
        items: [],
        _oc: {
          opencollection: '1.0.0',
          info: { name: 'Legacy' },
          extensions: {
            'x-restura-socketio': [{ info: { name: 'Chat' }, socketio: { url: 'https://x' } }],
          },
        },
      } as Collection);
      const col = useCollectionStore.getState().collections[0]!;
      expect(col.items.map((i) => [i.name, i.request?.type])).toEqual([['Chat', 'socketio']]);
    });

    it('v3 → v4 materialises legacy x-restura-socketio entries kept only in the root _oc (#1209)', async () => {
      const { internalToOC } = await import('@shared/opencollection/from-internal');
      const opts = useCollectionStore.persist.getOptions();
      const legacy = {
        id: 'c',
        name: 'Legacy',
        items: [{ id: 'f', name: 'Live', type: 'folder', items: [] }],
        _oc: {
          opencollection: '1.0.0',
          info: { name: 'Legacy' },
          items: [{ info: { name: 'Live' }, items: [] }],
          extensions: {
            'x-other': { keep: true },
            'x-restura-socketio': [
              {
                info: { type: 'socketio', name: 'Chat Room' },
                folderPath: ['Live'],
                socketio: { url: 'https://chat', namespace: '/chat', auth: { token: '{{t}}' } },
              },
              { info: { type: 'socketio', name: 'Root' }, socketio: { url: 'https://r' } },
            ],
          },
        },
      };
      const result = (await (opts.migrate as (s: unknown, v: number) => unknown)(
        { collections: [legacy] },
        3
      )) as { collections: Array<Collection & { _oc?: { extensions?: object } }> };
      const col = result.collections[0]!;
      expect(col.items.map((i) => i.name)).toEqual(['Live', 'Root']);
      expect(col.items[0]!.items![0]).toMatchObject({
        name: 'Chat Room',
        request: { type: 'socketio', url: 'https://chat', namespace: '/chat' },
      });
      expect(col._oc?.extensions).toEqual({ 'x-other': { keep: true } });
      // The next export carries both entries (previously silently dropped).
      const out = internalToOC(col) as { extensions: Record<string, unknown[]> };
      expect(out.extensions['x-restura-socketio']).toHaveLength(2);
      expect(out.extensions['x-other']).toEqual({ keep: true });
      // A collection without the legacy list is untouched (same reference).
      const fresh = { id: 'n', name: 'N', items: [] };
      const again = (await (opts.migrate as (s: unknown, v: number) => unknown)(
        { collections: [fresh] },
        3
      )) as { collections: unknown[] };
      expect(again.collections[0]).toBe(fresh);
    });
  });
});
