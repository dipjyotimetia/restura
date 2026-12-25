import { Zap } from 'lucide-react';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ConsoleToggle } from '@/components/shared/ConsoleToggle';
import { EnvironmentQuickSwitch } from '@/components/shared/EnvironmentQuickSwitch';
import { envColorFor, ShortcutTooltip } from '@/components/shared/TopBar';
import { Kbd } from '@/components/ui/spatial';
import { modLabel } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';

interface StatusBarProps {
  /** Opens the Environment Manager (from the quick switch's "Manage environments…"). */
  onOpenEnvironments?: () => void;
  // Optional — orchestrator wires this when migrating to the new chrome.
  // Falls back to the legacy `⌘K` keyboard-event dispatch so the bar still
  // works as a standalone surface during the migration window.
  onOpenCommandPalette?: () => void;
  /** Show the console's summary and toggle (off on the welcome screen). */
  showConsole?: boolean;
}

/**
 * Hex with alpha helper. Returns `#rrggbbaa` for an 8-bit alpha value.
 * Used to derive the env-dot halo from the env's solid colour without
 * importing a colour library.
 */
function withAlpha(hex: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(alpha)));
  const a = clamped.toString(16).padStart(2, '0');
  return `${hex}${a}`;
}

/**
 * Bottom status bar — 28px, on the bare canvas.
 *
 * Left cluster:  env quick switch (same menu as the top-bar pill) · ⚡ + today's request count · console
 * Right cluster: version (when the build stamps one) · ⌘K Palette
 *
 * Heavy state (active env, history count) reads through Zustand selectors so
 * the bar stays cheap to re-render — no per-second tickers, no resize listeners.
 */
/**
 * Number of entries whose timestamp falls on the local calendar day of `now`.
 * Same result as comparing `toDateString()`s, without a Date per entry.
 */
export function countToday(
  history: ReadonlyArray<{ timestamp: number }>,
  now = new Date()
): number {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  let count = 0;
  for (const h of history) if (h.timestamp >= start && h.timestamp < end) count++;
  return count;
}

export default function StatusBar({
  onOpenCommandPalette,
  onOpenEnvironments,
  showConsole = false,
}: StatusBarProps = {}) {
  const { environments, activeEnvironmentId } = useEnvironmentStore(
    useShallow((s) => ({
      environments: s.environments,
      activeEnvironmentId: s.activeEnvironmentId,
    }))
  );
  const activeEnv = activeEnvironmentId
    ? (environments.find((e) => e.id === activeEnvironmentId) ?? null)
    : null;

  // Today's request count as a primitive selector. The local-day boundary is
  // resolved once per selector run and entries are compared numerically, so a
  // history change costs one pass with no per-entry Date allocation.
  const todayCount = useHistoryStore((state) => countToday(state.history));

  const envColor = envColorFor(activeEnv);
  const envName = activeEnv?.name ?? 'No environment';

  // No made-up fallback: an unstamped build shows no version at all.
  const version = useMemo(() => {
    const v = import.meta.env.VITE_APP_VERSION;
    return v && typeof v === 'string' ? (v.startsWith('v') ? v : `v${v}`) : null;
  }, []);

  const triggerPaletteFallback = () => {
    // Legacy bridge — Home installs a global keydown listener for ⌘K, so
    // dispatching a synthetic event is enough while the new prop migrates in.
    const event = new KeyboardEvent('keydown', {
      key: 'k',
      metaKey: true,
      ctrlKey: true,
      bubbles: true,
    });
    document.dispatchEvent(event);
  };

  const handlePalette = onOpenCommandPalette ?? triggerPaletteFallback;

  return (
    // Not a live region itself — that re-announced every button and counter on
    // each change. Only the environment switch is announced (below).
    <footer
      aria-label="Application status bar"
      className={cn(
        'flex items-center justify-between shrink-0 select-none',
        'h-7 gap-3 overflow-hidden whitespace-nowrap px-3.5',
        'text-sp-muted text-sp-11'
      )}
    >
      {/* Left cluster */}
      <div className="flex items-center gap-3 min-w-0">
        <EnvironmentQuickSwitch
          align="start"
          side="top"
          onOpenManager={() => onOpenEnvironments?.()}
          trigger={
            <button
              type="button"
              aria-label={`Quick switch environment (current: ${envName})`}
              className="flex h-5 items-center gap-2 min-w-0 max-sm:hidden rounded-sp-chip px-1 -mx-1 hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
            >
              <span
                aria-hidden="true"
                className="block size-1.5 rounded-full shrink-0"
                style={{
                  background: envColor,
                  boxShadow: `0 0 0 3px ${withAlpha(envColor, 0x33)}`,
                }}
              />
              <span className="truncate text-sp-text">{envName}</span>
            </button>
          }
        />
        <span role="status" className="sr-only">
          {`Environment: ${envName}`}
        </span>

        <span className="text-sp-dim max-sm:hidden" aria-hidden="true">
          ·
        </span>

        <div className="flex items-center gap-1.5">
          <Zap className="h-3 w-3" aria-hidden="true" />
          <span>
            {todayCount} {todayCount === 1 ? 'request' : 'requests'}
          </span>
        </div>

        {showConsole && (
          <>
            <span className="text-sp-dim" aria-hidden="true">
              ·
            </span>
            <ConsoleToggle />
          </>
        )}
      </div>

      {/* Right cluster */}
      <div className="flex items-center gap-3">
        {version && (
          <>
            <span className="max-[640px]:hidden">{version}</span>
            <span className="text-sp-dim max-[640px]:hidden" aria-hidden="true">
              ·
            </span>
          </>
        )}
        <ShortcutTooltip label="Open command palette" shortcutId="palette" side="top">
          <button
            type="button"
            onClick={handlePalette}
            aria-label="Open command palette"
            className={cn(
              'inline-flex h-5 items-center gap-1.5 rounded-sp-chip px-1 -mx-1',
              'text-sp-muted hover:bg-sp-hover hover:text-sp-text transition-colors',
              'focus:outline-none focus-visible:text-sp-text focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          >
            <Kbd size="xs">{modLabel('K')}</Kbd>
            <span>Palette</span>
          </button>
        </ShortcutTooltip>
      </div>
    </footer>
  );
}
