'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Search } from 'lucide-react';
import { useTheme } from 'next-themes';
import type * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  collectionRequestItems,
  densityToggleItem,
  groupItems,
  groupLabelId,
  hint,
  LISTBOX_ID,
  openTabItems,
  optionId,
  type PaletteItem,
  PaletteRow,
  recentItems,
  shellActionItems,
  treeActionItems,
} from '@/components/shared/CommandPaletteParts';
import { PALETTE_FRAME, PALETTE_PLACE } from '@/components/shared/CommandPaletteSkeleton';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { rankPaletteItems } from '@/components/shared/lib/rankPaletteItems';
import { CLOSE_ACTIVE_TAB_EVENT } from '@/components/shared/TabBar';
import { ReturnFocusDialogContent } from '@/components/ui/returnFocus';
import { Kbd } from '@/components/ui/spatial';
import { toggleConsole } from '@/features/http/components/NetworkConsole/consoleTab';
import { resolveEffectiveSettings } from '@/features/http/lib/effectiveSettings';
import { generateRequestCode } from '@/features/http/lib/requestCode';
import { MODE_DESCRIPTORS, MODES_IN_COMMAND_ORDER } from '@/features/registry/modes';
import { matchesModLetter } from '@/hooks/useKeybindings';
import { NARROW_LAYOUT_REASON, useNarrowWorkspace } from '@/hooks/useNarrowWorkspace';
import { useVariableDetails } from '@/hooks/useVariableStatus';
import { isKeyPress } from '@/lib/shared/ime';
import { isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import { withViewTransition } from '@/lib/shared/viewTransition';
import { useActiveResponse, useActiveTab } from '@/store/selectors';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useUiStore } from '@/store/useUiStore';
import type { RequestMode } from '@/types';
import { isConnectionMode } from '@/types';

interface CommandPaletteProps {
  onOpenEnvironments?: () => void;
  onOpenSettings?: () => void;
  onOpenShortcuts?: () => void;
  onOpenImport?: () => void;
  onSendRequest?: () => void;
  /** Toggles the AI assistant (desktop only; listed disabled on web). */
  onToggleAi?: () => void;
  onOpenBugReport?: () => void;
  /** Toggles the sidebar the way ⌘B does (overlay-aware on narrow windows). */
  onToggleSidebar?: () => void;
  // Hands off to Home's `handleRequestModeChange`, which understands the full
  // RequestMode union (graphql lives under modeOverride, not as a tab type).
  onChangeMode?: (mode: RequestMode) => void;
  onShowWelcome?: () => void;
  onRequestOpened?: () => void;
  // Optional controlled mode — when both are provided the palette becomes
  // controlled (e.g. opened by the chrome Search pill). When omitted the
  // palette keeps its internal Cmd+K listener as the sole open source.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export default function CommandPalette({
  onOpenEnvironments,
  onOpenSettings,
  onOpenShortcuts,
  onOpenImport,
  onSendRequest,
  onToggleAi,
  onOpenBugReport,
  onToggleSidebar,
  onChangeMode,
  onShowWelcome,
  onRequestOpened,
  open: openProp,
  onOpenChange,
}: CommandPaletteProps) {
  const [openInternal, setOpenInternal] = useState(false);
  const isControlled = openProp !== undefined && onOpenChange !== undefined;
  const open = isControlled ? openProp : openInternal;
  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      if (isControlled) {
        const resolved = typeof next === 'function' ? next(openProp) : next;
        onOpenChange(resolved);
      } else {
        setOpenInternal(next);
      }
    },
    [isControlled, onOpenChange, openProp]
  );
  const [query, setQuery] = useState('');
  const [highlighted, setHighlighted] = useState(0);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  // resolvedTheme (concrete 'light'|'dark'), not theme — theme can be 'system',
  // which would make the binary toggle mislabel and no-op on first click.
  const { resolvedTheme, setTheme } = useTheme();
  const updateThemeSetting = useSettingsStore((s) => s.updateSettings);
  const density = useSettingsStore((s) => s.settings.density);
  const createNewRequest = useRequestStore((s) => s.createNewRequest);
  const tabs = useRequestStore((s) => s.tabs);
  const switchTab = useRequestStore((s) => s.switchTab);
  const collections = useCollectionStore((s) => s.collections);
  const clearHistory = useHistoryStore((s) => s.clearHistory);
  const history = useHistoryStore((s) => s.history);
  const environments = useEnvironmentStore((s) => s.environments);
  const activeEnvironmentId = useEnvironmentStore((s) => s.activeEnvironmentId);
  const setActiveEnvironment = useEnvironmentStore((s) => s.setActiveEnvironment);
  const currentResponse = useActiveResponse();
  const activeTab = useActiveTab();
  // A WS/Socket.IO/Kafka/GraphQL tab is a placeholder type:'http' tab with a
  // modeOverride; in those modes RequestBuilder (which hosts the code-gen /
  // load-test dialogs) isn't mounted, so gate on the effective mode.
  const activeIsHttp = !activeTab?.modeOverride && activeTab?.request?.type === 'http';
  const variables = useVariableDetails('request', open);
  // On a narrow window the workspace forces a stacked layout; toggling the setting
  // there would write silently with no visible effect.
  const isNarrowWorkspace = useNarrowWorkspace();

  // Toggle ⌘K / Ctrl+K — works regardless of controlled/uncontrolled mode.
  useEffect(() => {
    if (isControlled) return;
    const down = (e: KeyboardEvent) => {
      if (matchesModLetter(e, 'k')) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, [isControlled, setOpen]);

  // Reset transient state on open; drop a pending confirm when the palette
  // closes by any route (e.g. its own Cmd+K toggle).
  useEffect(() => {
    if (open) {
      setQuery('');
      setHighlighted(0);
    } else {
      setConfirmClearOpen(false);
    }
  }, [open]);

  const close = useCallback(() => setOpen(false), [setOpen]);
  const run = useCallback(
    (item: PaletteItem) => {
      // Disabled rows stay listed (with their reason) but do nothing.
      if (item.disabledReason) return;
      if (!item.keepOpen) close();
      item.onSelect();
      if (item.kind === 'request') onRequestOpened?.();
    },
    [close, onRequestOpened]
  );

  // Apart from the other rows: thousands of requests, and tabs change far more often.
  const requestItems = useMemo(() => collectionRequestItems(collections), [collections]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];

    items.push(...recentItems(history, tabs));
    items.push(...openTabItems(tabs, activeTab?.id, switchTab));

    for (const item of requestItems) items.push(item);

    // Actions group
    if (onSendRequest) {
      items.push({
        id: 'send',
        kind: 'action',
        group: 'Actions',
        name: 'Send request',
        shortcut: hint('send'),
        onSelect: onSendRequest,
      });
    }
    if (collections.length > 0) items.push(...treeActionItems());
    if (currentResponse) {
      items.push({
        id: 'copy-response',
        kind: 'action',
        group: 'Actions',
        name: 'Copy response body',
        onSelect: () => navigator.clipboard.writeText(currentResponse.body),
      });
    }
    if (activeIsHttp) {
      items.push({
        id: 'generate-code',
        kind: 'action',
        group: 'Actions',
        name: 'Generate code for current request',
        onSelect: () => useUiStore.getState().setCodeGenOpen(true),
      });
      items.push({
        id: 'copy-curl',
        kind: 'action',
        group: 'Actions',
        name: 'Copy as cURL',
        onSelect: () => {
          const tab = useRequestStore.getState().getActiveTab();
          if (tab?.request.type !== 'http') return;
          const code = generateRequestCode(tab.request, 'curl', {
            variables,
            maskSecrets: true,
            settings: resolveEffectiveSettings(
              tab.request.settings,
              useSettingsStore.getState().settings
            ),
          });
          void navigator.clipboard.writeText(code).then(() => toast.success('Copied as cURL'));
        },
      });
      items.push({
        id: 'load-test',
        kind: 'action',
        group: 'Actions',
        name: 'Run load test on current request',
        onSelect: () => useUiStore.getState().setLoadTestOpen(true),
      });
    }
    if (onOpenImport) {
      items.push({
        id: 'import',
        kind: 'action',
        group: 'Actions',
        name: 'Import collection',
        onSelect: onOpenImport,
      });
    }
    if (activeTab) {
      items.push({
        id: 'close-tab',
        kind: 'action',
        group: 'Actions',
        name: 'Close tab',
        shortcut: hint('close-tab'),
        onSelect: () => window.dispatchEvent(new Event(CLOSE_ACTIVE_TAB_EVENT)),
      });
      items.push({
        id: 'duplicate-tab',
        kind: 'action',
        group: 'Actions',
        name: 'Duplicate tab',
        onSelect: () => useRequestStore.getState().duplicateTab(activeTab.id),
      });
    }
    items.push({
      id: 'reopen-tab',
      kind: 'action',
      group: 'Actions',
      name: 'Reopen closed tab',
      shortcut: hint('reopen-tab'),
      onSelect: () => useRequestStore.getState().reopenClosedTab(),
    });
    items.push({
      id: 'toggle-sidebar',
      kind: 'action',
      group: 'Actions',
      name: 'Toggle sidebar',
      shortcut: hint('toggle-sidebar'),
      onSelect: () => {
        if (onToggleSidebar) return onToggleSidebar();
        const settings = useSettingsStore.getState();
        settings.updateSettings({ sidebarCollapsed: !settings.settings.sidebarCollapsed });
      },
    });
    items.push({
      id: 'toggle-layout',
      kind: 'action',
      group: 'Actions',
      name: 'Toggle side-by-side or stacked layout',
      ...(isNarrowWorkspace && { disabledReason: NARROW_LAYOUT_REASON }),
      onSelect: () => {
        const settings = useSettingsStore.getState();
        settings.updateSettings({
          layoutOrientation:
            settings.settings.layoutOrientation === 'vertical' ? 'horizontal' : 'vertical',
        });
      },
    });
    items.push({
      id: 'toggle-console',
      kind: 'action',
      group: 'Actions',
      name: 'Toggle console',
      shortcut: hint('toggle-console'),
      onSelect: toggleConsole,
    });
    items.push(...shellActionItems({ onToggleAi, onOpenBugReport }));
    items.push({
      id: 'clear-history',
      kind: 'action',
      group: 'Actions',
      name: 'Clear history',
      keepOpen: true,
      onSelect: () => setConfirmClearOpen(true),
    });

    // New group — desktop-only modes (Kafka, MQTT: the worker can't open raw
    // TCP) are listed disabled on web, matching the tab strip's new-tab menu,
    // so users can discover them instead of wondering where they went.
    const newProtos = MODES_IN_COMMAND_ORDER.map((type) => ({
      proto: MODE_DESCRIPTORS[type].chip,
      type,
      label: MODE_DESCRIPTORS[type].commandLabel,
      desktopOnly: MODE_DESCRIPTORS[type].desktopOnly === true && !isElectron(),
    }));
    for (const p of newProtos) {
      items.push({
        id: `new-${p.type}`,
        kind: 'new',
        group: 'New',
        name: p.label,
        proto: p.proto,
        ...(p.desktopOnly && { disabledReason: 'Desktop only' }),
        onSelect: () => {
          if (isConnectionMode(p.type)) {
            onChangeMode?.(p.type);
          } else {
            createNewRequest(p.type);
          }
        },
      });
    }

    // Environments group — switch the active environment without opening the
    // manager. Includes a "No environment" entry to clear the selection.
    if (environments.length > 0) {
      items.push({
        id: 'env-none',
        kind: 'environment',
        group: 'Environments',
        name: 'No environment',
        keywords: 'switch environment',
        activeMarker: activeEnvironmentId === null,
        onSelect: () => setActiveEnvironment(null),
      });
      for (const env of environments) {
        items.push({
          id: `env-${env.id}`,
          kind: 'environment',
          group: 'Environments',
          name: env.name,
          keywords: 'switch environment',
          activeMarker: env.id === activeEnvironmentId,
          onSelect: () => setActiveEnvironment(env.id),
        });
      }
    }

    // Settings group
    items.push({
      id: 'toggle-theme',
      kind: 'setting',
      group: 'Settings',
      name: resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
      onSelect: () =>
        withViewTransition(() => {
          const next = resolvedTheme === 'dark' ? 'light' : 'dark';
          setTheme(next);
          // Keep the Dexie-persisted settings copy in sync with next-themes so
          // the two storage sources don't diverge (matches SettingsDrawer).
          updateThemeSetting({ theme: next });
        }),
    });
    items.push(densityToggleItem(density, updateThemeSetting));
    if (onOpenShortcuts) {
      items.push({
        id: 'shortcuts',
        kind: 'setting',
        group: 'Settings',
        name: 'Keyboard shortcuts',
        shortcut: hint('shortcuts'),
        onSelect: onOpenShortcuts,
      });
    }
    if (onShowWelcome) {
      items.push({
        id: 'show-welcome',
        kind: 'setting',
        group: 'Settings',
        name: 'Show welcome screen',
        onSelect: onShowWelcome,
      });
    }
    if (onOpenSettings) {
      items.push({
        id: 'open-settings',
        kind: 'setting',
        group: 'Settings',
        name: 'Open settings',
        shortcut: hint('settings'),
        onSelect: onOpenSettings,
      });
    }
    if (onOpenEnvironments) {
      items.push({
        id: 'manage-envs',
        kind: 'setting',
        group: 'Settings',
        name: 'Manage environments',
        onSelect: onOpenEnvironments,
      });
    }

    return items;
  }, [
    requestItems,
    collections.length,
    tabs,
    switchTab,
    history,
    environments,
    activeEnvironmentId,
    setActiveEnvironment,
    activeIsHttp,
    onSendRequest,
    onToggleAi,
    onOpenBugReport,
    onToggleSidebar,
    onOpenImport,
    onOpenEnvironments,
    onOpenSettings,
    onOpenShortcuts,
    onChangeMode,
    onShowWelcome,
    currentResponse,
    activeTab,
    variables,
    createNewRequest,
    resolvedTheme,
    setTheme,
    updateThemeSetting,
    density,
    isNarrowWorkspace,
  ]);

  // Rows render grouped and keyboard selection indexes into `shown`, so its
  // order is the on-screen order.
  const matches = useMemo(() => rankPaletteItems(allItems, query), [allItems, query]);
  const { groups: grouped, shown } = useMemo(() => groupItems(matches), [matches]);

  // Keep highlighted in range
  useEffect(() => {
    if (highlighted >= shown.length && shown.length > 0) setHighlighted(shown.length - 1);
  }, [shown.length, highlighted]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlighted((h) => Math.min(shown.length - 1, h + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlighted((h) => Math.max(0, h - 1));
      } else if (isKeyPress(e, 'Enter') && !confirmClearOpen) {
        e.preventDefault();
        const target = shown[highlighted];
        if (target) run(target);
      }
    },
    [shown, highlighted, run, confirmClearOpen]
  );

  // Scroll the highlighted row into view
  useEffect(() => {
    if (!listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-cmd-index="${highlighted}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            'fixed inset-0 z-50 bg-scrim',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
          )}
        />
        <ReturnFocusDialogContent
          aria-label="Command palette"
          onKeyDown={onKeyDown}
          className={cn(
            PALETTE_FRAME,
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
          )}
          style={PALETTE_PLACE}
        >
          <DialogPrimitive.Title className="sr-only">Command palette</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Choose a result with the arrow keys and press Enter.
          </DialogPrimitive.Description>

          {/* Header */}
          <div className="flex h-13 shrink-0 items-center gap-3 border-b border-sp-line px-4">
            <Search size={15} className="text-sp-dim shrink-0" aria-hidden="true" />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlighted(0);
              }}
              role="combobox"
              aria-expanded={shown.length > 0}
              aria-controls={LISTBOX_ID}
              aria-autocomplete="list"
              {...(shown[highlighted] && {
                'aria-activedescendant': optionId(shown[highlighted].id),
              })}
              aria-label="Search requests and commands"
              placeholder="Search requests and commands"
              className="flex-1 bg-transparent outline-none text-sp-text placeholder:text-sp-dim text-sp-14"
              // The palette is the focus container; the global :focus-visible
              // outline (unlayered) would box the field inside it, so the
              // inline style opts out.
              style={{ outline: 'none' }}
            />
            <Kbd size="xs">Esc</Kbd>
          </div>

          <InlineConfirm
            open={confirmClearOpen}
            onOpenChange={(next) => {
              setConfirmClearOpen(next);
              if (!next) close();
            }}
            title="Clear history?"
            description="Every request in your history is deleted, favorites included. You can't undo this."
            confirmText="Clear history"
            variant="destructive"
            onConfirm={clearHistory}
            className="m-2 mb-0 shrink-0"
          />

          {/* List */}
          <div
            ref={listRef}
            id={LISTBOX_ID}
            role="listbox"
            aria-label="Results"
            className="flex-1 overflow-y-auto py-2"
            style={{ minHeight: 0 }}
          >
            {shown.length === 0 ? (
              <div className="px-4 py-12 text-center text-sp-muted text-sp-12">
                No matches for &lsquo;{query}&rsquo;
              </div>
            ) : (
              grouped.map((g) => (
                <div
                  key={g.group}
                  role="group"
                  aria-labelledby={groupLabelId(g.group)}
                  className="mb-2 last:mb-0"
                >
                  <div id={groupLabelId(g.group)} className="sp-label px-4 pt-2 pb-1">
                    {g.group}
                  </div>
                  <div>
                    {g.items.map((it, i) => {
                      const index = g.start + i;
                      return (
                        <PaletteRow
                          key={it.id}
                          item={it}
                          index={index}
                          active={index === highlighted}
                          onHighlight={setHighlighted}
                          onRun={run}
                        />
                      );
                    })}
                    {g.hidden > 0 && (
                      <p className="mx-2 px-3 py-2 text-sp-12 text-sp-dim">
                        {g.hidden.toLocaleString('en-US')} more. Type to find them.
                      </p>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </ReturnFocusDialogContent>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
