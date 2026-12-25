import { useTheme } from 'next-themes';
import { type CSSProperties, useEffect } from 'react';
import { createHashRouter, RouterProvider } from 'react-router-dom';
import { Toaster } from 'sonner';
import { AccentProvider } from '@/components/providers/AccentProvider';
import { PlatformProvider } from '@/components/providers/PlatformProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import AriaLiveAnnouncerProvider from '@/components/shared/AriaLiveAnnouncer';
import { BugReportHost } from '@/components/shared/BugReportHost';
import { CaptureImportListener } from '@/components/shared/CaptureImportListener';
import { DeepLinkCoordinator } from '@/components/shared/DeepLinkCoordinator';
import { ErrorBoundary } from '@/components/shared/ErrorBoundary';
import { RouteErrorBoundary } from '@/components/shared/RouteErrorBoundary';
import { StorageKeyUnavailableNotice } from '@/components/shared/StorageKeyUnavailableNotice';
import { AppFrame } from '@/components/ui/app-frame';
import { MotionProvider } from '@/components/ui/motion';
import { SyncBootstrap } from '@/features/sync/SyncBootstrap';
import { useQuitHandshake } from '@/hooks/useQuitHandshake';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { AiLabShortcuts } from '@/routes/components/AiLabShortcuts';
import Home from '@/routes/index';
import NotFound from '@/routes/not-found';
import { startCollectionSyncGateSync } from '@/store/lib/collectionSyncGate';
import { trimHistoryWhenCapIsLowered } from '@/store/lib/historyCap';
import { refreshTabsAtLaunch } from '@/store/lib/refreshTabsAtLaunch';
import { useCollectionStore } from '@/store/useCollectionStore';
import {
  applyFolderSyncSetting,
  cleanupFileCollectionWatcher,
  initFileCollectionWatcher,
  isElectronEnvironment,
  restoreFileCollectionWatchers,
  useFileCollectionStore,
} from '@/store/useFileCollectionStore';

// AI Lab is a separate full-screen route (its own workbench), lazy-loaded so its
// tree stays out of the main entry chunk.
const AiLabWorkspace = lazyComponent(() => import('@/features/ai-lab/components/AiLabWorkspace'));

// MCP control server bridge (ADR 0041): desktop-only, so the tool runtime is
// lazy-loaded and never enters the web entry chunk.
const McpControlBridge = lazyComponent(async () => {
  const m = await import('@/features/mcp-server/components/McpControlBridge');
  return { default: m.McpControlBridge };
});

// Checks what happened before it loaded, so it can come after the first paint.
const SavedDataNotice = lazyComponent(async () => {
  const m = await import('@/components/shared/SavedDataNotice');
  return { default: m.SavedDataNotice };
});

// Desktop-only banners (auto-updater, OS keychain fallback): both render
// nothing on web, so they load as their own chunk and only in Electron.
const UpdateNotification = lazyComponent(async () => {
  const m = await import('@/components/shared/UpdateNotification');
  return { default: m.UpdateNotification };
});
const KeychainStatusBanner = lazyComponent(async () => {
  const m = await import('@/components/shared/KeychainStatusBanner');
  return { default: m.KeychainStatusBanner };
});

const router = createHashRouter([
  {
    path: '/',
    element: <Home />,
    errorElement: <RouteErrorBoundary />,
  },
  {
    // Share links `#/s/<id>?k=<key>` (ADR 0047): Home opens the import review.
    path: '/s/:id',
    element: <Home />,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/ai-lab',
    element: (
      <>
        <AiLabWorkspace />
        <AiLabShortcuts />
      </>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '*',
    element: <NotFound />,
  },
]);

// Rendered inside <ThemeProvider> so it can read the resolved theme via
// useTheme(); App itself is the provider's parent and cannot. Keeps toasts in
// the active palette instead of being hardcoded to dark.
const TOASTER_SURFACE = {
  '--normal-bg': 'var(--sp-overlay)',
  '--normal-border': 'var(--sp-line-strong)',
  '--normal-text': 'var(--sp-text)',
  '--border-radius': 'var(--radius-sp-panel)',
  '--width': '380px',
  // Close button inside the frosted card, not hanging off its corner.
  '--toast-close-button-start': 'unset',
  '--toast-close-button-end': '8px',
  '--toast-close-button-transform': 'none',
} as CSSProperties;

function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      position="bottom-right"
      // Clear of the console header and status bar.
      offset={{ bottom: 72, right: 16 }}
      mobileOffset={{ bottom: 76, left: 12, right: 12 }}
      closeButton
      theme={(resolvedTheme ?? 'dark') as 'light' | 'dark'}
      // No richColors: every toast is the same frosted overlay; the icon alone
      // carries success/error colour. Sonner's own (unlayered) styles read these
      // variables, so set them here rather than with utility classes.
      style={TOASTER_SURFACE}
      toastOptions={{
        className: 'sp-overlay',
        classNames: {
          toast: 'pr-9!',
          closeButton: 'top-2! border-0! bg-transparent! text-sp-muted! hover:bg-sp-hover!',
          actionButton: 'rounded-sp-chip!',
        },
        style: {
          color: 'var(--sp-text)',
        },
      }}
    />
  );
}

export default function App() {
  // Desktop: answer main's flush / unsaved-folder-collections check before quit.
  useQuitHandshake();
  useEffect(() => trimHistoryWhenCapIsLowered(), []);
  useEffect(() => refreshTabsAtLaunch(), []);

  // Desktop only: re-establish file-collection watchers on launch. The main
  // process keeps the git allowlist as its set of live watchers (in-memory, lost
  // on restart) while the collections persist — so without this every git op on
  // a previously-opened collection fails until the user re-opens the folder. Run
  // after the file-collection store hydrates from Dexie.
  //
  useEffect(() => {
    if (!isElectronEnvironment()) return;
    // Main's collection sync gate (ADR 0047) starts closed: push { optIn, flag }
    // first. Folder-sync startup awaits that push (whenCollectionSyncGateReady),
    // and an opt-in or kill-switch change (Settings toggle, settings restore or
    // import) re-applies folder sync to every collection, once main has it.
    const stopSyncGate = startCollectionSyncGateSync({
      onGateChange: () => void applyFolderSyncSetting(),
    });
    let ran = false;
    const run = () => {
      if (
        ran ||
        !useFileCollectionStore.persist.hasHydrated() ||
        !useCollectionStore.persist.hasHydrated()
      )
        return;
      ran = true;
      initFileCollectionWatcher();
      void restoreFileCollectionWatchers();
    };
    const unsubFiles = useFileCollectionStore.persist.onFinishHydration(run);
    const unsubCollections = useCollectionStore.persist.onFinishHydration(run);
    run();
    return () => {
      stopSyncGate();
      unsubFiles();
      unsubCollections();
      cleanupFileCollectionWatcher();
    };
  }, []);

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem
      enableColorScheme
      disableTransitionOnChange
      // This app is client-rendered and index.html already applies the stored
      // theme before React mounts, so next-themes' own no-flash <script> is
      // redundant. Rendering an executable <script> from a component makes
      // React 19 log "Encountered a script tag while rendering React
      // component"; a non-executable type silences it (the script never ran
      // anyway on client render).
      scriptProps={{ type: 'application/json' }}
    >
      {/* Full height, so the crash screen is centred and the backdrop fills. */}
      <div className="flex min-h-dvh flex-col">
        <ErrorBoundary>
          <MotionProvider>
            <AccentProvider>
              <AriaLiveAnnouncerProvider>
                <PlatformProvider>
                  <StorageKeyUnavailableNotice />
                  <SavedDataNotice />
                  <CaptureImportListener />
                  <SyncBootstrap />
                  {isElectronEnvironment() && <McpControlBridge />}
                  <DeepLinkCoordinator />
                  <BugReportHost />
                  {/* Banners share one viewport-height column with the app so
                    they take layout space instead of overflowing the page. */}
                  <AppFrame
                    banners={
                      isElectronEnvironment() ? (
                        <>
                          <UpdateNotification />
                          <KeychainStatusBanner />
                        </>
                      ) : null
                    }
                  >
                    <RouterProvider router={router} />
                  </AppFrame>
                </PlatformProvider>
              </AriaLiveAnnouncerProvider>
            </AccentProvider>
          </MotionProvider>
        </ErrorBoundary>
      </div>
      <ThemedToaster />
    </ThemeProvider>
  );
}
