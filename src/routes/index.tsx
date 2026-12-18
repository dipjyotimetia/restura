import type { DeepLinkImportFormat } from '@shared/deep-link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { BugReportScreenshot, BugReportSubmission } from '@/components/shared/BugReportDialog';
import ClientHydration from '@/components/shared/ClientHydration';
import ConsoleDrawer from '@/components/shared/ConsoleDrawer';
import { SaveToCollectionDialog } from '@/components/shared/LazySaveToCollectionDialog';
import { REPLAY_ONBOARDING_EVENT } from '@/components/shared/onboardingState';
import type { SectionId } from '@/components/shared/SettingsDrawer';
import Sidebar from '@/components/shared/Sidebar';
import StatusBar from '@/components/shared/StatusBar';
import { CLOSE_ACTIVE_TAB_EVENT, moveTab, TabBar } from '@/components/shared/TabBar';
import TopBar from '@/components/shared/TopBar';
import { WebNativeDownloadBanner } from '@/components/shared/WebNativeDownloadBanner';
import type { WelcomeOnboardingProps } from '@/components/shared/WelcomeOnboarding';
import { MAIN_CONTENT_ID } from '@/components/ui/app-frame';
import { motion } from '@/components/ui/motion';
import { useAiChatStore } from '@/features/ai/store';
import { saveToCollectionBlockedReason } from '@/features/collections/lib/collectable';
import {
  isConnectionPresetTab,
  saveTabBackToCollection,
} from '@/features/collections/lib/saveBack';
import { queueAutoSend } from '@/features/http/lib/autoSend';
import { setActiveHttpUrl } from '@/features/http/lib/setActiveHttpUrl';
import { useShareLinkImport } from '@/features/share/hooks/useShareLinkImport';
import { type Keybinding, matchesModLetter, useKeybindings } from '@/hooks/useKeybindings';
import { useNarrowWorkspace, useSidebarOverlay } from '@/hooks/useNarrowWorkspace';
import { useStoreHydration } from '@/hooks/useStoreHydration';
import {
  type BugReportDiagnostics,
  buildBugReportMarkdown,
  buildGitHubBugReportUrl,
} from '@/lib/shared/bug-report';
import {
  captureBugReportScreenshot,
  collectBugReportDiagnostics,
  copyBugReportScreenshot,
} from '@/lib/shared/bug-report-client';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { LazyDialogFallback, lazyComponent } from '@/lib/shared/lazyComponent';
import { isModalOpen } from '@/lib/shared/modal';
import { isElectron, onMenuEvent, openExternalUrl } from '@/lib/shared/platform';
import { shortcutCombo } from '@/lib/shared/shortcuts';
import { readPristineHttpTabId, useActiveTabField } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { ActivePanel, RequestMode } from '@/types';
import { isConnectionMode } from '@/types';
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
  <LazyDialogFallback label="Loading command palette…" />
);
const SettingsDrawer = lazyComponent(
  () => import('@/components/shared/SettingsDrawer'),
  <LazyDialogFallback label="Loading settings…" />
);
const EnvironmentManager = lazyComponent(
  () => import('@/features/environments/components/EnvironmentManager')
);
const ImportDialog = lazyComponent(() => import('@/components/shared/ImportDialog'));
// Replay-only (FirstRunWelcome greets first runs), so it loads on first request.
const WelcomeOnboarding = lazyComponent<WelcomeOnboardingProps>(
  () => import('@/components/shared/WelcomeOnboarding')
);
const BugReportDialog = lazyComponent(async () => {
  const module = await import('@/components/shared/BugReportDialog');
  return { default: module.BugReportDialog };
});

/** The sidebar always shows collections; nothing switches panels. */
const ACTIVE_PANEL: ActivePanel = 'collections';

export default function Home() {
  const [envManagerOpen, setEnvManagerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<SectionId>('general');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [importDialogLoaded, setImportDialogLoaded] = useState(false);
  const [droppedImportFile, setDroppedImportFile] = useState<File | null>(null);
  const [deepLinkImport, setDeepLinkImport] = useState<
    { url: string; format?: DeepLinkImportFormat } | undefined
  >();
  const [envManagerLoaded, setEnvManagerLoaded] = useState(false);
  const [tourLoaded, setTourLoaded] = useState(false);
  useEffect(() => {
    if (tourLoaded) return undefined;
    const load = () => setTourLoaded(true);
    window.addEventListener(REPLAY_ONBOARDING_EVENT, load);
    return () => window.removeEventListener(REPLAY_ONBOARDING_EVENT, load);
  }, [tourLoaded]);
  const [saveDialogTabId, setSaveDialogTabId] = useState<string | null>(null);
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [bugReportScreenshot, setBugReportScreenshot] = useState<BugReportScreenshot>();
  const [bugReportDiagnostics, setBugReportDiagnostics] = useState<BugReportDiagnostics>();
  const [bugReportCaptureError, setBugReportCaptureError] = useState<string>();
  const [bugReportDiagnosticsError, setBugReportDiagnosticsError] = useState<string>();
  const isNarrowWorkspace = useNarrowWorkspace();
  // First run (web and desktop) shows the FirstRunWelcome screen in place of
  // the blank tab; the tour is opt-in from there, Help or the palette.
  const { showWelcome, finishWelcome } = useFirstRunWelcome();

  const isHydrated = useStoreHydration();
  // Atomic selectors: the tab object is replaced on every request edit, so
  // subscribing to it would re-render the whole app shell per keystroke.
  const hasActiveTab = useActiveTabField((tab) => tab !== null);
  const scriptResult = useActiveTabField((tab) => tab?.scriptResult ?? null);
  const setScriptResult = useRequestStore((s) => s.setScriptResult);
  const createNewRequest = useRequestStore((s) => s.createNewRequest);
  const openTabWithMode = useRequestStore((s) => s.openTabWithMode);
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const aiPanelOpen = useAiChatStore((s) => s.panelOpen);
  const setAiPanelOpen = useAiChatStore((s) => s.setPanelOpen);
  // Same gate as the TopBar's AI button, so button and panel can never disagree.
  const enableAi = hasCapability('ai.basic');

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Cmd+K on macOS (Ctrl+K is kill-line there); Ctrl/Cmd+K elsewhere.
      if (matchesModLetter(event, 'k')) {
        // Monaco owns its ⌘K chords (e.g. ⌘K ⌘C); don't hijack them.
        if (event.target instanceof Element && event.target.closest('.monaco-editor')) return;
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // The workspace mode is now derived per-tab — the active tab's modeOverride
  // (for WS/Socket.IO/Kafka/GraphQL pseudo-modes) takes precedence over its
  // request type. Tab switches naturally restore the correct view.
  const requestMode: RequestMode = useActiveTabField(
    (tab) => tab?.modeOverride ?? tab?.request.type ?? 'http'
  );

  const handleRequestModeChange = useCallback(
    (mode: RequestMode) => {
      if (isConnectionMode(mode)) {
        const tabId = openTabWithMode(mode);
        if (mode === 'graphql') {
          // Seed the URL only when the placeholder still holds the default.
          const state = useRequestStore.getState();
          const current = state.tabs.find((t) => t.id === tabId);
          if (current && (current.request.url === '' || current.request.url === ECHO_URLS.http)) {
            state.updateRequest({ url: ECHO_URLS.graphql });
          }
        }
        return;
      }
      // Real RequestType — open a fresh tab of that type.
      createNewRequest(mode);
    },
    [createNewRequest, openTabWithMode]
  );

  const effectiveLayout = isNarrowWorkspace ? 'vertical' : settings.layoutOrientation;

  const openSettings = useCallback((section: SectionId) => {
    setSettingsInitialSection(section);
    setSettingsLoaded(true);
    setSettingsOpen(true);
  }, []);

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
        // Kafka / MQTT preset tabs never mark themselves dirty (#984).
        if (!tab || (!tab.isDirty && !isConnectionPresetTab(tab))) return;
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
    const offReopen = onMenuEvent('menu:reopen-tab', () =>
      useRequestStore.getState().reopenClosedTab()
    );
    // File > New Request / Import (and the tray equivalents) had no renderer
    // subscriber, so their menu clicks did nothing.
    const offNew = onMenuEvent('menu:new-request', () =>
      useRequestStore.getState().createNewRequest('http')
    );
    const offImport = onMenuEvent('menu:import', openImportDialog);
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

  const handleOpenBugReport = useCallback(async () => {
    setBugReportScreenshot(undefined);
    setBugReportDiagnostics(undefined);
    setBugReportCaptureError(undefined);
    setBugReportDiagnosticsError(undefined);
    const [capture, diagnostics] = await Promise.allSettled([
      captureBugReportScreenshot(),
      collectBugReportDiagnostics(),
    ]);
    if (capture.status === 'fulfilled') {
      setBugReportScreenshot(capture.value.screenshot);
      setBugReportCaptureError(capture.value.error);
    } else {
      setBugReportCaptureError('Screenshot capture failed.');
    }
    if (diagnostics.status === 'fulfilled') {
      setBugReportDiagnostics(diagnostics.value);
    } else {
      setBugReportDiagnosticsError('Diagnostics could not be collected.');
    }
    setBugReportOpen(true);
  }, []);

  useEffect(
    () => onMenuEvent('menu:report-bug', () => void handleOpenBugReport()),
    [handleOpenBugReport]
  );

  const handleOpenGitHubDraft = useCallback(async (submission: BugReportSubmission) => {
    let screenshotCopied = false;
    if (submission.screenshot) {
      try {
        await copyBugReportScreenshot(submission.screenshot.imageDataUrl);
        screenshotCopied = true;
      } catch (error) {
        toast.warning(
          error instanceof Error
            ? `${error.message} The issue draft will open without it.`
            : 'The screenshot could not be copied.'
        );
      }
    }
    const draft = {
      title: submission.title,
      description: submission.description,
      steps: submission.steps,
      expected: submission.expected,
      actual: submission.actual,
      ...(submission.diagnostics ? { diagnostics: submission.diagnostics } : {}),
      hasScreenshot: screenshotCopied,
    };
    const markdown = buildBugReportMarkdown(draft);
    try {
      await navigator.clipboard.writeText(markdown);
    } catch {
      toast.warning('The issue text could not be copied, but GitHub will still be prefilled.');
    }
    await openExternalUrl(buildGitHubBugReportUrl(draft));
    setBugReportOpen(false);
  }, []);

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

  const handleWelcomeNewRequest = useCallback(
    (mode: RequestMode) => {
      // Reuse the blank HTTP tab behind the welcome screen, or drop it: no stray tab.
      const pristine = readPristineHttpTabId();
      if (!(pristine && mode === 'http')) {
        handleRequestModeChange(mode);
        if (pristine) useRequestStore.getState().closeTab(pristine);
      }
      finishWelcome();
    },
    [handleRequestModeChange, finishWelcome]
  );

  const handleWelcomeImport = useCallback(() => {
    finishWelcome();
    openImportDialog();
  }, [finishWelcome, openImportDialog]);

  const handleWelcomeTour = useCallback(() => {
    finishWelcome();
    window.dispatchEvent(new Event(REPLAY_ONBOARDING_EVENT));
  }, [finishWelcome]);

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
    return <div className="flex h-full min-h-0 flex-1 animate-pulse" aria-busy="true" />;
  }

  return (
    <div className="flex flex-col h-full min-h-0 flex-1 overflow-hidden">
      {/* WindowChrome — fixed 44px top bar. The Sidebar lives below it so
          the chrome spans the full window width per design §3. */}
      <TopBar
        onOpenImport={openImportDialog}
        setEnvManagerOpen={openEnvironmentManager}
        onOpenEnvSwitcher={openEnvironmentManager}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => openSettings('general')}
        onToggleAi={enableAi ? () => setAiPanelOpen(!aiPanelOpen) : undefined}
        onOpenBugReport={() => void handleOpenBugReport()}
        onToggleSidebar={toggleSidebar}
        sidebarCollapsed={sidebarHidden}
      />
      {!showWelcome && <WebNativeDownloadBanner />}

      <div className="relative flex flex-1 overflow-hidden min-h-0">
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
        <ClientHydration
          fallback={<div className="w-67 shrink-0 animate-pulse rounded-sp-panel" />}
        >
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
                ? 'absolute inset-y-0 left-0 z-40 overflow-hidden bg-sp-surface shadow-elevation-2'
                : 'relative shrink-0 overflow-hidden'
            }
            data-sidebar-mode={isSidebarOverlay ? 'overlay' : 'column'}
            // Collapsed: out of the tab order and the accessibility tree.
            inert={sidebarHidden}
            aria-hidden={sidebarHidden || undefined}
          >
            <Sidebar
              activePanel={ACTIVE_PANEL}
              onOpenImport={openImportDialog}
              offerSample={!showWelcome}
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

        <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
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
                onTakeTour={handleWelcomeTour}
                onDismiss={finishWelcome}
              />
            </main>
          ) : (
            <main
              id={MAIN_CONTENT_ID}
              tabIndex={-1}
              aria-label="Request workspace"
              className="flex flex-1 flex-col min-h-0 overflow-hidden focus:outline-none"
            >
              <TabBar
                onSaveToCollection={setSaveDialogTabId}
                onChangeMode={handleRequestModeChange}
              />
              <div className="flex flex-1 flex-col min-h-0">
                {hasActiveTab ? (
                  <RequestWorkspace
                    mode={requestMode}
                    orientation={effectiveLayout}
                    split={settings.requestResponseSplit ?? 50}
                    onSplitChange={handleSplitChange}
                  />
                ) : (
                  <NoOpenTabs
                    onNewRequest={handleRequestModeChange}
                    onOpenImport={openImportDialog}
                  />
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
        {enableAi && aiPanelOpen && <ChatPanel onClose={() => setAiPanelOpen(false)} />}
      </div>

      <StatusBar
        onOpenEnvironments={openEnvironmentManager}
        onOpenCommandPalette={() => setPaletteOpen(true)}
      />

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
          onOpenBugReport={() => void handleOpenBugReport()}
          onToggleSidebar={toggleSidebar}
          onChangeMode={handleRequestModeChange}
        />
      )}
      {settingsLoaded && (
        <SettingsDrawer
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          initialSection={settingsInitialSection}
        />
      )}
      {/* Tour never auto-opens: FirstRunWelcome greets first runs on both targets.
        Mounted on the first replay request; it handles later replays itself. */}
      {tourLoaded && <WelcomeOnboarding autoOpen={false} openOnMount />}

      {/* Dialogs */}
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
      {bugReportOpen && (
        <BugReportDialog
          open={bugReportOpen}
          onOpenChange={setBugReportOpen}
          screenshot={bugReportScreenshot}
          diagnostics={bugReportDiagnostics}
          captureError={bugReportCaptureError}
          diagnosticsError={bugReportDiagnosticsError}
          onOpenGitHubDraft={handleOpenGitHubDraft}
        />
      )}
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

function closeActiveTab() {
  // The desktop menu accelerator bypasses useKeybindings' modal guard.
  if (isModalOpen()) return;
  window.dispatchEvent(new Event(CLOSE_ACTIVE_TAB_EVENT));
}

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
    ...(electron ? [] : bind('new-tab', () => useRequestStore.getState().createNewRequest('http'))),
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
