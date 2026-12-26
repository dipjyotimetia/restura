import type { DeepLinkImportFormat } from '@shared/deep-link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { openBugReport } from '@/components/shared/BugReportHost';
import ClientHydration from '@/components/shared/ClientHydration';
import { CommandPaletteSkeleton } from '@/components/shared/CommandPaletteSkeleton';
import ConsoleDrawer from '@/components/shared/ConsoleDrawer';
import {
  EnvironmentAnnouncer,
  EnvironmentQuickSwitch,
} from '@/components/shared/EnvironmentQuickSwitch';
import { SaveToCollectionDialog } from '@/components/shared/LazySaveToCollectionDialog';
import { openBlankTab } from '@/components/shared/lib/openBlankTab';
import type { SectionId } from '@/components/shared/SettingsDrawer';
import Sidebar from '@/components/shared/Sidebar';
import { CLOSE_ACTIVE_TAB_EVENT, moveTab, TabBar } from '@/components/shared/TabBar';
import TopBar from '@/components/shared/TopBar';
import { MAIN_CONTENT_ID } from '@/components/ui/app-frame';
import { motion } from '@/components/ui/motion';
import { useAiChatStore } from '@/features/ai/store';
import { ReplaceNewerDialog } from '@/features/collections/components/ReplaceNewerDialog';
import { saveToCollectionBlockedReason } from '@/features/collections/lib/collectable';
import { canSaveTab, saveTabBackToCollection } from '@/features/collections/lib/saveBack';
import { useRevealCollection } from '@/features/collections/lib/treeEvents';
import { CookieManagerHost } from '@/features/http/components/CookieManager/CookieManagerHost';
import { queueAutoSend } from '@/features/http/lib/autoSend';
import { setActiveHttpUrl } from '@/features/http/lib/setActiveHttpUrl';
import { useShareLinkImport } from '@/features/share/hooks/useShareLinkImport';
import { type Keybinding, useKeybindings } from '@/hooks/useKeybindings';
import { useNarrowWorkspace, useSidebarOverlay } from '@/hooks/useNarrowWorkspace';
import { usePaletteShortcut } from '@/hooks/usePaletteShortcut';
import { useSettingsSection } from '@/hooks/useSettingsSection';
import { useStoreHydration } from '@/hooks/useStoreHydration';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { takeDeferredCommand } from '@/lib/shared/deferredCommand';
import { LazyDialogFallback, lazyComponent, whenIdle } from '@/lib/shared/lazyComponent';
import { isModalOpen } from '@/lib/shared/modal';
import { isElectron, onMenuEvent } from '@/lib/shared/platform';
import { shortcutCombo } from '@/lib/shared/shortcuts';
import { requestUrlFocus } from '@/lib/shared/urlFocus';
import { readPristineHttpTabId, useActiveTabField } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { RequestMode } from '@/types';
import { DEMO_REQUEST_URL, FirstRunWelcome } from './components/FirstRunWelcome';
import { NoOpenTabs } from './components/NoOpenTabs';
import { RequestWorkspace } from './components/RequestWorkspace';
import { clampSidebarWidth, SidebarResizeHandle } from './components/SidebarResizeHandle';
import { WindowFileDrop } from './components/WindowFileDrop';
import { useFirstRunWelcome } from './useFirstRunWelcome';

const PALETTE_NO_SEND_MODES: ReadonlySet<RequestMode> = new Set([
  'websocket',
  'socketio',
  'kafka',
  'mqtt',
]);

const ChatPanel = lazyComponent(() => import('@/features/ai/components/ChatPanel'));
const CommandPalette = lazyComponent(
  () => import('@/components/shared/CommandPalette'),
  <CommandPaletteSkeleton />
);
const SettingsDrawer = lazyComponent(
  () => import('@/components/shared/SettingsDrawer'),
  <LazyDialogFallback label="Loading settings…" />
);
const EnvironmentManager = lazyComponent(
  () => import('@/features/environments/components/EnvironmentManager')
);
const ImportDialog = lazyComponent(() => import('@/components/shared/ImportDialog'));

export default function Home() {
  const [envManagerOpen, setEnvManagerOpen] = useState(false);
  const { open: settingsOpen, section, openSettings, closeSettings } = useSettingsSection();
  const [paletteOpen, setPaletteOpen] = useState(() => takeDeferredCommand('palette'));
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [importDialogLoaded, setImportDialogLoaded] = useState(false);
  const [droppedImportFile, setDroppedImportFile] = useState<File | null>(null);
  const [deepLinkImport, setDeepLinkImport] = useState<
    { url: string; format?: DeepLinkImportFormat } | undefined
  >();
  const [envManagerLoaded, setEnvManagerLoaded] = useState(false);
  const [saveDialogTabId, setSaveDialogTabId] = useState<string | null>(null);
  const isNarrowWorkspace = useNarrowWorkspace();
  // First run (web and desktop) shows the FirstRunWelcome screen in place of
  // the blank tab; the palette can bring it back.
  const { showWelcome, finishWelcome, openWelcome } = useFirstRunWelcome();

  const isHydrated = useStoreHydration();
  // Atomic selectors: the tab object is replaced on every request edit, so
  // subscribing to it would re-render the whole app shell per keystroke.
  const hasActiveTab = useActiveTabField((tab) => tab !== null);
  const scriptResult = useActiveTabField((tab) => tab?.scriptResult ?? null);
  const setScriptResult = useRequestStore((s) => s.setScriptResult);
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const aiPanelOpen = useAiChatStore((s) => s.panelOpen);
  const setAiPanelOpen = useAiChatStore((s) => s.setPanelOpen);
  // Same gate as the TopBar's AI button, so button and panel can never disagree.
  const enableAi = hasCapability('ai.basic');

  usePaletteShortcut(() => setPaletteOpen((open) => !open));

  // Loaded while idle: keys typed while a dialog's first load runs would go into
  // the field behind it.
  useEffect(() => {
    if (!isHydrated) return undefined;
    return whenIdle(() => {
      for (const dialog of [CommandPalette, SettingsDrawer, SaveToCollectionDialog])
        dialog.preload();
    });
  }, [isHydrated]);

  // The workspace mode is now derived per-tab — the active tab's modeOverride
  // (for WS/Socket.IO/Kafka/GraphQL pseudo-modes) takes precedence over its
  // request type. Tab switches naturally restore the correct view.
  const requestMode: RequestMode = useActiveTabField(
    (tab) => tab?.modeOverride ?? tab?.request.type ?? 'http'
  );

  const handleRequestModeChange = useCallback((mode: RequestMode) => void openBlankTab(mode), []);

  const effectiveLayout = isNarrowWorkspace ? 'vertical' : settings.layoutOrientation;

  const openEnvironmentManager = useCallback(() => {
    setEnvManagerLoaded(true);
    setEnvManagerOpen(true);
  }, []);

  const openImportDialog = useCallback(() => {
    setImportDialogLoaded(true);
    setImportDialogOpen(true);
  }, []);
  const { shareSource, clearShareSource } = useShareLinkImport(openImportDialog);

  // Persisted request/response split (shared by every split protocol view).
  const sidebarCollapsed = settings.sidebarCollapsed === true;
  // Below ~1100px the 268px sidebar would crush the workspace (and the
  // first-run welcome), so it becomes an overlay: hidden until toggled, and
  // never written to the persisted `sidebarCollapsed` preference.
  const isSidebarOverlay = useSidebarOverlay();
  const [overlayOpen, setOverlayOpen] = useState(false);
  useEffect(() => {
    if (!isSidebarOverlay) setOverlayOpen(false);
  }, [isSidebarOverlay]);
  const closeOverlay = useCallback(() => setOverlayOpen(false), []);
  const sidebarHidden = isSidebarOverlay ? !overlayOpen : sidebarCollapsed;
  // Persisted column width; `liveSidebarWidth` tracks an in-progress drag.
  const savedSidebarWidth = clampSidebarWidth(settings.sidebarWidth);
  const [liveSidebarWidth, setLiveSidebarWidth] = useState<number | null>(null);
  const sidebarWidth = liveSidebarWidth ?? savedSidebarWidth;
  const commitSidebarWidth = useCallback(
    (width: number) => {
      setLiveSidebarWidth(null);
      updateSettings({ sidebarWidth: width });
    },
    [updateSettings]
  );
  const toggleSidebar = useCallback(() => {
    if (isSidebarOverlay) {
      setOverlayOpen((o) => !o);
      return;
    }
    updateSettings({ sidebarCollapsed: !useSettingsStore.getState().settings.sidebarCollapsed });
  }, [isSidebarOverlay, updateSettings]);

  const handleSplitChange = useCallback(
    (split: number) => updateSettings({ requestResponseSplit: split }),
    [updateSettings]
  );

  const allLogs = useMemo(
    () => [...(scriptResult?.preRequest?.logs ?? []), ...(scriptResult?.test?.logs ?? [])],
    [scriptResult]
  );

  const allTests = useMemo(() => scriptResult?.test?.tests, [scriptResult]);

  const handleClearConsole = () => {
    setScriptResult(null);
  };

  const tabShortcuts = useMemo(() => buildTabShortcuts(isElectron()), []);

  // App-level shortcuts. All use allowInInput so they keep working while the
  // user is typing in the URL bar / editors (matching prior behaviour). Cmd+K
  // (command palette) is owned by CommandPalette's own listener.
  useKeybindings([
    {
      combo: 'mod+,',
      allowInInput: true,
      handler: () => openSettings('general'),
    },
    {
      combo: 'mod+/',
      allowInInput: true,
      handler: () => openSettings('shortcuts'),
    },
    {
      combo: 'mod+s',
      allowInInput: true,
      handler: () => {
        // Read at key time so Home needn't subscribe to the whole tab.
        const { tabs, activeTabId } = useRequestStore.getState();
        const tab = activeTabId ? tabs.find((t) => t.id === activeTabId) : undefined;
        if (!tab || !canSaveTab(tab)) return;
        if (tab.savedRequestId) {
          if (saveTabBackToCollection(tab.request, tab.savedRequestId, tab)) {
            useRequestStore.getState().clearTabDirty(tab.id);
          }
        } else {
          const blocked = saveToCollectionBlockedReason(tab);
          if (blocked) toast.info(blocked);
          else setSaveDialogTabId(tab.id);
        }
      },
    },
    // New request: desktop via File > New Request ('menu:new-request'); web via
    // the registry's alt+keyn in tabShortcuts (mod+n is the browser's new window).
    {
      combo: 'mod+b',
      allowInInput: true,
      handler: toggleSidebar,
    },
    {
      combo: 'escape',
      enabled: isSidebarOverlay && overlayOpen,
      preventDefault: false,
      handler: () => setOverlayOpen(false),
    },
    ...tabShortcuts,
  ]);

  // Desktop routes Close/Reopen Tab through native menu accelerators (which
  // take precedence over the renderer for Cmd/Ctrl+W and Cmd/Ctrl+Shift+T).
  useEffect(() => {
    const offClose = onMenuEvent('menu:close-tab', closeActiveTab);
    const offReopen = onMenuEvent(
      'menu:reopen-tab',
      unlessModal(() => useRequestStore.getState().reopenClosedTab())
    );
    // File > New Request / Import (and the tray equivalents) had no renderer
    // subscriber, so their menu clicks did nothing.
    const offNew = onMenuEvent(
      'menu:new-request',
      unlessModal(() => openBlankTab('http'))
    );
    const offImport = onMenuEvent('menu:import', unlessModal(openImportDialog));
    return () => {
      offClose();
      offReopen();
      offNew();
      offImport();
    };
  }, [openImportDialog]);

  // Native "Settings/Preferences" menu item (Electron) → open the drawer. The
  // mod+, keybinding above covers the web build, where there is no native menu.
  useEffect(() => onMenuEvent('menu:settings', () => openSettings('general')), [openSettings]);

  useEffect(() => {
    const openEnvironment = () => openEnvironmentManager();
    const openDeepLinkSettings = (event: Event) =>
      openSettings((event as CustomEvent<SectionId>).detail);
    const openDeepLinkImport = (event: Event) => {
      setDeepLinkImport(
        (event as CustomEvent<{ url: string; format?: DeepLinkImportFormat }>).detail
      );
      openImportDialog();
    };
    window.addEventListener('restura:open-environments', openEnvironment);
    window.addEventListener('restura:open-settings', openDeepLinkSettings);
    window.addEventListener('restura:deep-link-import', openDeepLinkImport);
    return () => {
      window.removeEventListener('restura:open-environments', openEnvironment);
      window.removeEventListener('restura:open-settings', openDeepLinkSettings);
      window.removeEventListener('restura:deep-link-import', openDeepLinkImport);
    };
  }, [openEnvironmentManager, openImportDialog, openSettings]);

  // The desktop updater banner uses this renderer-local event so it can take
  // the user straight to the shared, in-app release history without adding a
  // second Electron-only settings surface.
  useEffect(() => {
    const openReleaseNotes = () => {
      openSettings('updates');
    };
    window.addEventListener('restura:open-release-notes', openReleaseNotes);
    return () => window.removeEventListener('restura:open-release-notes', openReleaseNotes);
  }, [openSettings]);

  useRevealCollection(() => {
    if (sidebarHidden) toggleSidebar();
  });

  // Live demo: load the echo request into a tab (reusing the untouched
  // starter tab when there is one) and let the HTTP builder send it through
  // the real executor once it mounts.
  const handleRunDemo = useCallback(() => {
    const state = useRequestStore.getState();
    const pristine = readPristineHttpTabId();
    const tabId = pristine ?? state.createNewRequest('http');
    if (setActiveHttpUrl(DEMO_REQUEST_URL, { method: 'GET' })) {
      queueAutoSend(tabId);
    }
    finishWelcome();
  }, [finishWelcome]);

  const openWorkspace = useCallback(() => {
    requestUrlFocus();
    finishWelcome();
  }, [finishWelcome]);

  const handleWelcomeNewRequest = useCallback(
    (mode: RequestMode) => {
      // Reuse the blank HTTP tab behind the welcome screen, or drop it: no stray tab.
      const pristine = readPristineHttpTabId();
      if (!(pristine && mode === 'http')) {
        handleRequestModeChange(mode);
        if (pristine) useRequestStore.getState().closeTab(pristine);
      }
      openWorkspace();
    },
    [handleRequestModeChange, openWorkspace]
  );

  const handleWelcomeImport = useCallback(() => {
    finishWelcome();
    openImportDialog();
  }, [finishWelcome, openImportDialog]);

  // The palette's Send dispatches the global send shortcut; these connection
  // modes have their own Connect/Publish controls and ignore it.
  const canSendFromPalette = !PALETTE_NO_SEND_MODES.has(requestMode);

  const handleSendRequest = useCallback(() => {
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      metaKey: true,
      bubbles: true,
    });
    window.dispatchEvent(event);
  }, []);

  // Edits before hydration are lost and their write can replace the persisted
  // tabs, so keep the workspace (and file drop) out of reach until it settles.
  if (!isHydrated) {
    return <div className="flex h-full min-h-0 flex-1" aria-busy="true" />;
  }

  return (
    <div className="flex flex-col h-full min-h-0 flex-1 overflow-hidden">
      {/* Above the sidebar too, so the chrome spans the full window width. */}
      <TopBar
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => openSettings('general')}
        onToggleAi={enableAi ? () => setAiPanelOpen(!aiPanelOpen) : undefined}
        onOpenBugReport={openBugReport}
        onToggleSidebar={toggleSidebar}
        sidebarCollapsed={sidebarHidden}
        showConsole={!showWelcome}
      />
      <EnvironmentAnnouncer />

      <div className="relative flex flex-1 overflow-hidden min-h-0 pl-pane max-sm:pl-0">
        {isSidebarOverlay && overlayOpen && (
          <button
            type="button"
            aria-label="Close sidebar"
            tabIndex={-1}
            onClick={() => setOverlayOpen(false)}
            className="absolute inset-0 z-30 bg-scrim"
            data-testid="sidebar-overlay-scrim"
          />
        )}
        <ClientHydration fallback={<div className="w-67 shrink-0" />}>
          <motion.div
            key="sidebar-panel"
            initial={{ width: 0, opacity: 0 }}
            animate={sidebarHidden ? { width: 0, opacity: 0 } : { width: sidebarWidth, opacity: 1 }}
            // Follow the pointer 1:1 while dragging; animate collapse/expand.
            transition={
              liveSidebarWidth === null
                ? { duration: 0.18, ease: [0.4, 0, 0.2, 1] }
                : { duration: 0 }
            }
            className={
              isSidebarOverlay
                ? 'sp-overlay absolute inset-y-1 left-2 z-40 overflow-hidden rounded-sp-panel'
                : 'relative shrink-0 overflow-hidden pb-pane'
            }
            data-sidebar-mode={isSidebarOverlay ? 'overlay' : 'column'}
            // Collapsed: out of the tab order and the accessibility tree.
            inert={sidebarHidden}
            aria-hidden={sidebarHidden || undefined}
          >
            <Sidebar
              onOpenImport={openImportDialog}
              offerSample={!showWelcome}
              onItemOpened={closeOverlay}
            />
            {!isSidebarOverlay && !sidebarHidden && (
              <SidebarResizeHandle
                width={sidebarWidth}
                onResize={setLiveSidebarWidth}
                onCommit={commitSidebarWidth}
              />
            )}
          </motion.div>
        </ClientHydration>

        <div className="isolate flex flex-1 flex-col min-w-0 overflow-hidden">
          {showWelcome ? (
            <main
              id={MAIN_CONTENT_ID}
              tabIndex={-1}
              aria-label="Welcome"
              className="flex flex-1 flex-col min-h-0 overflow-hidden focus:outline-none"
            >
              <FirstRunWelcome
                onRunDemo={handleRunDemo}
                onNewRequest={handleWelcomeNewRequest}
                onOpenImport={handleWelcomeImport}
                onDismiss={openWorkspace}
              />
            </main>
          ) : (
            <main
              id={MAIN_CONTENT_ID}
              tabIndex={-1}
              aria-label="Request workspace"
              className="flex flex-1 flex-col min-h-0 overflow-hidden focus:outline-none"
            >
              <div className="flex shrink-0 items-center gap-2 px-pane py-0.5">
                <TabBar
                  onSaveToCollection={setSaveDialogTabId}
                  onChangeMode={handleRequestModeChange}
                />
                <EnvironmentQuickSwitch onOpenManager={openEnvironmentManager} />
              </div>
              <div className="flex flex-1 flex-col min-h-0">
                {hasActiveTab ? (
                  <RequestWorkspace
                    mode={requestMode}
                    orientation={effectiveLayout}
                    split={settings.requestResponseSplit ?? 50}
                    onSplitChange={handleSplitChange}
                  />
                ) : (
                  <NoOpenTabs onNewRequest={() => handleRequestModeChange('http')} />
                )}
              </div>
              <ConsoleDrawer
                scriptLogs={allLogs}
                {...(allTests !== undefined && { tests: allTests })}
                onClearScripts={handleClearConsole}
              />
            </main>
          )}
        </div>
        {enableAi && aiPanelOpen && (
          <div className="flex h-full shrink-0 pb-pane">
            <ChatPanel onClose={() => setAiPanelOpen(false)} />
          </div>
        )}
      </div>

      {paletteOpen && (
        <CommandPalette
          open
          onOpenChange={setPaletteOpen}
          onOpenEnvironments={openEnvironmentManager}
          onOpenSettings={() => openSettings('general')}
          onOpenShortcuts={() => openSettings('shortcuts')}
          onOpenImport={openImportDialog}
          onSendRequest={canSendFromPalette ? handleSendRequest : undefined}
          onToggleAi={enableAi ? () => setAiPanelOpen(!aiPanelOpen) : undefined}
          onOpenBugReport={openBugReport}
          onToggleSidebar={toggleSidebar}
          onChangeMode={handleRequestModeChange}
          onShowWelcome={openWelcome}
        />
      )}
      {section && (
        <SettingsDrawer
          open={settingsOpen}
          onOpenChange={(open) => {
            if (!open) closeSettings();
          }}
          initialSection={section}
          onSectionChange={openSettings}
        />
      )}

      {envManagerLoaded && (
        <EnvironmentManager open={envManagerOpen} onOpenChange={setEnvManagerOpen} />
      )}
      {importDialogLoaded && (
        <ImportDialog
          open={importDialogOpen}
          onOpenChange={(open) => {
            setImportDialogOpen(open);
            if (!open) {
              setDeepLinkImport(undefined);
              setDroppedImportFile(null);
              clearShareSource();
            }
          }}
          deepLinkSource={deepLinkImport}
          shareSource={shareSource}
          droppedFile={droppedImportFile}
        />
      )}
      <WindowFileDrop
        onFile={(file) => {
          setDroppedImportFile(file);
          openImportDialog();
        }}
      />
      <CookieManagerHost />
      <ReplaceNewerDialog />
      {saveDialogTabId && (
        <SaveToCollectionDialog
          tabId={saveDialogTabId}
          open={true}
          onOpenChange={(o) => {
            if (!o) setSaveDialogTabId(null);
          }}
        />
      )}
    </div>
  );
}

/** Desktop menu accelerators bypass useKeybindings' modal guard. */
function unlessModal(action: () => void): () => void {
  return () => {
    if (!isModalOpen()) action();
  };
}

const closeActiveTab = unlessModal(() => {
  window.dispatchEvent(new Event(CLOSE_ACTIVE_TAB_EVENT));
});

function moveActiveTab(step: 1 | -1) {
  const { activeTabId } = useRequestStore.getState();
  if (activeTabId) moveTab(activeTabId, step);
}

function cycleTab(step: 1 | -1) {
  const { tabs, activeTabId, switchTab } = useRequestStore.getState();
  if (tabs.length === 0) return;
  const idx = tabs.findIndex((t) => t.id === activeTabId);
  const next = tabs[(idx + step + tabs.length) % tabs.length];
  if (next) switchTab(next.id);
}

/**
 * Tab shortcuts from the shared registry (`lib/shared/shortcuts`). Desktop
 * Close/Reopen arrive as menu events instead (see the effect in Home).
 */
function buildTabShortcuts(electron: boolean): Keybinding[] {
  const bind = (id: string, handler: () => void): Keybinding[] => {
    const combo = shortcutCombo(id, electron);
    // Alt/Option combos type characters on macOS (Option+N is the ñ dead key,
    // Option+[ a curly quote), so they don't fire while typing in a field.
    return combo ? [{ combo, allowInInput: !combo.startsWith('alt+'), handler }] : [];
  };
  const bindings: Keybinding[] = [
    // Shift variants first: a combo without shift also matches with it held.
    ...bind('prev-tab', () => cycleTab(-1)),
    ...bind('next-tab', () => cycleTab(1)),
    ...(electron ? [] : bind('close-tab', closeActiveTab)),
    ...(electron ? [] : bind('reopen-tab', () => useRequestStore.getState().reopenClosedTab())),
    ...(electron ? [] : bind('new-tab', () => openBlankTab('http'))),
    // Keyboard alternative to dragging a tab.
    ...bind('move-tab-left', () => moveActiveTab(-1)),
    ...bind('move-tab-right', () => moveActiveTab(1)),
  ];
  const jump = shortcutCombo('jump-tab', electron);
  if (jump) {
    const prefix = jump.replace(/digit1$/, '');
    for (let n = 1; n <= 9; n++) {
      bindings.push({
        combo: `${prefix}digit${n}`,
        allowInInput: true,
        handler: () => {
          const { tabs, switchTab } = useRequestStore.getState();
          // 9 always means the last tab, as in browsers.
          const target = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
          if (target) switchTab(target.id);
        },
      });
    }
  }
  return bindings;
}
