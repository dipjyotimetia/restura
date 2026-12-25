import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useMockStore } from '@/store/useMockStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { Collection, HttpRequest } from '@/types';
import { useCollectionSidebarCommands } from '../useCollectionSidebarCommands';

const m = vi.hoisted(() => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
  deleteCollectionWithCleanup: vi.fn(),
  downloadJSON: vi.fn(),
  downloadText: vi.fn(),
  getCollectionExportWarnings: vi.fn(() => [] as string[]),
  exportToInsomnia: vi.fn(() => ({ insomnia: true })),
  exportToOpenCollection: vi.fn(() => 'yaml'),
  loadContractSpec: vi.fn(),
  countSecrets: vi.fn(() => 0),
  downloadBlob: vi.fn(),
  getElectronAPI: vi.fn(() => null as unknown),
  syncFileCollection: vi.fn(),
  relinkFolder: vi.fn(),
  savePostmanV3Export: vi.fn(),
  savePostmanV21Export: vi.fn(),
  copyBrokerPresetSecrets: vi.fn(),
  exportBrunoCollection: vi.fn(),
  zipEntries: vi.fn(),
  exportCollectionAsHar: vi.fn(() => ({ data: { log: {} }, warnings: [] as string[] })),
  exportCollectionAsOpenApi: vi.fn(() => ({
    data: { openapi: '3.0.0' },
    warnings: [] as string[],
  })),
}));

vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('@/features/collections/lib/specExports', () => ({
  exportCollectionAsHar: m.exportCollectionAsHar,
  exportCollectionAsOpenApi: m.exportCollectionAsOpenApi,
}));
vi.mock('@/features/collections/lib/deleteCollection', () => ({
  deleteCollectionWithCleanup: m.deleteCollectionWithCleanup,
}));
vi.mock('@/features/collections/lib/exporters', () => ({
  downloadJSON: m.downloadJSON,
  downloadText: m.downloadText,
  exportToInsomnia: m.exportToInsomnia,
  exportToOpenCollection: m.exportToOpenCollection,
  getCollectionExportWarnings: m.getCollectionExportWarnings,
}));
vi.mock('@/features/contracts/lib/specLoader', () => ({ loadContractSpec: m.loadContractSpec }));
vi.mock('@/lib/shared/collection-secret-redaction', () => ({
  countCollectionInlineSecrets: m.countSecrets,
}));
vi.mock('@/lib/shared/file-utils', () => ({ downloadBlob: m.downloadBlob }));
vi.mock('@/lib/shared/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/platform')>()),
  getElectronAPI: m.getElectronAPI,
}));
vi.mock('@/store/useFileCollectionStore', async (orig) => ({
  ...(await orig<typeof import('@/store/useFileCollectionStore')>()),
  syncFileCollection: m.syncFileCollection,
}));
vi.mock('@/store/lib/relinkFolder', () => ({ relinkFolder: m.relinkFolder }));
vi.mock('../../lib/postmanV3Export', () => ({
  savePostmanV3Export: m.savePostmanV3Export,
  savePostmanV21Export: m.savePostmanV21Export,
}));
vi.mock('../../lib/brokerPresets', () => ({
  copyBrokerPresetSecrets: m.copyBrokerPresetSecrets,
  DUPLICATE_CREDENTIALS_FAILED: 'dup-failed',
}));
vi.mock('../../lib/bruno-exporter', () => ({ exportBrunoCollection: m.exportBrunoCollection }));
vi.mock('@/lib/shared/zip-utils', () => ({ zipEntries: m.zipEntries }));

const request: HttpRequest = {
  id: 'r1',
  name: 'Old',
  type: 'http',
  method: 'GET',
  url: 'https://example.com/a',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

function col(overrides: Partial<Collection> = {}): Collection {
  return {
    id: 'c1',
    name: 'Col',
    items: [
      { id: 'i1', name: 'Old', type: 'request', request },
      {
        id: 'i2',
        name: 'Other',
        type: 'request',
        request: { ...request, id: 'r2', name: 'Other' },
      },
      {
        id: 'f1',
        name: 'Folder',
        type: 'folder',
        items: [{ id: 'i3', name: 'Deep', type: 'request', request: { ...request, id: 'r3' } }],
      },
    ],
    ...overrides,
  } as Collection;
}

function setup() {
  return renderHook(() => useCollectionSidebarCommands());
}

describe('useCollectionSidebarCommands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.getElectronAPI.mockReturnValue(null);
    m.countSecrets.mockReturnValue(0);
    m.getCollectionExportWarnings.mockReturnValue([]);
    m.copyBrokerPresetSecrets.mockResolvedValue(undefined);
    useCollectionStore.setState({ collections: [col()] });
  });
  afterEach(() => {
    useCollectionStore.setState({ collections: [] });
    useRequestStore.setState({ tabs: [], activeTabId: null });
    useWorkflowStore.setState({ workflows: [] });
    useMockStore.setState({ status: { running: false }, routes: [] });
    useFileCollectionStore.setState({ fileCollections: {} });
  });

  describe('collection rename', () => {
    it('creates a uniquely named collection and starts renaming it', () => {
      const { result } = setup();
      act(() => result.current.handleNewCollection());
      const created = useCollectionStore.getState().collections.at(-1);
      expect(created?.name).toBe('New Collection');
      expect(result.current.renamingCollectionId).toBe(created?.id);
      expect(result.current.collectionRenameValue).toBe('New Collection');
    });

    it('commits a trimmed new name', () => {
      const { result } = setup();
      act(() => result.current.startCollectionRename('c1', 'Col'));
      act(() => result.current.setCollectionRenameValue('  Renamed  '));
      act(() => result.current.commitCollectionRename());
      expect(useCollectionStore.getState().collections[0]?.name).toBe('Renamed');
      expect(result.current.renamingCollectionId).toBeNull();
    });

    it('rejects a name already used by another collection', () => {
      useCollectionStore.setState({ collections: [col(), col({ id: 'c2', name: 'Taken' })] });
      const { result } = setup();
      act(() => result.current.startCollectionRename('c1', 'Col'));
      act(() => result.current.setCollectionRenameValue('taken'));
      act(() => result.current.commitCollectionRename());
      expect(m.toast.error).toHaveBeenCalledWith('A collection named "taken" already exists');
      expect(useCollectionStore.getState().collections[0]?.name).toBe('Col');
    });

    it('ignores a blank name and just leaves rename mode', () => {
      const { result } = setup();
      act(() => result.current.startCollectionRename('c1', 'Col'));
      act(() => result.current.setCollectionRenameValue('   '));
      act(() => result.current.commitCollectionRename());
      expect(useCollectionStore.getState().collections[0]?.name).toBe('Col');
      expect(result.current.renamingCollectionId).toBeNull();
    });
  });

  describe('item rename', () => {
    it('rejects a name colliding with a sibling', () => {
      const { result } = setup();
      act(() => result.current.startItemRename('i1', 'Old'));
      act(() => result.current.setItemRenameValue('Other'));
      act(() => result.current.commitItemRename('c1', 'i1'));
      expect(m.toast.error).toHaveBeenCalledWith(
        'An item named "Other" already exists at this level'
      );
      expect(useCollectionStore.getState().collections[0]?.items[0]?.name).toBe('Old');
      expect(result.current.renamingItemId).toBeNull();
    });

    it('renames a folder (no request) without touching request fields', () => {
      const { result } = setup();
      act(() => result.current.setItemRenameValue('Folder 2'));
      act(() => result.current.commitItemRename('c1', 'f1'));
      const folder = useCollectionStore.getState().collections[0]?.items[2];
      expect(folder?.name).toBe('Folder 2');
      expect(folder?.request).toBeUndefined();
    });

    it('renames a nested request and leaves unrelated tabs untouched', () => {
      useRequestStore.getState().openTab(request, { savedRequestId: 'other-item' });
      const before = useRequestStore.getState().tabs;
      const { result } = setup();
      act(() => result.current.setItemRenameValue('Deeper'));
      act(() => result.current.commitItemRename('c1', 'i3'));
      const folder = useCollectionStore.getState().collections[0]?.items[2];
      expect(folder?.items?.[0]?.request?.name).toBe('Deeper');
      expect(useRequestStore.getState().tabs).toBe(before);
    });

    it('ignores a blank item name', () => {
      const { result } = setup();
      act(() => result.current.setItemRenameValue(' '));
      act(() => result.current.commitItemRename('c1', 'i1'));
      expect(useCollectionStore.getState().collections[0]?.items[0]?.name).toBe('Old');
    });

    it('does not throw when the collection cannot be found', () => {
      const { result } = setup();
      act(() => result.current.setItemRenameValue('X'));
      expect(() => act(() => result.current.commitItemRename('missing', 'i1'))).not.toThrow();
    });
  });

  describe('export', () => {
    it('does nothing when the collection no longer exists', async () => {
      const { result } = setup();
      await act(() => result.current.handleExportCollection('nope', 'insomnia'));
      expect(m.downloadJSON).not.toHaveBeenCalled();
      expect(result.current.exportPrompt).toBeNull();
    });

    it('prompts instead of exporting when the collection holds inline secrets', async () => {
      m.countSecrets.mockReturnValue(3);
      const { result } = setup();
      await act(() => result.current.handleExportCollection('c1', 'insomnia'));
      expect(result.current.exportPrompt).toMatchObject({ format: 'insomnia', secretCount: 3 });
      expect(m.downloadJSON).not.toHaveBeenCalled();
    });

    it('exports insomnia with every warning line listed in the toast', async () => {
      m.getCollectionExportWarnings.mockReturnValue(['w1', 'w2', 'w3']);
      const { result } = setup();
      await act(() => result.current.handleExportCollection('c1', 'insomnia'));
      expect(m.toast.warning).toHaveBeenCalledWith(
        'Insomnia export: 3 warnings',
        expect.objectContaining({ description: '• w1\n• w2\n• w3' })
      );
      expect(m.downloadJSON).toHaveBeenCalledWith({ insomnia: true }, 'Col.insomnia.json');
    });

    it('shows a single warning without a suffix for opencollection', async () => {
      m.getCollectionExportWarnings.mockReturnValue(['only']);
      const { result } = setup();
      await act(() => result.current.handleExportCollection('c1', 'opencollection'));
      expect(m.toast.warning).toHaveBeenCalledWith(
        'OpenCollection export: only',
        expect.not.objectContaining({ description: expect.anything() })
      );
      expect(m.downloadText).toHaveBeenCalledWith(
        'yaml',
        'Col.opencollection.yaml',
        'application/x-yaml'
      );
    });

    it('stops after a failed Postman v2.1 save, skipping the workflow warning', async () => {
      m.savePostmanV21Export.mockReturnValue(false);
      useWorkflowStore.setState({
        workflows: [{ ...useWorkflowStore.getState().createNewWorkflow('W', 'c1'), id: 'w' }],
      });
      const { result } = setup();
      await act(() => result.current.performExport(col(), 'postman-v21'));
      expect(m.toast.warning).not.toHaveBeenCalled();
    });

    it('warns about omitted workflows after a successful Postman v2.1 save (singular)', async () => {
      m.savePostmanV21Export.mockReturnValue(true);
      useWorkflowStore.setState({
        workflows: [{ ...useWorkflowStore.getState().createNewWorkflow('W', 'c1'), id: 'w' }],
      });
      const { result } = setup();
      await act(() => result.current.performExport(col(), 'postman-v21'));
      expect(m.toast.warning).toHaveBeenCalledWith(
        `This export format doesn't support workflows — 1 workflow in "Col" was not included.`
      );
    });

    it('pluralises the omitted-workflow warning', async () => {
      m.savePostmanV21Export.mockReturnValue(true);
      useWorkflowStore.setState({
        workflows: [
          { id: 'w', collectionId: 'c1' } as never,
          { id: 'w2', collectionId: 'c1' } as never,
          { id: 'w3', collectionId: 'other' } as never,
        ],
      });
      const { result } = setup();
      await act(() => result.current.performExport(col(), 'postman-v21'));
      expect(m.toast.warning).toHaveBeenCalledWith(
        `This export format doesn't support workflows — 2 workflows in "Col" were not included.`
      );
    });

    it('passes the replace prompt to the Postman v3 exporter and stops when it fails', async () => {
      m.savePostmanV3Export.mockResolvedValue(false);
      const { result } = setup();
      await act(() => result.current.performExport(col(), 'postman-v3'));
      expect(m.savePostmanV3Export).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'c1' }),
        expect.objectContaining({ confirmReplace: expect.any(Function) })
      );
    });

    it('answers the Postman v3 overwrite prompt through confirmReplace', async () => {
      let answer: Promise<boolean> | undefined;
      m.savePostmanV3Export.mockImplementation(
        async (
          _c: unknown,
          opts: { confirmReplace: (a: string, b: string) => Promise<boolean> }
        ) => {
          answer = opts.confirmReplace('folder', '/dir');
          return answer;
        }
      );
      const { result } = setup();
      let done: Promise<void> | undefined;
      act(() => {
        done = result.current.performExport(col(), 'postman-v3');
      });
      await vi.waitFor(() =>
        expect(result.current.replacePrompt).toMatchObject({
          folderName: 'folder',
          directory: '/dir',
        })
      );
      act(() => result.current.answerReplace(true));
      await act(async () => {
        await done;
      });
      expect(await answer).toBe(true);
      expect(result.current.replacePrompt).toBeNull();
    });

    it('resolves a superseded replace prompt as "no"', async () => {
      const answers: Promise<boolean>[] = [];
      m.savePostmanV3Export.mockImplementation(
        async (
          _c: unknown,
          opts: { confirmReplace: (a: string, b: string) => Promise<boolean> }
        ) => {
          answers.push(opts.confirmReplace('a', '/a'));
          answers.push(opts.confirmReplace('b', '/b'));
          return true;
        }
      );
      const { result } = setup();
      await act(() => result.current.performExport(col(), 'postman-v3'));
      expect(await answers[0]).toBe(false);
      expect(result.current.replacePrompt).toMatchObject({ folderName: 'b', directory: '/b' });
      act(() => result.current.answerReplace(false));
      expect(await answers[1]).toBe(false);
    });

    it('answerReplace with no pending prompt is a no-op', () => {
      const { result } = setup();
      expect(() => act(() => result.current.answerReplace(true))).not.toThrow();
    });

    describe('har and openapi', () => {
      it('downloads a HAR file', async () => {
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'har'));
        expect(m.exportCollectionAsHar).toHaveBeenCalled();
        expect(m.downloadJSON).toHaveBeenCalledWith({ log: {} }, 'Col.har');
        expect(m.toast.warning).not.toHaveBeenCalled();
      });

      it('downloads OpenAPI and lists every warning in the toast', async () => {
        m.exportCollectionAsOpenApi.mockReturnValueOnce({
          data: { openapi: '3.0.0' },
          warnings: ['first warning', 'second', 'third'],
        });
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'openapi'));
        expect(m.downloadJSON).toHaveBeenCalledWith({ openapi: '3.0.0' }, 'Col.openapi.json');
        expect(m.toast.warning).toHaveBeenCalledWith(
          'OpenAPI export: 3 warnings',
          expect.objectContaining({ description: '• first warning\n• second\n• third' })
        );
      });
    });

    describe('bruno', () => {
      it('stops when the exporter does not produce a directory', async () => {
        m.exportBrunoCollection.mockResolvedValue({ kind: 'file' });
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(m.downloadBlob).not.toHaveBeenCalled();
      });

      it('scopes environments to the collection and downloads a zip on web', async () => {
        useEnvironmentStore.setState({
          environments: [
            { id: 'e1', name: 'mine', collectionId: 'c1', variables: [] },
            { id: 'e2', name: 'theirs', collectionId: 'c2', variables: [] },
          ] as never,
        });
        m.exportBrunoCollection.mockResolvedValue({
          kind: 'directory',
          entries: [{ path: 'a.bru' }],
          warnings: [],
        });
        m.zipEntries.mockResolvedValue(new Blob(['z']));
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        const opts = m.exportBrunoCollection.mock.calls[0]?.[1] as unknown as {
          environments: { id: string }[];
        };
        expect(opts.environments.map((e) => e.id)).toEqual(['e1']);
        expect(m.downloadBlob).toHaveBeenCalledWith(
          expect.any(Blob),
          'Col.bruno.zip',
          'application/zip'
        );
        useEnvironmentStore.setState({ environments: [] });
      });

      it('appends a warnings summary after the zip download', async () => {
        m.exportBrunoCollection.mockResolvedValue({
          kind: 'directory',
          entries: [],
          warnings: [{ message: 'first' }, { message: 'second' }],
        });
        m.zipEntries.mockResolvedValue(new Blob(['z']));
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(m.toast.warning).toHaveBeenCalledWith(
          'Bruno export: 2 warnings',
          expect.objectContaining({ description: '• first\n• second' })
        );
      });

      it('shows a single Bruno warning without a suffix', async () => {
        m.exportBrunoCollection.mockResolvedValue({
          kind: 'directory',
          entries: [],
          warnings: [{ message: 'solo' }],
        });
        m.zipEntries.mockResolvedValue(new Blob(['z']));
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(m.toast.warning).toHaveBeenCalledWith('Bruno export: solo', expect.any(Object));
      });

      const desktop = (overrides: Record<string, unknown> = {}) => ({
        collections: {
          selectDirectory: vi.fn().mockResolvedValue({ canceled: false, filePaths: ['/out'] }),
          inspectExportTarget: vi.fn().mockResolvedValue({ exists: false, nonEmpty: false }),
          saveBrunoToDirectory: vi.fn().mockResolvedValue({ success: true }),
          ...overrides,
        },
      });
      const dirExport = {
        kind: 'directory',
        entries: [
          { relativePath: 'bruno.json', content: '{}' },
          { relativePath: 'folder/b.bru', content: 'b' },
        ],
        warnings: [],
      };

      const written = [
        { relativePath: `${col().name}/bruno.json`, content: '{}' },
        { relativePath: `${col().name}/folder/b.bru`, content: 'b' },
      ];

      it('writes into a folder named after the collection inside the picked one', async () => {
        const api = desktop();
        m.getElectronAPI.mockReturnValue(api);
        m.exportBrunoCollection.mockResolvedValue(dirExport);
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(api.collections.saveBrunoToDirectory).toHaveBeenCalledWith(written, '/out');
        expect(m.toast.success).toHaveBeenCalledWith(`Exported 2 files to /out/${col().name}`);
        expect(m.downloadBlob).not.toHaveBeenCalled();
      });

      it.each([true, false])(
        'asks before replacing an earlier export (answer: %s)',
        async (yes) => {
          const api = desktop({
            inspectExportTarget: vi.fn().mockResolvedValue({ exists: true, nonEmpty: true }),
          });
          m.getElectronAPI.mockReturnValue(api);
          m.exportBrunoCollection.mockResolvedValue(dirExport);
          const { result } = setup();
          let exporting: Promise<void> | undefined;
          act(() => {
            exporting = result.current.performExport(col(), 'bruno' as never);
          });
          await waitFor(() =>
            expect(result.current.replacePrompt).toEqual({
              folderName: col().name,
              directory: '/out',
              files: 'Bruno files',
            })
          );
          await act(async () => {
            result.current.answerReplace(yes);
            await exporting;
          });
          if (yes) {
            expect(api.collections.saveBrunoToDirectory).toHaveBeenCalledWith(written, '/out', {
              replace: { layout: 'bruno', subdir: col().name },
            });
          } else {
            expect(api.collections.saveBrunoToDirectory).not.toHaveBeenCalled();
          }
        }
      );

      it('stops when the directory picker is cancelled', async () => {
        const api = desktop({
          selectDirectory: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
        });
        m.getElectronAPI.mockReturnValue(api);
        m.exportBrunoCollection.mockResolvedValue(dirExport);
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(api.collections.saveBrunoToDirectory).not.toHaveBeenCalled();
      });

      it('stops when the picker returns no path', async () => {
        const api = desktop({
          selectDirectory: vi.fn().mockResolvedValue({ canceled: false, filePaths: [] }),
        });
        m.getElectronAPI.mockReturnValue(api);
        m.exportBrunoCollection.mockResolvedValue(dirExport);
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(api.collections.saveBrunoToDirectory).not.toHaveBeenCalled();
      });

      it('surfaces the save error', async () => {
        const api = desktop({
          saveBrunoToDirectory: vi.fn().mockResolvedValue({ success: false, error: 'disk full' }),
        });
        m.getElectronAPI.mockReturnValue(api);
        m.exportBrunoCollection.mockResolvedValue(dirExport);
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(m.toast.error).toHaveBeenCalledWith('disk full');
        expect(m.toast.success).not.toHaveBeenCalled();
      });

      it('falls back to a generic message when the save error is empty', async () => {
        const api = desktop({
          saveBrunoToDirectory: vi.fn().mockResolvedValue({ success: false }),
        });
        m.getElectronAPI.mockReturnValue(api);
        m.exportBrunoCollection.mockResolvedValue(dirExport);
        const { result } = setup();
        await act(() => result.current.performExport(col(), 'bruno' as never));
        expect(m.toast.error).toHaveBeenCalledWith('Bruno export failed');
      });
    });
  });

  describe('duplicate', () => {
    it('adds a copy with a unique name and copies broker credentials', () => {
      const { result } = setup();
      act(() => result.current.handleDuplicateCollection('c1'));
      const all = useCollectionStore.getState().collections;
      expect(all).toHaveLength(2);
      expect(all[1]?.name).not.toBe('Col');
      expect(m.copyBrokerPresetSecrets).toHaveBeenCalled();
    });

    it('does nothing for an unknown collection', () => {
      const { result } = setup();
      act(() => result.current.handleDuplicateCollection('nope'));
      expect(useCollectionStore.getState().collections).toHaveLength(1);
    });

    it('reports a credential copy failure', async () => {
      m.copyBrokerPresetSecrets.mockRejectedValue(new Error('x'));
      const { result } = setup();
      act(() => result.current.handleDuplicateCollection('c1'));
      await vi.waitFor(() => expect(m.toast.error).toHaveBeenCalledWith('dup-failed'));
    });
  });

  describe('mock server toggle', () => {
    const mockApi = (overrides: Record<string, unknown> = {}) => ({
      mock: {
        start: vi.fn().mockResolvedValue({
          ok: true,
          status: { running: true, collectionId: 'c1', baseUrl: 'http://m', routeCount: 1 },
        }),
        stop: vi.fn().mockResolvedValue({ ok: true, status: { running: false } }),
        ...overrides,
      },
    });
    const withHistory = () =>
      useHistoryStore.setState({
        history: [
          {
            id: 'h1',
            request,
            response: { status: 200, statusText: 'OK', headers: {}, body: '{}', time: 1, size: 2 },
            timestamp: 1,
          },
        ] as never,
      });

    afterEach(() => useHistoryStore.setState({ history: [] }));

    it('refuses on web', async () => {
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(m.toast.error).toHaveBeenCalledWith(
        'Mock server is only available in the desktop app'
      );
    });

    it('stops a running server for this collection', async () => {
      const api = mockApi();
      m.getElectronAPI.mockReturnValue(api);
      useMockStore.setState({ status: { running: true, collectionId: 'c1' } });
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(api.mock.stop).toHaveBeenCalled();
      expect(m.toast.success).toHaveBeenCalledWith('Mock server stopped');
      expect(useMockStore.getState().routes).toEqual([]);
    });

    it('reports a stop failure', async () => {
      const api = mockApi({ stop: vi.fn().mockResolvedValue({ ok: false, error: 'busy' }) });
      m.getElectronAPI.mockReturnValue(api);
      useMockStore.setState({ status: { running: true, collectionId: 'c1' } });
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(m.toast.error).toHaveBeenCalledWith('Failed to stop mock server: busy');
    });

    it('returns quietly when the collection is gone', async () => {
      const api = mockApi();
      m.getElectronAPI.mockReturnValue(api);
      const { result } = setup();
      await act(() => result.current.handleToggleMock('ghost'));
      expect(api.mock.start).not.toHaveBeenCalled();
      expect(m.toast.warning).not.toHaveBeenCalled();
    });

    it('warns when there is nothing to mock', async () => {
      const api = mockApi();
      m.getElectronAPI.mockReturnValue(api);
      useCollectionStore.setState({ collections: [col({ items: [] })] });
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(m.toast.warning).toHaveBeenCalledWith(
        'No HTTP requests or OpenAPI spec to mock in this collection'
      );
      expect(api.mock.start).not.toHaveBeenCalled();
    });

    it('starts from history routes and describes the route count', async () => {
      const api = mockApi();
      m.getElectronAPI.mockReturnValue(api);
      withHistory();
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(api.mock.start).toHaveBeenCalledWith(
        expect.objectContaining({ collectionId: 'c1', routes: expect.any(Array) })
      );
      expect(m.toast.success).toHaveBeenCalledWith(
        'Mock server running at http://m',
        expect.objectContaining({
          description: '1 recorded · 2 without a recorded response, answering with a placeholder',
        })
      );
    });

    it('says how many routes have no recorded response', async () => {
      const api = mockApi();
      m.getElectronAPI.mockReturnValue(api);
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(m.toast.success).toHaveBeenCalledWith(
        'Mock server running at http://m',
        expect.objectContaining({
          description: '0 recorded · 3 without a recorded response, answering with a placeholder',
        })
      );
      expect(useMockStore.getState().routes.map((route) => route.stub)).toEqual([true, true, true]);
      // Only the renderer needs to know.
      expect(api.mock.start.mock.calls[0]?.[0].routes[0]).not.toHaveProperty('stub');
    });

    it('reports a start failure', async () => {
      const api = mockApi({ start: vi.fn().mockResolvedValue({ ok: false, error: 'EADDRINUSE' }) });
      m.getElectronAPI.mockReturnValue(api);
      withHistory();
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(m.toast.error).toHaveBeenCalledWith('Failed to start mock server: EADDRINUSE');
    });

    it('merges spec routes and reports the history/spec split', async () => {
      const api = mockApi();
      m.getElectronAPI.mockReturnValue(api);
      useCollectionStore.setState({
        collections: [col({ items: [], contractSpec: { source: 'inline' } as never })],
      });
      m.loadContractSpec.mockResolvedValue({
        ok: true,
        spec: {
          openapi: '3.0.0',
          info: { title: 't', version: '1' },
          paths: { '/pets': { get: { responses: { '200': { description: 'ok' } } } } },
        },
      });
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(m.toast.success).toHaveBeenCalledWith(
        'Mock server running at http://m',
        expect.objectContaining({ description: '0 recorded · 1 from the spec' })
      );
    });

    it('warns when the attached spec fails to load but continues with history', async () => {
      const api = mockApi();
      m.getElectronAPI.mockReturnValue(api);
      useCollectionStore.setState({
        collections: [col({ contractSpec: { source: 'inline' } as never })],
      });
      m.loadContractSpec.mockResolvedValue({ ok: false, error: 'bad yaml' });
      withHistory();
      const { result } = setup();
      await act(() => result.current.handleToggleMock('c1'));
      expect(m.toast.warning).toHaveBeenCalledWith(
        'Attached OpenAPI spec failed to load: bad yaml'
      );
      expect(api.mock.start).toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('just closes the dialog when nothing is selected', async () => {
      const { result } = setup();
      act(() => result.current.setDeleteDialogOpen(true));
      await act(() => result.current.handleConfirmDelete());
      expect(m.deleteCollectionWithCleanup).not.toHaveBeenCalled();
      expect(result.current.deleteDialogOpen).toBe(false);
    });

    it('reports a failed delete and keeps the selection', async () => {
      m.deleteCollectionWithCleanup.mockResolvedValue({ success: false, error: 'locked' });
      const { result } = setup();
      act(() => result.current.setCollectionToDelete('c1'));
      await act(() => result.current.handleConfirmDelete());
      expect(m.toast.error).toHaveBeenCalledWith('Collection was not deleted', {
        description: 'locked',
      });
      expect(result.current.collectionToDelete).toBe('c1');
    });

    it('offers undo with restore/finalize when the delete is undoable', async () => {
      const undo = { restore: vi.fn(), finalize: vi.fn() };
      m.deleteCollectionWithCleanup.mockResolvedValue({ success: true, undo });
      const { result } = setup();
      act(() => result.current.setCollectionToDelete('c1'));
      await act(() => result.current.handleConfirmDelete());
      expect(m.toast.success).toHaveBeenCalledWith('Deleted "Col"', {
        action: { label: 'Undo', onClick: undo.restore },
        onDismiss: undo.finalize,
        onAutoClose: undo.finalize,
      });
      expect(result.current.collectionToDelete).toBeNull();
    });

    it('uses a generic label when the name is unknown and no undo exists', async () => {
      useCollectionStore.setState({ collections: [] });
      m.deleteCollectionWithCleanup.mockResolvedValue({ success: true });
      const { result } = setup();
      act(() => result.current.setCollectionToDelete('gone'));
      await act(() => result.current.handleConfirmDelete());
      expect(m.toast.success).toHaveBeenCalledWith('Collection deleted');
    });
  });

  describe('directory picker, git and sync', () => {
    it('opens the directory picker in the requested mode for a collection', () => {
      const { result } = setup();
      act(() => result.current.openDirectoryPicker('save', 'c1'));
      expect(result.current.directoryPickerMode).toBe('save');
      expect(result.current.saveCollectionId).toBe('c1');
      expect(result.current.directoryPickerOpen).toBe(true);
    });

    it('only opens git for file-backed collections', () => {
      const { result } = setup();
      act(() => result.current.handleOpenGit(col()));
      expect(result.current.gitTarget).toBeNull();
      useFileCollectionStore.setState({
        fileCollections: { c1: { directoryPath: '/repo' } } as never,
      });
      act(() => result.current.handleOpenGit(col()));
      expect(result.current.gitTarget).toMatchObject({ directoryPath: '/repo' });
    });

    it('Sync to disk asks an open question again instead of saving over the files', async () => {
      const { result } = setup();
      useFileCollectionStore.setState({
        fileCollections: { c1: { directoryPath: '/repo', syncState: 'conflict' } } as never,
        conflicts: [{ collectionId: 'c1', hidden: true }] as never,
      });
      m.syncFileCollection.mockClear();
      await act(() => result.current.handleSyncCollection('c1'));
      expect(m.syncFileCollection).not.toHaveBeenCalled();
      expect(useFileCollectionStore.getState().conflicts).toEqual([
        { collectionId: 'c1', hidden: false },
      ]);
      useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    });

    it('Sync to disk looks for a missing folder instead of saving into it', async () => {
      const { result } = setup();
      useFileCollectionStore.setState({
        fileCollections: { c1: { directoryPath: '/repo', folderMissing: true } } as never,
      });
      m.syncFileCollection.mockClear();
      m.relinkFolder.mockResolvedValueOnce('still missing').mockResolvedValueOnce(null);
      await act(() => result.current.handleSyncCollection('c1'));
      expect(m.relinkFolder).toHaveBeenCalledWith('c1', '/repo');
      expect(m.toast.error).toHaveBeenCalledWith('Collection sync failed', {
        description: 'still missing',
      });
      m.toast.error.mockClear();
      await act(() => result.current.handleSyncCollection('c1'));
      expect(m.toast.error).not.toHaveBeenCalled();
      expect(m.syncFileCollection).not.toHaveBeenCalled();
      useFileCollectionStore.setState({ fileCollections: {} });
    });

    it('toasts a sync failure only on failure', async () => {
      m.syncFileCollection.mockResolvedValueOnce({ success: true });
      const { result } = setup();
      await act(() => result.current.handleSyncCollection('c1'));
      expect(m.toast.error).not.toHaveBeenCalled();
      m.syncFileCollection.mockResolvedValueOnce({ success: false, error: 'conflict' });
      await act(() => result.current.handleSyncCollection('c1'));
      expect(m.toast.error).toHaveBeenCalledWith('Collection sync failed', {
        description: 'conflict',
      });
    });
  });
});
