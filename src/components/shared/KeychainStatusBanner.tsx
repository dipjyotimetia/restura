import { RefreshCw, Settings2, ShieldOff, X } from 'lucide-react';
import { type ReactElement, useCallback, useEffect, useState } from 'react';
import { buttonVariants } from '@/components/ui/button';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getElectronAPI, getPlatform } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import type { KeychainStatus } from '../../../electron/types/electron-api';

function installHint(platform: ReturnType<typeof getPlatform>): string {
  if (platform === 'linux') {
    return 'Install gnome-keyring (GNOME), kwallet (KDE), or libsecret-1-0 to enable OS-keychain encryption.';
  }
  if (platform === 'win32') {
    return 'Windows DPAPI is missing — this usually indicates a corrupted user profile. Try signing out and back in.';
  }
  return 'macOS Keychain should always be available. Try running the app from /Applications and grant Keychain access if prompted.';
}

export function KeychainStatusBanner(): ReactElement | null {
  const [status, setStatus] = useState<KeychainStatus | null>(null);
  const [rotating, setRotating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    const api = getElectronAPI();
    if (!api) return;
    try {
      const next = await api.keychain.status();
      setStatus(next);
    } catch {
      // IPC unavailable — banner stays hidden rather than alarming the user
      // with an error about its own status check.
    }
  }, []);

  useEffect(() => {
    if (!hasCapability('storage.osKeychain')) return;
    void refresh();
  }, [refresh]);

  const handleRotate = useCallback(async (): Promise<void> => {
    const api = getElectronAPI();
    if (!api) return;
    setRotating(true);
    try {
      const result = await api.keychain.rotate();
      setStatus(result.status);
      setNotice(result.reason ?? null);
    } catch {
      setNotice('Could not re-check the keychain status. Restart the app and try again.');
    } finally {
      setRotating(false);
    }
  }, []);

  if (!hasCapability('storage.osKeychain') || !status || status.mode !== 'plaintext') return null;

  const platform = getPlatform();
  const keyUnavailable = status.reason === 'decrypt-failed';
  // A missing keychain backend is a standing condition the user may not be
  // able to fix, so it can be hidden for the session; an unlock failure means
  // storage is closed and stays visible.
  if (dismissed && !keyUnavailable) return null;
  const reasonText = keyUnavailable
    ? 'A stored encryption key could not be unlocked by the OS keychain (it may be locked, unavailable or reset). The affected storage stays closed and its key file is untouched.'
    : 'Your OS does not expose a keychain backend to Electron.';

  return (
    <div
      role="alert"
      aria-live="polite"
      // A pane like the others; the icon carries the severity. On macOS it starts
      // right of the traffic lights.
      className={`pr-2 pt-2 text-sp-13 text-sp-text ${platform === 'darwin' ? 'pl-20' : 'pl-2'}`}
    >
      <div className="sp-floater flex flex-wrap items-start gap-x-2 gap-y-2 rounded-sp-panel py-2.5 pl-3.5 pr-2.5">
        <ShieldOff className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
        <div className="min-w-56 flex-1 pl-1">
          <div className="font-medium">
            {keyUnavailable
              ? 'Encrypted storage is unavailable: the keychain could not unlock its key'
              : 'Secrets are stored without OS-keychain protection'}
          </div>
          <p className="mt-1 text-sp-12 text-sp-muted">
            {reasonText} {installHint(platform)}
          </p>
          {notice && (
            <p className="mt-1 text-sp-12 text-sp-text" role="status">
              {notice}
            </p>
          )}
          {status.plaintextStores.length > 0 && (
            <p className="mt-1 text-sp-12 text-sp-muted">
              Affected: {status.plaintextStores.join(', ')}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleRotate()}
          disabled={rotating}
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
        >
          <RefreshCw className={`h-3 w-3 ${rotating ? 'animate-spin' : ''}`} aria-hidden />
          {rotating ? 'Checking…' : 'Re-check'}
        </button>
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(new CustomEvent('restura:open-settings', { detail: 'secrets' }))
          }
          className={buttonVariants({ variant: 'ghost', size: 'sm' })}
        >
          <Settings2 className="h-3 w-3" aria-hidden />
          Secrets settings
        </button>
        {!keyUnavailable && (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss keychain warning"
            className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'text-sp-muted')}
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
