import { useEffect } from 'react';
import NetworkConsole from '@/features/http/components/NetworkConsole';
import {
  openConsole,
  toggleConsole,
  useConsoleOpen,
} from '@/features/http/components/NetworkConsole/consoleTab';
import { useLiveScriptsNewer } from '@/features/http/components/NetworkConsole/scriptOutput';
import { useKeybindings } from '@/hooks/useKeybindings';
import { isElectron } from '@/lib/shared/platform';
import { shortcutCombo } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import type { ConsoleLog, ConsoleTest } from '@/store/useConsoleStore';
import { useConsoleStore } from '@/store/useConsoleStore';

/** One identity, so "no logs" never looks like a new result. */
const NO_LOGS: ConsoleLog[] = [];

interface ConsoleDrawerProps {
  scriptLogs?: ConsoleLog[];
  tests?: ConsoleTest[];
  onClearScripts?: () => void;
}

/**
 * The console pane at the bottom of the workspace. Its header (tabs, Preserve,
 * export, clear, collapse) belongs to NetworkConsole. Closed it takes no room
 * at all: `ConsoleToggle` in the top bar opens it.
 */
export default function ConsoleDrawer({
  scriptLogs = NO_LOGS,
  tests,
  onClearScripts,
}: ConsoleDrawerProps) {
  const open = useConsoleOpen();
  const wasOpen = useConsoleStore((s) => s.isExpanded);
  // A start without the console in the URL: open it if it was open last time.
  useEffect(() => {
    if (wasOpen && !open) openConsole();
  }, [wasOpen, open]);
  const liveScriptsNewer = useLiveScriptsNewer(scriptLogs, tests);

  // The registry's toggle-console combo (desktop Cmd/Ctrl+Shift+C; web
  // Alt+Shift+C, since Ctrl/Cmd+Shift+C is the browser's DevTools picker)
  // toggles the console. Registered here rather than in NetworkConsole because
  // that only mounts while expanded, so the shortcut could close the console but
  // never open it.
  const consoleCombo = shortcutCombo('toggle-console', isElectron());
  useKeybindings(
    consoleCombo
      ? [
          {
            combo: consoleCombo,
            // Option+Shift+C types 'Ç' on macOS, so the web alt+ combo must
            // not fire while typing (matches the tab shortcuts in routes/index).
            allowInInput: !consoleCombo.startsWith('alt+'),
            handler: toggleConsole,
          },
        ]
      : []
  );

  if (!open) return null;

  return (
    <section
      aria-label="Console"
      className={cn(
        'flex flex-col shrink-0 relative z-10',
        'sp-floater mx-pane mb-pane overflow-hidden rounded-sp-panel'
      )}
    >
      <div id="console-drawer-body" className="flex flex-col min-h-0">
        <NetworkConsole
          scriptLogs={scriptLogs}
          liveScriptsNewer={liveScriptsNewer}
          {...(tests !== undefined && { tests })}
          {...(onClearScripts !== undefined && { onClearScripts })}
        />
      </div>
    </section>
  );
}
