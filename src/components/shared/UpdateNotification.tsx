import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCw,
  X,
} from 'lucide-react';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getElectronAPI, getPlatform, isElectron } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import { DEFAULT_AUTO_UPDATE_SETTINGS } from '@/types';
import type { UpdaterStatus } from '../../../electron/types/electron-api';
import { updateDismissKey } from './lib/updateDismissal';

const MANUAL_DOWNLOAD_URL = 'https://github.com/dipjyotimetia/restura/releases/latest';

function updaterErrorTitle(status: UpdaterStatus): string {
  switch (status.phase) {
    case 'download':
      return 'Update download failed';
    case 'validation':
      return 'Update verification failed';
    case 'install':
      return 'Update installation failed';
    default:
      return 'Update failed';
  }
}

/**
 * In-app auto-updater UI for the Electron desktop app. Subscribes to the
 * main-process status stream (window.electron.updater.onStatus) and renders a
 * seamless sticky banner per state — replacing the old blocking native dialogs.
 * Also keeps the main-process updater config in sync with user settings and
 * services the tray's "Check for Updates" menu item. Renders nothing on web.
 */
export function UpdateNotification(): ReactElement | null {
  const [status, setStatus] = useState<UpdaterStatus>({ state: 'idle' });
  // "Later" / "Not now" stick to the banner they were clicked on (see
  // updateDismissKey): a repeat push of the same status doesn't bring it back,
  // a new version, a new step or a new error does.
  const [statusKey, setStatusKey] = useState(() =>
    updateDismissKey({ state: 'idle' }, undefined, 0)
  );
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  // `downloading` pushes carry no version, so remember the last one seen.
  const lastVersionRef = useRef<string | undefined>(undefined);
  const errorSeqRef = useRef(0);
  const autoUpdate = useSettingsStore((s) => s.settings.autoUpdate) ?? DEFAULT_AUTO_UPDATE_SETTINGS;

  // Subscribe to status pushes + wire the tray menu's check action.
  useEffect(() => {
    if (!isElectron()) return;
    const api = getElectronAPI();
    if (!api) return;
    const applyStatus = (next: UpdaterStatus) => {
      if (next.version) lastVersionRef.current = next.version;
      if (next.state === 'error') errorSeqRef.current += 1;
      setStatus(next);
      setStatusKey(updateDismissKey(next, lastVersionRef.current, errorSeqRef.current));
      // Automatic background checks remain quiet. Failures after an update is
      // discovered are active operations and stay visible until recovery.
      if (next.state === 'error' && next.phase && next.phase !== 'check') {
        toast.error(updaterErrorTitle(next), { description: next.message });
      }
    };
    let receivedPush = false;
    const unsubscribe = api.updater.onStatus((next) => {
      receivedPush = true;
      applyStatus(next);
    });
    // Subscribe first, then read the main-process snapshot. This closes the
    // launch/reload race without allowing an older snapshot to overwrite a
    // state that arrived over the live event stream.
    void api.updater
      .getStatus()
      .then((next) => {
        if (!receivedPush) applyStatus(next);
      })
      .catch(() => undefined);
    // Tray "Check for Updates" is a user action, so give it transient feedback
    // (Checking… → up-to-date / available) rather than dropping the result.
    const onTrayCheck = () => {
      void toast.promise(api.updater.check(), {
        loading: 'Checking for updates…',
        success: (res) =>
          res.error
            ? `Update check failed`
            : res.updateAvailable
              ? `Update available${res.version ? ` — v${res.version}` : ''}`
              : "You're up to date",
        error: 'Update check failed',
      });
    };
    api.on('app:check-updates', onTrayCheck);
    return () => {
      unsubscribe();
      api.removeListener('app:check-updates', onTrayCheck);
    };
  }, []);

  // Keep the main-process updater aligned with the user's preferences.
  useEffect(() => {
    if (!isElectron()) return;
    const api = getElectronAPI();
    if (!api) return;
    void api.updater.setConfig(autoUpdate);
  }, [autoUpdate]);

  const dismiss = () => setDismissedKey(statusKey);
  if (!isElectron() || dismissedKey === statusKey) return null;

  const api = getElectronAPI();
  if (!api) return null;

  const visibleError = status.state === 'error' && status.phase && status.phase !== 'check';
  const isMacDesktop = getPlatform() === 'darwin';
  const isDownloaded = status.state === 'downloaded';

  // Background checks remain transient and silent. Download, validation, and
  // installation failures stay visible because the user must be able to
  // recover without finding the main-process log.
  if (
    status.state !== 'available' &&
    status.state !== 'downloading' &&
    status.state !== 'validating' &&
    status.state !== 'downloaded' &&
    status.state !== 'installing' &&
    !visibleError
  ) {
    return null;
  }

  // `available` with auto-download on resolves to `downloading` almost
  // immediately, so show a neutral "preparing" line; with it off, offer the
  // explicit Download action.
  return (
    <div
      role={visibleError ? 'alert' : 'status'}
      aria-live="polite"
      className={`border-b py-2 text-sm ${isMacDesktop ? 'pl-20 pr-4' : 'px-4'} ${
        visibleError
          ? 'border-danger/40 bg-danger/10 text-sp-text'
          : isDownloaded
            ? 'border-success/40 bg-success/10 text-sp-text'
            : 'border-info/40 bg-info/10 text-sp-text'
      }`}
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3">
        {status.state === 'available' && (
          <>
            <Download className="h-4 w-4 shrink-0 text-info" aria-hidden />
            <div className="min-w-56 flex-1">
              <span className="font-medium">Update available</span>
              {status.version && <span className="ml-1 text-sp-muted">v{status.version}</span>}
              {autoUpdate.autoDownload && (
                <span className="ml-2 text-xs text-sp-muted">Preparing download…</span>
              )}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {!autoUpdate.autoDownload && (
                <button
                  type="button"
                  onClick={() => void api.updater.download()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-info/40 px-2.5 py-1 text-xs font-medium text-sp-muted transition hover:bg-info/10"
                >
                  <Download className="h-3 w-3" aria-hidden />
                  Download
                </button>
              )}
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event('restura:open-release-notes'))}
                className="rounded-md px-2.5 py-1 text-xs font-medium text-sp-muted transition hover:bg-info/10"
              >
                What's new
              </button>
              <button
                type="button"
                onClick={dismiss}
                className="rounded-md px-2.5 py-1 text-xs font-medium text-sp-muted transition hover:bg-info/10"
              >
                Later
              </button>
            </div>
          </>
        )}

        {status.state === 'downloading' && (
          <>
            <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-info" aria-hidden />
            <div className="min-w-56 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  Downloading update{status.version ? ` v${status.version}` : ''}
                </span>
                <span className="text-xs tabular-nums text-sp-muted">
                  {Math.round(status.percent ?? 0)}%
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-info/20">
                <div
                  className="h-full rounded-full bg-info transition-[width] duration-300"
                  style={{ width: `${Math.round(status.percent ?? 0)}%` }}
                />
              </div>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void api.updater.cancel()}
                className="inline-flex items-center gap-1.5 rounded-md border border-info/40 px-2.5 py-1 text-xs font-medium text-sp-muted transition hover:bg-info/10"
              >
                Cancel
              </button>
            </div>
          </>
        )}

        {status.state === 'validating' && (
          <>
            <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-info" aria-hidden />
            <div className="min-w-56 flex-1">
              <span className="font-medium">Verifying update…</span>
              <span className="ml-2 text-xs text-sp-muted">
                Checking the downloaded app before restart.
              </span>
            </div>
          </>
        )}

        {status.state === 'downloaded' && (
          <>
            <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
            <div className="min-w-56 flex-1">
              <span className="font-medium">
                Version{status.version ? ` v${status.version}` : ''} is ready to install.
              </span>
              <span className="ml-2 text-xs text-sp-muted">
                Your open tabs reopen after restart.
              </span>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event('restura:open-release-notes'))}
                className="rounded-md px-2.5 py-1 text-xs font-medium text-sp-muted transition hover:bg-success/10"
              >
                What's new
              </button>
              <button
                type="button"
                onClick={dismiss}
                className="rounded-md px-2.5 py-1 text-xs font-medium text-sp-muted transition hover:bg-success/10"
              >
                Not now
              </button>
              <button
                type="button"
                onClick={() => void api.updater.restart()}
                className="inline-flex items-center gap-1.5 rounded-md border border-success/50 bg-success/15 px-2.5 py-1 text-xs font-semibold text-sp-text transition hover:bg-success/25"
              >
                <RotateCw className="h-3 w-3" aria-hidden />
                Restart to update
              </button>
            </div>
          </>
        )}

        {status.state === 'installing' && (
          <>
            <RotateCw className="h-4 w-4 shrink-0 animate-spin text-success" aria-hidden />
            <div className="min-w-56 flex-1">
              <span className="font-medium">Restarting to install…</span>
              <span className="ml-2 text-xs text-sp-muted">Restura will reopen shortly.</span>
            </div>
          </>
        )}

        {visibleError && status.state === 'error' && (
          <>
            <AlertTriangle className="h-4 w-4 shrink-0 text-danger" aria-hidden />
            <div className="min-w-56 flex-1">
              <div className="font-medium">{updaterErrorTitle(status)}</div>
              <div className="text-xs text-sp-muted">{status.message}</div>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void api.updater.check()}
                className="inline-flex items-center gap-1.5 rounded-md border border-danger/40 px-2.5 py-1 text-xs font-medium transition hover:bg-danger/10"
              >
                <RefreshCw className="h-3 w-3" aria-hidden />
                Retry
              </button>
              <button
                type="button"
                onClick={() => void api.shell.openExternal(MANUAL_DOWNLOAD_URL)}
                className="inline-flex items-center gap-1.5 rounded-md border border-danger/40 px-2.5 py-1 text-xs font-medium transition hover:bg-danger/10"
              >
                <ExternalLink className="h-3 w-3" aria-hidden />
                Manual download
              </button>
              <button
                type="button"
                onClick={dismiss}
                aria-label="Dismiss update error"
                className="rounded-md p-1 text-sp-muted transition hover:bg-danger/10"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
