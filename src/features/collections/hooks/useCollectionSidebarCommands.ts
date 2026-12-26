import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { deleteCollectionWithCleanup } from '@/features/collections/lib/deleteCollection';
import { loadContractSpec } from '@/features/contracts/lib/specLoader';
import { countCollectionInlineSecrets } from '@/lib/shared/collection-secret-redaction';
import { getElectronAPI } from '@/lib/shared/platform';
import { openCollectionInExplorer } from '@/store/lib/fileCollectionShell';
import { showConflicts } from '@/store/lib/folderConflicts';
import { relinkFolder } from '@/store/lib/relinkFolder';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { syncFileCollection, useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useMockStore } from '@/store/useMockStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { Collection, CollectionItem, MockRoute, OpenAPIDocument } from '@/types';
import type { RunnerScope } from '../components/CollectionRunnerDialog';
import type { SettingsTarget } from '../components/CollectionSettingsDialog';
import type { ExportFormat } from '../components/SidebarCollectionsPanel';
import { copyBrokerPresetSecrets, DUPLICATE_CREDENTIALS_FAILED } from '../lib/brokerPresets';
import { duplicateCollection } from '../lib/itemFactory';
import { isNameTaken, siblingNamesOfItem, uniqueName } from '../lib/names';

/** One toast per export that lists every warning line (each names its items, #909). */
async function showExportWarnings(warnings: readonly string[], label: string): Promise<void> {
  const { formatExportWarningsToast } = await import('../lib/exportWarnings');
  const formatted = formatExportWarningsToast(warnings, label);
  if (!formatted) return;
  toast.warning(formatted.title, {
    ...(formatted.description
      ? { description: formatted.description, descriptionClassName: 'whitespace-pre-line' }
      : {}),
    // Long enough to read a list of names.
    duration: 10_000,
  });
}

function findItemById(items: CollectionItem[], id: string): CollectionItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const nested = item.items ? findItemById(item.items, id) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

export interface ExportPrompt {
  collection: Collection;
  format: ExportFormat;
  secretCount: number;
}

/**
 * Owns the command side of the collection sidebar. Rendering components receive
 * only explicit callbacks, which keeps persistence, export, file, Git and
 * destructive behavior out of the sidebar shell.
 */
export function useCollectionSidebarCommands() {
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [collectionToDelete, setCollectionToDelete] = useState<string | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null);
  const [docsCollection, setDocsCollection] = useState<Collection | null>(null);
  const [gitTarget, setGitTarget] = useState<{
    collection: Collection;
    directoryPath: string;
  } | null>(null);
  const [exportPrompt, setExportPrompt] = useState<ExportPrompt | null>(null);
  const [directoryPickerOpen, setDirectoryPickerOpen] = useState(false);
  const [directoryPickerMode, setDirectoryPickerMode] = useState<'open' | 'save' | 'clone'>('open');
  const [saveCollectionId, setSaveCollectionId] = useState<string | undefined>();
  const [renamingCollectionId, setRenamingCollectionId] = useState<string | null>(null);
  const [collectionRenameValue, setCollectionRenameValue] = useState('');
  const collectionRenameRef = useRef<HTMLInputElement>(null);
  const collectionRenameValueRef = useRef(collectionRenameValue);
  collectionRenameValueRef.current = collectionRenameValue;
  const [renamingItemId, setRenamingItemId] = useState<string | null>(null);
  const [itemRenameValue, setItemRenameValue] = useState('');
  const itemRenameRef = useRef<HTMLInputElement>(null);
  const itemRenameValueRef = useRef(itemRenameValue);
  itemRenameValueRef.current = itemRenameValue;
  const [runnerScope, setRunnerScope] = useState<RunnerScope | null>(null);
  // Folder export (Postman v3, Bruno) overwrite prompt: the export awaits the dialog's answer.
  const [replacePrompt, setReplacePrompt] = useState<{
    folderName: string;
    directory: string;
    /** Which files the export would replace, for the prompt. */
    files: string;
  } | null>(null);
  const replaceResolverRef = useRef<((replace: boolean) => void) | null>(null);
  const confirmReplace = useCallback(
    (
      folderName: string,
      directory: string,
      files = 'Postman request, example and definition files'
    ) =>
      new Promise<boolean>((resolve) => {
        replaceResolverRef.current?.(false);
        replaceResolverRef.current = resolve;
        setReplacePrompt({ folderName, directory, files });
      }),
    []
  );
  const answerReplace = useCallback((replace: boolean) => {
    replaceResolverRef.current?.(replace);
    replaceResolverRef.current = null;
    setReplacePrompt(null);
  }, []);

  const startCollectionRename = useCallback((id: string, name: string) => {
    setRenamingCollectionId(id);
    setCollectionRenameValue(name);
    setTimeout(() => setTimeout(() => collectionRenameRef.current?.select(), 0), 0);
  }, []);

  const handleNewCollection = useCallback(() => {
    const store = useCollectionStore.getState();
    const collection = store.createNewCollection(
      uniqueName(
        'New Collection',
        store.collections.map((item) => item.name)
      )
    );
    store.addCollection(collection);
    startCollectionRename(collection.id, collection.name);
  }, [startCollectionRename]);

  const commitCollectionRename = useCallback(() => {
    const name = collectionRenameValueRef.current.trim();
    if (renamingCollectionId && name) {
      const store = useCollectionStore.getState();
      const otherNames = store.collections
        .filter((collection) => collection.id !== renamingCollectionId)
        .map((collection) => collection.name);
      if (isNameTaken(name, otherNames)) toast.error(`A collection named "${name}" already exists`);
      else store.updateCollection(renamingCollectionId, { name });
    }
    setRenamingCollectionId(null);
  }, [renamingCollectionId]);

  const startItemRename = useCallback((itemId: string, name: string) => {
    setRenamingItemId(itemId);
    setItemRenameValue(name);
    setTimeout(() => setTimeout(() => itemRenameRef.current?.select(), 0), 0);
  }, []);

  const commitItemRename = useCallback((collectionId: string, itemId: string) => {
    const name = itemRenameValueRef.current.trim();
    const store = useCollectionStore.getState();
    const collection = store.getCollectionById(collectionId);
    if (name) {
      if (collection && isNameTaken(name, siblingNamesOfItem(collection, itemId)))
        toast.error(`An item named "${name}" already exists at this level`);
      else {
        // Save-back writes `request.name` over `item.name`, so a rename that only
        // touched `item.name` would be reverted by the next save of a bound tab.
        const item = collection ? findItemById(collection.items, itemId) : undefined;
        store.updateCollectionItem(collectionId, itemId, {
          name,
          ...(item?.request ? { request: { ...item.request, name } } : {}),
        });
        useRequestStore.setState((state) =>
          state.tabs.some((tab) => tab.savedRequestId === itemId)
            ? {
                tabs: state.tabs.map((tab) =>
                  tab.savedRequestId === itemId
                    ? { ...tab, request: { ...tab.request, name } }
                    : tab
                ),
              }
            : state
        );
      }
    }
    setRenamingItemId(null);
  }, []);

  const warnAboutOmittedWorkflows = useCallback((collection: Collection) => {
    const count = useWorkflowStore
      .getState()
      .workflows.filter((workflow) => workflow.collectionId === collection.id).length;
    if (count > 0)
      toast.warning(
        `This format cannot hold workflows: ${count} workflow${count === 1 ? '' : 's'} in "${collection.name}" ${count === 1 ? 'was' : 'were'} not exported.`
      );
  }, []);

  const performExport = useCallback(
    async (collection: Collection, format: ExportFormat) => {
      // Loaded on demand: the exporters are not needed to start the app.
      const {
        downloadJSON,
        downloadText,
        exportToInsomnia,
        exportToOpenCollection,
        getCollectionExportWarnings,
      } = await import('@/features/collections/lib/exporters');
      const { savePostmanV3Export, savePostmanV21Export } = await import('../lib/postmanV3Export');
      // Postman v2.1 / v3 show the structured export report instead.
      if (format === 'insomnia' || format === 'opencollection') {
        const warnings = getCollectionExportWarnings(
          collection,
          format,
          useEnvironmentStore.getState().environments
        );
        await showExportWarnings(
          warnings,
          format === 'insomnia' ? 'Insomnia export' : 'OpenCollection export'
        );
      }
      if (format === 'postman-v21') {
        if (!savePostmanV21Export(collection)) return;
      } else if (format === 'postman-v3') {
        if (!(await savePostmanV3Export(collection, { confirmReplace }))) return;
      } else if (format === 'insomnia') {
        downloadJSON(exportToInsomnia(collection), `${collection.name}.insomnia.json`);
      } else if (format === 'opencollection') {
        downloadText(
          exportToOpenCollection(collection, useEnvironmentStore.getState().environments),
          `${collection.name}.opencollection.yaml`,
          'application/x-yaml'
        );
      } else if (format === 'har' || format === 'openapi') {
        const { exportCollectionAsHar, exportCollectionAsOpenApi } = await import(
          '../lib/specExports'
        );
        const har = format === 'har';
        const exported = har
          ? exportCollectionAsHar(collection)
          : exportCollectionAsOpenApi(collection);
        downloadJSON(exported.data, `${collection.name}.${har ? 'har' : 'openapi.json'}`);
        await showExportWarnings(exported.warnings, har ? 'HAR export' : 'OpenAPI export');
      } else {
        const { exportBrunoCollection } = await import('../lib/bruno-exporter');
        const exported = await exportBrunoCollection(collection, {
          // Only this collection's own environments — never other collections' or globals.
          environments: useEnvironmentStore
            .getState()
            .environments.filter((environment) => environment.collectionId === collection.id),
        });
        if (exported.kind !== 'directory') return;
        const { saveBrunoExport } = await import('../lib/saveBrunoExport');
        if (!(await saveBrunoExport(collection.name, exported.entries, confirmReplace))) return;
        const { summarizeBrunoExportWarnings } = await import('../lib/exportWarnings');
        await showExportWarnings(summarizeBrunoExportWarnings(exported.warnings), 'Bruno export');
      }
      warnAboutOmittedWorkflows(collection);
    },
    [confirmReplace, warnAboutOmittedWorkflows]
  );

  const handleExportCollection = useCallback(
    async (collectionId: string, format: ExportFormat) => {
      const collection = useCollectionStore.getState().getCollectionById(collectionId);
      if (!collection) return;
      const secretCount = countCollectionInlineSecrets(collection);
      if (secretCount > 0) {
        setExportPrompt({ collection, format, secretCount });
        return;
      }
      await performExport(collection, format);
    },
    [performExport]
  );

  const handleDuplicateCollection = useCallback((collectionId: string) => {
    const store = useCollectionStore.getState();
    const collection = store.getCollectionById(collectionId);
    if (!collection) return;
    const dup = duplicateCollection(
      collection,
      store.collections.map((item) => item.name)
    );
    store.addCollection(dup);
    // Kafka / MQTT presets: credentials follow the copy (#984).
    copyBrokerPresetSecrets(collection.items, dup.items).catch(() => {
      toast.error(DUPLICATE_CREDENTIALS_FAILED);
    });
  }, []);

  const handleToggleMock = useCallback(async (collectionId: string) => {
    const api = getElectronAPI();
    if (!api?.mock) {
      toast.error('The mock server needs the desktop app');
      return;
    }
    const mockStore = useMockStore.getState();
    if (mockStore.status.running && mockStore.status.collectionId === collectionId) {
      const result = await api.mock.stop();
      if (result.ok) {
        mockStore.setStatus(result.status);
        mockStore.setRoutes([]);
        toast.success('Mock server stopped');
      } else toast.error(`Failed to stop mock server: ${result.error}`);
      return;
    }
    const collection = useCollectionStore.getState().getCollectionById(collectionId);
    if (!collection) return;
    const { buildMockRoutes, buildMockRoutesFromSpec, mergeMockRoutes } = await import(
      '../lib/mockRoutes'
    );
    const historyRoutes = buildMockRoutes(collection, useHistoryStore.getState().history);
    let routes = historyRoutes;
    let specRoutes: MockRoute[] = [];
    if (collection.contractSpec) {
      const loaded = await loadContractSpec(collection.contractSpec);
      if (loaded.ok) {
        specRoutes = buildMockRoutesFromSpec(loaded.spec as OpenAPIDocument);
        routes = mergeMockRoutes(historyRoutes, specRoutes);
      } else toast.warning(`Attached OpenAPI spec failed to load: ${loaded.error}`);
    }
    if (routes.length === 0) {
      toast.warning('No HTTP requests or OpenAPI spec to mock in this collection');
      return;
    }
    const result = await api.mock.start({
      collectionId,
      routes: routes.map(({ stub: _stub, ...route }) => route),
    });
    if (!result.ok) {
      toast.error(`Failed to start mock server: ${result.error}`);
      return;
    }
    mockStore.setStatus(result.status);
    mockStore.setRoutes(
      routes.map(({ method, path, stub }) => ({ method, path, ...(stub ? { stub } : {}) }))
    );
    const stubs = routes.filter((route) => route.stub).length;
    const fromSpec = routes.filter((route) => specRoutes.includes(route)).length;
    const recorded = routes.length - stubs - fromSpec;
    toast.success(`Mock server running at ${result.status.baseUrl}`, {
      description: [
        ...(recorded > 0 ? [`${recorded} recorded`] : []),
        ...(fromSpec > 0 ? [`${fromSpec} from the spec`] : []),
        ...(stubs > 0
          ? [`${stubs} without a recorded response, answering with a placeholder`]
          : []),
      ].join(', '),
    });
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    if (collectionToDelete) {
      const name = useCollectionStore.getState().getCollectionById(collectionToDelete)?.name;
      const result = await deleteCollectionWithCleanup(collectionToDelete, { undoable: true });
      if (!result.success) {
        toast.error('Collection was not deleted', { description: result.error });
        return;
      }
      const { undo } = result;
      const label = name ? `Deleted "${name}"` : 'Collection deleted';
      if (undo) {
        toast.success(label, {
          action: { label: 'Undo', onClick: undo.restore },
          onDismiss: undo.finalize,
          onAutoClose: undo.finalize,
        });
      } else {
        toast.success(label);
      }
      setCollectionToDelete(null);
    }
    setDeleteDialogOpen(false);
  }, [collectionToDelete]);

  const openDirectoryPicker = useCallback(
    (mode: 'open' | 'save' | 'clone', collectionId?: string) => {
      setDirectoryPickerMode(mode);
      setSaveCollectionId(collectionId);
      setDirectoryPickerOpen(true);
    },
    []
  );

  const handleOpenGit = useCallback((collection: Collection) => {
    const directoryPath =
      useFileCollectionStore.getState().fileCollections[collection.id]?.directoryPath;
    if (directoryPath) setGitTarget({ collection, directoryPath });
  }, []);

  const handleSyncCollection = useCallback(async (collectionId: string) => {
    const info = useFileCollectionStore.getState().getFileInfo(collectionId);
    if (info?.syncState === 'conflict') {
      showConflicts(collectionId);
      return;
    }
    // A folder that is back holds what others changed meanwhile: load or ask, never save over it.
    const error = info?.folderMissing
      ? await relinkFolder(collectionId, info.directoryPath)
      : await syncFileCollection(collectionId).then((r) =>
          r.success ? null : (r.error ?? 'Save failed')
        );
    if (error) toast.error('Collection sync failed', { description: error });
  }, []);

  return {
    collectionRenameRef,
    collectionRenameValue,
    commitCollectionRename,
    commitItemRename,
    collectionToDelete,
    deleteDialogOpen,
    directoryPickerMode,
    directoryPickerOpen,
    docsCollection,
    exportPrompt,
    replacePrompt,
    answerReplace,
    gitTarget,
    handleConfirmDelete,
    handleDuplicateCollection,
    handleExportCollection,
    handleNewCollection,
    handleOpenGit,
    handleSyncCollection,
    handleToggleMock,
    itemRenameRef,
    itemRenameValue,
    openDirectoryPicker,
    performExport,
    renamingCollectionId,
    renamingItemId,
    runnerScope,
    saveCollectionId,
    setCollectionRenameValue,
    setCollectionToDelete,
    setDeleteDialogOpen,
    setDirectoryPickerOpen,
    setDocsCollection,
    setExportPrompt,
    setGitTarget,
    setRenamingCollectionId,
    setRenamingItemId,
    setItemRenameValue,
    setRunnerScope,
    setSettingsTarget,
    settingsTarget,
    startCollectionRename,
    startItemRename,
    openCollectionInExplorer,
  };
}
