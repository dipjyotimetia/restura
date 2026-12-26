import {
  Bot,
  Bug,
  FlaskConical,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
} from 'lucide-react';
import { ChromeIconButton, ShortcutTooltip } from '@/components/shared/ChromeControls';
import { ConsoleToggle } from '@/components/shared/ConsoleToggle';
import { Kbd } from '@/components/ui/spatial';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getPlatform, isElectron } from '@/lib/shared/platform';
import { modLabel } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { Logo } from './Logo';

// CSS-in-JS region tag — Electron-only `WebkitAppRegion: 'drag'` / 'no-drag'.
// React types don't include it natively; cast at usage site keeps it scoped.
type DragRegion = 'drag' | 'no-drag';
const region = (value: DragRegion): React.CSSProperties =>
  ({ WebkitAppRegion: value }) as React.CSSProperties;

interface TopBarProps {
  onOpenCommandPalette?: () => void;
  onOpenSettings?: () => void;
  onToggleAi?: (() => void) | undefined;
  onOpenBugReport?: () => void;
  onToggleSidebar?: () => void;
  sidebarCollapsed?: boolean;
  /** Offer the console (off on the welcome screen, which has none). */
  showConsole?: boolean;
}

/**
 * The application window chrome: 40px tall, edge to edge along the top. The
 * environment switch is not here but at the end of the tab row, next to the
 * request it changes.
 *
 * On macOS Electron we reserve horizontal space for the traffic lights; the
 * OS draws the real controls over our window via `titleBarStyle: 'hiddenInset'`.
 * The whole bar drags the window except its controls, so the logo and the gaps
 * beside the search field are what people hold on to: keep them free.
 */
export default function TopBar({
  onOpenCommandPalette,
  onOpenSettings,
  onToggleAi,
  onOpenBugReport,
  onToggleSidebar,
  sidebarCollapsed,
  showConsole = false,
}: TopBarProps) {
  // macOS Electron draws real traffic lights over the window; we only reserve
  // space so nothing sits underneath them.
  const showTrafficLights = isElectron() && getPlatform() === 'darwin';

  return (
    <header
      role="banner"
      aria-label="Application chrome"
      style={{ ...region('drag'), height: 40, padding: '0 var(--spacing-pane)' }}
      className="flex shrink-0 select-none items-center gap-4 text-sp-text max-sm:gap-0.5"
    >
      {/* The two sides grow equally, which keeps the search field centred. */}
      <div className="flex flex-1 items-center gap-1.5">
        {showTrafficLights && (
          <span
            data-testid="traffic-light-spacer"
            className="block shrink-0"
            style={{ width: 62 }}
            aria-hidden="true"
          />
        )}
        <span className="flex items-center gap-2 pl-1.5 pr-1">
          <Logo size={22} className="shrink-0" />
          <span className="text-sp-13 font-semibold max-sm:hidden">Restura</span>
        </span>
        {onToggleSidebar && (
          <span style={region('no-drag')}>
            <ChromeIconButton
              label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
              shortcutId="toggle-sidebar"
              onClick={onToggleSidebar}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen aria-hidden="true" />
              ) : (
                <PanelLeftClose aria-hidden="true" />
              )}
            </ChromeIconButton>
          </span>
        )}
      </div>

      {/* Looks like a field, opens the palette. On a phone it is one more icon. */}
      <ShortcutTooltip label="Search and run commands" shortcutId="palette">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label="Open command palette"
          style={region('no-drag')}
          className={cn(
            'flex h-7 w-[min(420px,36vw)] shrink-0 items-center gap-2 rounded-sp-btn px-2.5',
            'border border-sp-pane-line bg-sp-pane text-sp-12 text-sp-muted transition-colors',
            'hover:bg-sp-solid hover:text-sp-text',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
            'max-sm:size-9 max-sm:justify-center max-sm:border-transparent max-sm:bg-transparent max-sm:p-0'
          )}
        >
          <Search className="size-3.5 shrink-0 max-sm:size-4" aria-hidden="true" />
          <span className="flex-1 text-left max-sm:hidden">Search</span>
          <Kbd size="xs" className="max-sm:hidden">
            {modLabel('K')}
          </Kbd>
        </button>
      </ShortcutTooltip>

      <div className="flex flex-1 items-center justify-end max-sm:flex-none">
        <div className="flex items-center gap-1 max-sm:gap-0.5" style={region('no-drag')}>
          {showConsole && <ConsoleToggle />}
          {onToggleAi && hasCapability('ai.basic') && (
            <ChromeIconButton label="Toggle AI assistant" onClick={onToggleAi}>
              <Bot aria-hidden="true" />
            </ChromeIconButton>
          )}
          {/* AI Lab is desktop-only; on web the button would dead-end on a
              "not available" page. */}
          {hasCapability('aiLab.basic') && (
            <ChromeIconButton
              label="Open AI Lab"
              // HashRouter — set the hash directly so the chrome stays presentational
              // (no useNavigate, which would require a Router context in unit tests).
              onClick={() => {
                window.location.hash = '#/ai-lab';
              }}
            >
              <FlaskConical aria-hidden="true" />
            </ChromeIconButton>
          )}
          <ChromeIconButton
            label="Report a bug"
            className="max-sm:hidden"
            onClick={onOpenBugReport}
          >
            <Bug aria-hidden="true" />
          </ChromeIconButton>
          <ChromeIconButton label="Open settings" shortcutId="settings" onClick={onOpenSettings}>
            <Settings aria-hidden="true" />
          </ChromeIconButton>
        </div>
      </div>
    </header>
  );
}
