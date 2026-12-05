import { Apple, ChevronDown, Download, Monitor, Terminal, X } from 'lucide-react';
import { type ReactElement, useEffect, useState, useSyncExternalStore } from 'react';
import { isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import { useSettingsStore } from '@/store/useSettingsStore';

/** Where the desktop app is downloaded from (banner, palette, settings). */
export const DESKTOP_RELEASES_URL = 'https://github.com/dipjyotimetia/restura/releases/latest';
const releaseUrl = DESKTOP_RELEASES_URL;
// A dismissal should stick: the command palette ("Get the desktop app") and
// Settings keep a permanent way back to the download.
const dismissalDurationMs = 30 * 24 * 60 * 60 * 1000;
/** setTimeout stores its delay as a 32-bit int; longer delays fire at once. */
const MAX_TIMEOUT_MS = 2_147_483_647;

const platforms = [
  { label: 'macOS', icon: Apple },
  { label: 'Windows', icon: Monitor },
  { label: 'Linux', icon: Terminal },
] as const;

const subscribeSettingsHydration = (onChange: () => void) =>
  useSettingsStore.persist.onFinishHydration(onChange);
const settingsHydrated = () => useSettingsStore.persist.hasHydrated();

export function WebNativeDownloadBanner(): ReactElement | null {
  // The dismissal lives in the persisted settings store, which hydrates
  // asynchronously (Dexie). Rendering before it lands showed the banner again
  // after a reload even though it had been dismissed, so wait for hydration.
  const hydrated = useSyncExternalStore(subscribeSettingsHydration, settingsHydrated, () => false);
  const dismissedUntil = useSettingsStore(
    (state) => state.settings.nativeAppDownloadBannerDismissedUntil
  );
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!dismissedUntil || dismissedUntil <= now) return;
    // Re-check at most every ~24.8 days; the effect reschedules until expiry.
    const delay = Math.min(dismissedUntil - now, MAX_TIMEOUT_MS);
    const timeout = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timeout);
  }, [dismissedUntil, now]);

  if (!hydrated || isElectron() || (dismissedUntil !== undefined && dismissedUntil > now)) {
    return null;
  }

  return (
    <aside
      aria-label="Native app download"
      className="shrink-0 border-b border-info/20 bg-info/5 px-4 py-2 text-sp-12 text-sp-muted"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-3 gap-y-1.5">
        <Download className="size-3.5 shrink-0 text-info" aria-hidden="true" />
        <span>
          Prefer native? Get desktop-only networking, certificates, and local integrations.
        </span>
        <details className="group relative">
          <summary
            className={cn(
              'flex cursor-pointer list-none items-center gap-1 rounded-sp-btn border border-info/25',
              'bg-info/10 px-2 py-1 font-medium text-info transition hover:bg-info/15',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          >
            Download native app
            <ChevronDown
              className="size-3 transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <div className="absolute right-0 z-50 mt-2 grid min-w-45 gap-1 rounded-sp-panel border border-sp-line bg-sp-surface-hi p-1.5 shadow-lg">
            {platforms.map(({ label, icon: Icon }) => (
              <a
                key={label}
                href={releaseUrl}
                className="flex items-center gap-2 rounded-sp-btn px-2.5 py-2 text-sp-12 font-medium text-sp-text transition hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
              >
                <Icon className="size-4 text-sp-muted" aria-hidden="true" />
                <span>Download for {label}</span>
              </a>
            ))}
          </div>
        </details>
        <button
          type="button"
          onClick={() =>
            updateSettings({
              nativeAppDownloadBannerDismissedUntil: Date.now() + dismissalDurationMs,
            })
          }
          aria-label="Dismiss native app download"
          className="rounded-sp-btn p-1 text-sp-muted transition hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
