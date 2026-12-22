import {
  Bug,
  FlaskConical,
  Globe,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sparkles,
} from 'lucide-react';
import { cloneElement, type ReactElement, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Floater, Kbd } from '@/components/ui/spatial';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { envColorFor } from '@/features/environments/lib/envColor';
import { envHostHint } from '@/features/environments/lib/envHint';
import { CAPABILITIES } from '@/lib/shared/capabilities';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getPlatform, isElectron, openExternalUrl } from '@/lib/shared/platform';
import { modLabel, shortcutKeys } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { ARIA_DISABLED_CLASSES } from './DesktopOnlyBadge';
import { Logo } from './Logo';
import { DESKTOP_RELEASES_URL } from './WebNativeDownloadBanner';

// Re-exported so existing callers (`import { envColorFor } from '@/components/shared/TopBar'`)
// keep working; the canonical home is `@/features/environments/lib/envColor`.
export { envColorFor };

// CSS-in-JS region tag — Electron-only `WebkitAppRegion: 'drag'` / 'no-drag'.
// React types don't include it natively; cast at usage site keeps it scoped.
type DragRegion = 'drag' | 'no-drag';
const region = (value: DragRegion): React.CSSProperties =>
  ({ WebkitAppRegion: value }) as React.CSSProperties;

interface WindowChromeProps {
  onOpenImport?: () => void;
  setEnvManagerOpen?: (open: boolean) => void;
  // New — wired by the orchestrator after refactor.
  onOpenCommandPalette?: () => void;
  onOpenSettings?: () => void;
  onOpenEnvSwitcher?: () => void;
  onToggleAi?: () => void;
  onOpenBugReport?: () => void;
  onToggleSidebar?: () => void;
  sidebarCollapsed?: boolean;
}

/**
 * The application window chrome — 40px tall, edge-to-edge along the top.
 *
 * On macOS Electron we reserve horizontal space for the traffic lights; the
 * OS draws the real controls over our window via `titleBarStyle: 'hiddenInset'`.
 * Elsewhere the leftmost slot is empty.
 *
 * The component intentionally exposes the legacy `setEnvManagerOpen`,
 * `onOpenImport`, etc. props so existing call sites keep compiling — the
 * Home orchestrator will migrate to the new ones in a follow-up.
 */
export function WindowChrome({
  onOpenCommandPalette,
  onOpenSettings,
  onOpenEnvSwitcher,
  onToggleAi,
  onOpenBugReport,
  onToggleSidebar,
  sidebarCollapsed,
  setEnvManagerOpen,
}: WindowChromeProps) {
  const { environments, activeEnvironmentId } = useEnvironmentStore(
    useShallow((s) => ({
      environments: s.environments,
      activeEnvironmentId: s.activeEnvironmentId,
    }))
  );
  const activeEnv = activeEnvironmentId
    ? (environments.find((e) => e.id === activeEnvironmentId) ?? null)
    : null;

  const envName = activeEnv?.name ?? 'No environment';
  const envHost = envHostHint(activeEnv);
  const envColor = envColorFor(activeEnv);

  // macOS Electron draws real traffic lights over the window; we only reserve
  // space so nothing sits underneath them.
  const showTrafficLights = isElectron() && getPlatform() === 'darwin';

  // Legacy callbacks fall back gracefully — if the orchestrator hasn't
  // wired the new prop, we surface the old behaviour. This keeps the prop
  // contract additive.
  const handleOpenEnv = onOpenEnvSwitcher ?? (() => setEnvManagerOpen?.(true));

  const envPill = (
    <button
      type="button"
      aria-label={`Switch environment (current: ${envName})`}
      className={cn(
        'inline-flex min-w-0 items-center gap-2 h-7 px-2.5 rounded-sp-pill',
        'bg-sp-pane border border-sp-pane-line',
        'text-sp-11-5 text-sp-muted',
        'hover:bg-sp-solid hover:text-sp-text transition-colors',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
      )}
    >
      <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
      {envHost && (
        <>
          {/* Hidden on narrow windows so the centred pill can't run into the right cluster. */}
          <span className="text-sp-text truncate max-w-[220px] max-[820px]:hidden">{envHost}</span>
          <span className="text-sp-dim max-[820px]:hidden" aria-hidden="true">
            ·
          </span>
        </>
      )}
      {/* Only the dot is coloured: env colours are too light for text on a light pane. */}
      <span className={cn('inline-flex min-w-0 items-center gap-1.5', activeEnv && 'text-sp-text')}>
        <span
          className="block size-1.5 shrink-0 rounded-full"
          style={{ background: activeEnv ? envColor : 'currentColor' }}
          aria-hidden="true"
        />
        <span className="truncate">{envName}</span>
      </span>
    </button>
  );

  return (
    <header
      role="banner"
      aria-label="Application chrome"
      style={{ ...region('drag'), height: 40, padding: '0 var(--spacing-pane)' }}
      className={cn('relative flex items-center shrink-0 select-none', 'text-sp-text')}
    >
      {/* Left: reserved slot for the OS-drawn traffic lights. On macOS
          Electron (`titleBarStyle: 'hiddenInset'`) the system paints the real
          window controls at `trafficLightPosition`; we only reserve space so
          nothing sits underneath them. */}
      <div className="flex shrink-0 items-center gap-1.5">
        {showTrafficLights && (
          <span
            data-testid="traffic-light-spacer"
            className="block"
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
              icon={
                sidebarCollapsed ? (
                  <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
                )
              }
            />
          </span>
        )}
      </div>

      {/* Center: environment pill — absolutely positioned so it stays centered
          regardless of how wide the left/right slots grow. On a phone it takes
          the room between them instead. */}
      <div
        className={cn(
          'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2',
          'max-sm:static max-sm:flex max-sm:min-w-0 max-sm:flex-1 max-sm:translate-none max-sm:justify-center max-sm:px-1'
        )}
        style={region('no-drag')}
      >
        <EnvironmentQuickSwitch trigger={envPill} onOpenManager={handleOpenEnv} />
      </div>

      {/* Right: search trigger + settings */}
      <div className="ml-auto flex items-center gap-1.5 max-sm:gap-0.5" style={region('no-drag')}>
        <ShortcutTooltip label="Search and run commands" shortcutId="palette">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Open command palette"
            className={cn(
              'inline-flex items-center gap-2 h-7 pl-2.5 pr-1.5 rounded-sp-pill',
              'max-sm:size-9 max-sm:justify-center max-sm:border-transparent max-sm:bg-transparent max-sm:p-0',
              'bg-sp-pane border border-sp-pane-line',
              'text-sp-11-5 text-sp-muted',
              'hover:bg-sp-solid hover:text-sp-text transition-colors',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          >
            <Search className="size-3.5 sm:hidden" aria-hidden="true" />
            <span className="max-sm:hidden">Search</span>
            <Kbd size="xs" className="max-[640px]:hidden">
              {modLabel('K')}
            </Kbd>
          </button>
        </ShortcutTooltip>

        {hasCapability('ai.basic') ? (
          onToggleAi && (
            <ChromeIconButton
              label="Toggle AI chat"
              onClick={onToggleAi}
              icon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            />
          )
        ) : (
          // Web: keep the assistant discoverable instead of silently absent.
          <AiDesktopOnlyButton />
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
            icon={<FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />}
          />
        )}
        <ChromeIconButton
          label="Report a bug"
          className="max-[640px]:hidden"
          onClick={onOpenBugReport}
          icon={<Bug className="h-3.5 w-3.5" aria-hidden="true" />}
        />
        <ChromeIconButton
          label="Open settings"
          shortcutId="settings"
          onClick={onOpenSettings}
          icon={<Settings className="h-3.5 w-3.5" aria-hidden="true" />}
        />
      </div>
    </header>
  );
}

interface ShortcutTooltipProps {
  /** What the control does ("Hide sidebar"). */
  label: ReactNode;
  /** Registry id from `lib/shared/shortcuts`; its key caps render as `Kbd`. */
  shortcutId?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: ReactElement;
}

/**
 * Tooltip for a chrome control: the action plus its shortcut as key caps, so
 * shortcuts are discoverable on hover/focus instead of buried in a `title`.
 */
export function ShortcutTooltip({
  label,
  shortcutId,
  side = 'bottom',
  children,
}: ShortcutTooltipProps) {
  const keys = shortcutId ? shortcutKeys(shortcutId) : undefined;
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} className="flex items-center gap-2">
          <span>{label}</span>
          {keys && (
            <span className="flex items-center gap-0.5" data-testid="shortcut-keys">
              {keys.map((k) => (
                <Kbd key={k} size="xs">
                  {k}
                </Kbd>
              ))}
            </span>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

interface EnvironmentQuickSwitchProps {
  /** The control that opens the switcher (the top-bar pill, the status-bar item). */
  trigger: ReactElement<{ onClick?: () => void }>;
  onOpenManager: () => void;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom';
}

/**
 * Environment quick switch shared by the top-bar pill and the status bar, so
 * both behave the same: a menu of environments with the full manager one item
 * away. With no environments yet, the trigger opens the manager directly so
 * the create flow stays one click.
 */
export function EnvironmentQuickSwitch({
  trigger,
  onOpenManager,
  align = 'center',
  side = 'bottom',
}: EnvironmentQuickSwitchProps) {
  const { environments, activeEnvironmentId, setActiveEnvironment } = useEnvironmentStore(
    useShallow((s) => ({
      environments: s.environments,
      activeEnvironmentId: s.activeEnvironmentId,
      setActiveEnvironment: s.setActiveEnvironment,
    }))
  );
  if (environments.length === 0) return cloneElement(trigger, { onClick: onOpenManager });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} side={side} sideOffset={6} className="min-w-[200px]">
        <DropdownMenuRadioGroup
          value={activeEnvironmentId ?? ''}
          onValueChange={(id) => setActiveEnvironment(id || null)}
        >
          <DropdownMenuRadioItem value="">No environment</DropdownMenuRadioItem>
          {environments.map((env) => (
            <DropdownMenuRadioItem key={env.id} value={env.id}>
              <span
                className="mr-2 inline-block size-1.5 rounded-full"
                style={{ background: envColorFor(env) }}
                aria-hidden="true"
              />
              {env.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onOpenManager}>Manage environments…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const CHROME_ICON_BUTTON_CLASSES = cn(
  'inline-flex items-center justify-center size-[30px] pointer-coarse:size-9 rounded-sp-btn',
  'text-sp-muted hover:text-sp-text hover:bg-sp-hover transition-colors',
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
);

/**
 * Web build: the AI assistant needs the desktop app. Show the button disabled
 * with a tooltip that says why and links to the download, instead of hiding it.
 */
function AiDesktopOnlyButton() {
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-disabled="true"
            aria-label="AI chat (desktop only)"
            aria-description={CAPABILITIES['ai.basic'].notes}
            className={cn(CHROME_ICON_BUTTON_CLASSES, ARIA_DISABLED_CLASSES)}
            onClick={(e) => e.preventDefault()}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-[260px] space-y-1">
          <p className="font-medium">AI chat · Desktop only</p>
          <p className="text-sp-muted">The AI assistant runs in the Restura desktop app.</p>
          <a
            href={DESKTOP_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              void openExternalUrl(DESKTOP_RELEASES_URL);
            }}
            className="text-sp-accent hover:underline"
          >
            Get the desktop app
          </a>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

interface ChromeIconButtonProps {
  label: string;
  icon: React.ReactNode;
  onClick?: () => void;
  className?: string;
  /** Registry shortcut shown in the tooltip. */
  shortcutId?: string;
}

/**
 * Small icon-only chrome button (30×30). Its tooltip names the action and
 * shows the shortcut (when it has one) as key caps.
 */
function ChromeIconButton({ label, icon, onClick, className, shortcutId }: ChromeIconButtonProps) {
  return (
    <ShortcutTooltip label={label} {...(shortcutId ? { shortcutId } : {})}>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        className={cn(CHROME_ICON_BUTTON_CLASSES, className)}
      >
        {icon}
      </button>
    </ShortcutTooltip>
  );
}

// Default-export wrapper keeps the existing `import TopBar from '...'`
// call site (in src/routes/index.tsx) compiling without churn — the
// orchestrator owns when it moves to `WindowChrome` directly.
export default function TopBar(props: WindowChromeProps) {
  return <WindowChrome {...props} />;
}

// Re-export the Floater so consumers that need to compose around the chrome
// don't have to reach across the alias barrel.
export { Floater };
