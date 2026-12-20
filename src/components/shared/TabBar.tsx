import { ChevronDown, Pin, PinOff, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Floater, ProtoChip } from '@/components/ui/spatial';
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { saveToCollectionBlockedReason } from '@/features/collections/lib/collectable';
import {
  isConnectionPresetTab,
  saveTabBackToCollection,
} from '@/features/collections/lib/saveBack';
import { liveTabIds, useLiveTabIds } from '@/features/registry/liveConnections';
import { MODE_DESCRIPTORS } from '@/features/registry/modes';
import { isImeComposing } from '@/lib/shared/ime';
import { shortcutHint } from '@/lib/shared/shortcuts';
import { useOverflowFade } from '@/lib/shared/useOverflowFade';
import { cn } from '@/lib/shared/utils';
import { useRequestStore } from '@/store/useRequestStore';
import type { RequestMode, RequestTab, TabModeOverride } from '@/types';
import { isConnectionMode } from '@/types';
import { SaveToCollectionDialog } from './LazySaveToCollectionDialog';
import { carriesUrl, seedUrl, sourceUrlOf, tabMode } from './lib/openAs';
import {
  type BulkClose,
  CLOSE_ACTIVE_TAB_EVENT,
  canMoveTab,
  moveTab,
  tabChipProtocol,
  tabDisplayName,
  tabsClosedBy,
} from './lib/tabStrip';
import { ProtocolMenuItems, ProtocolPicker } from './ProtocolPicker';
import { TabBarOverflowMenu, useOverflowing } from './TabBarOverflowMenu';
import { ShortcutTooltip } from './TopBar';

// Tablists own only tabs: chip buttons are mouse-only (keys: Delete; Shift+F10 menu).
const CHIP_ACTION = { 'aria-hidden': true, tabIndex: -1 } as const;

type NewRequestMode = RequestMode;

export { CLOSE_ACTIVE_TAB_EVENT, moveTab, tabDisplayName };

interface TabStripProps {
  onSaveToCollection?: (tabId: string) => void;
  /**
   * Switches the workspace to a mode that doesn't have its own RequestType
   * (graphql, websocket, socketio, kafka). The orchestrator owns the mode
   * override; the TabStrip just announces intent.
   */
  onChangeMode?: (mode: TabModeOverride) => void;
}

/**
 * Spatial Depth tab strip — replaces the legacy underlined-tab bar.
 *
 * Behaviour preserved from the previous implementation:
 *   - drag-and-drop reorder (native HTML5 DnD)
 *   - context menu (rename / save / duplicate / close / close others / close all)
 *   - inline rename on double-click
 *   - dirty indicator (dot + save-back affordance when bound to a collection)
 *   - keyboard navigation (arrow-left/right to switch, Delete to close)
 *   - new-tab dropdown at the right edge
 *
 * Visual contract from the design handoff (§5):
 *   - Floater(pill, float), padded 4 px, horizontal scroll on overflow
 *   - Per-tab: ProtoChip + name (max ~130px) + dirty dot + × close
 *   - Active tab: `bg-sp-active` + inset 1px ring of accent glow
 */
export function TabStrip({ onSaveToCollection, onChangeMode }: TabStripProps) {
  const tabs = useRequestStore((s) => s.tabs);
  const activeTabId = useRequestStore((s) => s.activeTabId);
  const switchTab = useRequestStore((s) => s.switchTab);
  const closeTab = useRequestStore((s) => s.closeTab);
  const closeOtherTabs = useRequestStore((s) => s.closeOtherTabs);
  const closeAllTabs = useRequestStore((s) => s.closeAllTabs);
  const closeTabsToRight = useRequestStore((s) => s.closeTabsToRight);
  const togglePinTab = useRequestStore((s) => s.togglePinTab);
  const duplicateTab = useRequestStore((s) => s.duplicateTab);
  const createNewRequest = useRequestStore((s) => s.createNewRequest);
  const reorderTabs = useRequestStore((s) => s.reorderTabs);
  const renameTab = useRequestStore((s) => s.renameTab);
  const clearTabDirty = useRequestStore((s) => s.clearTabDirty);

  const handleNewTab = (mode: NewRequestMode) => {
    if (isConnectionMode(mode)) {
      onChangeMode?.(mode);
      return;
    }
    createNewRequest(mode);
  };

  // Open the tab's target in a new tab of another protocol, carrying its URL
  // where the target keeps URLs per tab. The source tab is left untouched.
  const handleOpenAs = (tab: RequestTab, mode: RequestMode) => {
    const url = sourceUrlOf(tab);
    const before = useRequestStore.getState().activeTabId;
    handleNewTab(mode);
    const opened = useRequestStore.getState().activeTabId;
    if (opened && opened !== before) seedUrl(opened, mode, url);
  };

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [localSaveDialogTabId, setLocalSaveDialogTabId] = useState<string | null>(null);
  // Tab awaiting a discard/save decision (only ever set for tabs with unsaved edits).
  const [pendingCloseId, setPendingCloseId] = useState<string | null>(null);
  // Close others / Close All awaiting confirmation because a tab being closed
  // has unsaved edits. `keepId` is the tab kept by Close others (null = all).
  const [pendingBulkClose, setPendingBulkClose] = useState<BulkClose | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const activeTabRef = useRef<HTMLButtonElement>(null);
  const focusActiveOnSwitch = useRef(false);
  const fadeRef = useOverflowFade<HTMLDivElement>();
  // Track overflow so the "all tabs" dropdown only appears when tabs are cropped.
  const [isOverflowing, stripRef] = useOverflowing(fadeRef);
  const liveIds = useLiveTabIds(tabs.map((t) => t.id));

  const openSaveDialog = onSaveToCollection ?? setLocalSaveDialogTabId;

  useEffect(() => {
    if (renamingTabId) renameInputRef.current?.select();
  }, [renamingTabId]);

  // Keep the active tab visible when the strip overflows — otherwise a freshly
  // selected/created tab can land off-screen behind the cropped edge with no
  // affordance. `inline: 'nearest'` avoids jumping when it's already visible.
  useEffect(() => {
    // `scrollIntoView` is absent under jsdom — guard so test renders don't throw.
    if (typeof activeTabRef.current?.scrollIntoView === 'function') {
      activeTabRef.current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    // Arrow-key navigation moves focus with the selection (roving tabindex).
    if (focusActiveOnSwitch.current) {
      focusActiveOnSwitch.current = false;
      activeTabRef.current?.focus();
    }
  }, [activeTabId]);

  const startRename = (tabId: string, currentName: string) => {
    setRenamingTabId(tabId);
    setRenameValue(currentName);
  };

  const commitRename = () => {
    if (renamingTabId && renameValue.trim()) {
      renameTab?.(renamingTabId, renameValue.trim());
    }
    setRenamingTabId(null);
  };

  const cancelRename = () => setRenamingTabId(null);

  // Closing a tab with unsaved edits or a live connection asks first; clean,
  // idle tabs close immediately.
  const requestClose = (tabId: string) => {
    const dirty = tabs.find((t) => t.id === tabId)?.isDirty;
    if (dirty || liveTabIds([tabId]).length > 0) setPendingCloseId(tabId);
    else closeTab(tabId);
  };

  const pendingTab = tabs.find((t) => t.id === pendingCloseId);
  const pendingIsLive = pendingTab ? liveTabIds([pendingTab.id]).length > 0 : false;

  const runBulkClose = (bulk: BulkClose) => {
    if (bulk.kind === 'others') closeOtherTabs(bulk.id);
    else if (bulk.kind === 'right') closeTabsToRight(bulk.id);
    else closeAllTabs();
  };

  const requestBulkClose = (bulk: BulkClose) => {
    const closing = tabsClosedBy(tabs, bulk);
    if (closing.some((t) => t.isDirty) || liveTabIds(closing.map((t) => t.id)).length > 0) {
      setPendingBulkClose(bulk);
    } else runBulkClose(bulk);
  };

  // Keyboard/menu "close tab" goes through the same unsaved-changes prompt.
  useEffect(() => {
    const onCloseActive = () => {
      if (activeTabId) requestClose(activeTabId);
    };
    window.addEventListener(CLOSE_ACTIVE_TAB_EVENT, onCloseActive);
    return () => window.removeEventListener(CLOSE_ACTIVE_TAB_EVENT, onCloseActive);
  });

  const bulkClosing = pendingBulkClose ? tabsClosedBy(tabs, pendingBulkClose) : [];
  const bulkDirtyTabs = bulkClosing.filter((t) => t.isDirty);
  const bulkLiveCount = pendingBulkClose ? liveTabIds(bulkClosing.map((t) => t.id)).length : 0;

  const handleSaveBack = (tabId: string, savedRequestId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (saveTabBackToCollection(tab.request, savedRequestId, tab)) {
      clearTabDirty?.(tabId);
    }
  };

  return (
    <>
      <div className="shrink-0 flex items-center gap-1">
        <Floater
          radius="panel"
          elevation="float"
          className="sp-chrome flex min-w-0 flex-1 items-center gap-0.5 p-1"
        >
          {/*
            tablist wraps the request tabs. New-request stays a sibling (not a
            tablist child). Each chip still pairs role=tab with close/save
            controls — a closable-tabs compromise; Delete closes the focused tab.
          */}
          <div
            ref={stripRef}
            role="tablist"
            aria-label="Request tabs"
            className={cn(
              'flex min-w-0 flex-1 items-center gap-0.5',
              // Horizontal scroll fallback when many tabs are open. We
              // intentionally hide the scrollbar — overflow is signalled by
              // the sp-scroll-fade edge masks on the cropped side.
              'overflow-x-auto overflow-y-hidden no-scrollbar sp-scroll-fade'
            )}
            // Mouse wheels only scroll vertically; map that onto the strip's
            // horizontal overflow so cropped tabs are reachable without a trackpad.
            onWheel={(e) => {
              const el = e.currentTarget;
              if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
              if (el.scrollWidth <= el.clientWidth) return;
              el.scrollLeft += e.deltaY;
            }}
            onKeyDown={(e) => {
              // Only tab chips: keys bubbling from the rename input or portalled menus must not close tabs.
              const target = e.target as HTMLElement | null;
              if (target?.getAttribute?.('role') !== 'tab') return;
              const idx = tabs.findIndex((t) => t.id === activeTabId);
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                const next = tabs[(idx + 1) % tabs.length];
                if (next) {
                  focusActiveOnSwitch.current = true;
                  switchTab(next.id);
                }
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
                if (prev) {
                  focusActiveOnSwitch.current = true;
                  switchTab(prev.id);
                }
              } else if (e.key === 'Delete' && activeTabId) {
                e.preventDefault();
                requestClose(activeTabId);
              }
            }}
          >
            {tabs.map((tab, tabIndex) => {
              const isActive = tab.id === activeTabId;
              const isRenaming = tab.id === renamingTabId;
              const displayName = tabDisplayName(tab);
              const saveBlockedReason = saveToCollectionBlockedReason(tab);
              const isLive = liveIds.includes(tab.id);
              const chipProtocol = tabChipProtocol(tab);
              // The visible dots are aria-hidden; their meaning rides the tab's name.
              const accessibleName = [
                displayName,
                tab.pinned ? 'pinned' : null,
                tab.isDirty ? 'unsaved changes' : null,
                isLive ? 'live connection' : null,
              ]
                .filter(Boolean)
                .join(', ');

              return (
                <ContextMenu key={tab.id}>
                  <ContextMenuTrigger asChild>
                    <div
                      // Middle-click closes, as in browsers and editors.
                      onAuxClick={(e) => {
                        if (e.button !== 1) return;
                        e.preventDefault();
                        requestClose(tab.id);
                      }}
                      className={cn(
                        'group relative inline-flex items-center gap-1.5 shrink-0',
                        'rounded-sp-btn px-2.5 py-1.5 transition-colors border border-transparent',
                        isActive
                          ? // Active: surface + inset 2px accent bar, as in the sub-tab bars.
                            "text-sp-text bg-sp-surface after:absolute after:bottom-0 after:left-2 after:right-2 after:h-0.5 after:rounded-full after:bg-sp-accent after:content-['']"
                          : 'text-sp-muted hover:text-sp-text hover:bg-sp-hover'
                      )}
                    >
                      {isRenaming ? (
                        <input
                          ref={renameInputRef}
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            e.stopPropagation(); // keep Delete, arrows etc. in the input
                            if (e.key === 'Enter' && !isImeComposing(e)) commitRename();
                            if (e.key === 'Escape' && !isImeComposing(e)) cancelRename();
                          }}
                          className={cn(
                            'bg-transparent outline-none border-b border-sp-accent',
                            'text-sp-text text-sp-12 font-sans',
                            'min-w-[8ch] max-w-[130px]'
                          )}
                          aria-label="Rename request"
                        />
                      ) : (
                        <button
                          ref={isActive ? activeTabRef : undefined}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          aria-label={accessibleName}
                          aria-keyshortcuts="Delete Shift+F10"
                          tabIndex={isActive ? 0 : -1}
                          onClick={() => switchTab(tab.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              switchTab(tab.id);
                            }
                          }}
                          draggable
                          onDragStart={(e) => {
                            setDraggingId(tab.id);
                            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (!draggingId || draggingId === tab.id) return;
                            const ids = tabs.map((t) => t.id);
                            const fromIdx = ids.indexOf(draggingId);
                            const toIdx = ids.indexOf(tab.id);
                            if (fromIdx === -1 || toIdx === -1) return;
                            ids.splice(fromIdx, 1);
                            ids.splice(toIdx, 0, draggingId);
                            reorderTabs(ids);
                            setDraggingId(null);
                          }}
                          onDragEnd={() => setDraggingId(null)}
                          className="inline-flex min-w-0 items-center gap-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
                        >
                          {tab.pinned && (
                            <Pin
                              aria-hidden="true"
                              data-testid="tab-pin-icon"
                              className="size-3 shrink-0 -rotate-45 text-sp-accent"
                            />
                          )}
                          {!isActive && <ProtoChip protocol={chipProtocol} />}
                          <span
                            className="truncate font-sans text-sp-12"
                            style={{ maxWidth: 130 }}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              switchTab(tab.id);
                              startRename(tab.id, tab.request.name);
                            }}
                            title={displayName}
                          >
                            {displayName}
                          </span>

                          {/* Dirty dot — only when truly unsaved (no bound saved
                            request). When there is a bound request, the adjacent
                            save button exposes that action independently. */}
                          {isLive && (
                            <span
                              aria-hidden="true"
                              title="Live connection"
                              data-testid="tab-live-dot"
                              className="block size-[6px] rounded-full bg-success shrink-0"
                            />
                          )}

                          {tab.isDirty && !tab.savedRequestId && (
                            <span
                              aria-hidden="true"
                              className="block size-[5px] rounded-full sp-accent-glow shrink-0"
                              style={{ background: 'var(--sp-accent)' }}
                            />
                          )}
                        </button>
                      )}

                      {isActive && !isRenaming && (
                        <ProtocolPicker
                          exclude={[tabMode(tab)]}
                          onSelect={(mode) => handleOpenAs(tab, mode)}
                          trigger={
                            <button
                              type="button"
                              {...CHIP_ACTION}
                              aria-label={`Open as another protocol (current: ${MODE_DESCRIPTORS[tabMode(tab)].label})`}
                              className="order-first -ml-1 inline-flex items-center gap-0.5 rounded-sp-chip pr-0.5 hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
                            >
                              <ProtoChip protocol={chipProtocol} />
                              <ChevronDown className="size-3 text-sp-muted" aria-hidden="true" />
                            </button>
                          }
                        />
                      )}
                      {tab.isDirty && tab.savedRequestId && (
                        <button
                          type="button"
                          {...CHIP_ACTION}
                          aria-label="Save changes to collection"
                          title="Save changes"
                          onClick={() => handleSaveBack(tab.id, tab.savedRequestId!)}
                          // 16px hit target around the 5px dot.
                          className="-mx-1 inline-flex size-4 shrink-0 items-center justify-center rounded-full hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
                        >
                          <span
                            aria-hidden="true"
                            className="block size-[5px] rounded-full sp-accent-glow"
                            style={{ background: 'var(--sp-accent)' }}
                          />
                        </button>
                      )}

                      {/* Pinned tabs drop the hover X so a stray click can't close
                        them; Close stays in the context menu and on middle-click. */}
                      {!tab.pinned && (
                        <button
                          type="button"
                          aria-label={`close ${displayName}`}
                          {...CHIP_ACTION}
                          onClick={() => requestClose(tab.id)}
                          className={cn(
                            'inline-flex shrink-0 items-center justify-center w-4 h-4 rounded-sp-chip',
                            'text-sp-muted hover:text-sp-text',
                            'transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
                            isActive
                              ? '-mr-1 opacity-70 hover:opacity-100 hover:bg-sp-hover'
                              : // Inactive: overlaid (width never changes on hover); opaque
                                // chrome + hover tint as inset shadow hides the title beneath.
                                'absolute right-1 top-1/2 -translate-y-1/2 bg-[var(--sp-chrome)] shadow-[inset_0_0_0_1rem_var(--sp-hover-bg)] hover:shadow-[inset_0_0_0_1rem_var(--sp-hover-bg),inset_0_0_0_1rem_var(--sp-hover-bg)] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto'
                          )}
                        >
                          <X className="size-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem
                      onClick={() => {
                        switchTab(tab.id);
                        startRename(tab.id, tab.request.name);
                      }}
                    >
                      Rename
                    </ContextMenuItem>
                    {saveBlockedReason ? (
                      // Disabled items swallow pointer events, so the tooltip
                      // hangs off a wrapper that still receives hover/focus.
                      <TooltipProvider delayDuration={200}>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="block" tabIndex={-1}>
                              <ContextMenuItem disabled aria-description={saveBlockedReason}>
                                Save to collection…
                                <span className="ml-auto pl-3 text-sp-11 text-sp-dim">
                                  Not supported yet
                                </span>
                              </ContextMenuItem>
                            </span>
                          </TooltipTrigger>
                          {/* Portalled: the menu content clips overflow. */}
                          <TooltipPortal>
                            <TooltipContent side="right" className="max-w-[260px]">
                              {saveBlockedReason}
                            </TooltipContent>
                          </TooltipPortal>
                        </Tooltip>
                      </TooltipProvider>
                    ) : (
                      <ContextMenuItem onClick={() => openSaveDialog(tab.id)}>
                        Save to collection…
                      </ContextMenuItem>
                    )}
                    {/* Connection-preset edits (Kafka / MQTT / WebSocket /
                      Socket.IO) live in the connection store and never mark
                      the tab dirty, so a preset-linked tab can always save
                      (#984, #1209). */}
                    {(tab.isDirty || isConnectionPresetTab(tab)) && tab.savedRequestId && (
                      <ContextMenuItem onClick={() => handleSaveBack(tab.id, tab.savedRequestId!)}>
                        Save changes
                      </ContextMenuItem>
                    )}
                    <ContextMenuSeparator />
                    <ContextMenuItem className="gap-2" onClick={() => togglePinTab(tab.id)}>
                      {tab.pinned ? (
                        <PinOff className="size-3.5" aria-hidden="true" />
                      ) : (
                        <Pin className="size-3.5" aria-hidden="true" />
                      )}
                      {tab.pinned ? 'Unpin tab' : 'Pin tab'}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => duplicateTab(tab.id)}>
                      Duplicate
                    </ContextMenuItem>
                    <ContextMenuSub>
                      <ContextMenuSubTrigger>Open as…</ContextMenuSubTrigger>
                      <ContextMenuSubContent>
                        <ProtocolMenuItems
                          item={ContextMenuItem}
                          exclude={[tabMode(tab)]}
                          onSelect={(mode) => handleOpenAs(tab, mode)}
                          hint={(mode) =>
                            carriesUrl(mode) ? null : (
                              <span className="ml-auto pl-3 text-sp-11 text-sp-dim">
                                URL not carried
                              </span>
                            )
                          }
                        />
                      </ContextMenuSubContent>
                    </ContextMenuSub>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      disabled={!canMoveTab(tabs, tabIndex, -1)}
                      onClick={() => moveTab(tab.id, -1)}
                    >
                      Move left
                      <MenuShortcut id="move-tab-left" />
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!canMoveTab(tabs, tabIndex, 1)}
                      onClick={() => moveTab(tab.id, 1)}
                    >
                      Move right
                      <MenuShortcut id="move-tab-right" />
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => requestClose(tab.id)}>Close</ContextMenuItem>
                    <ContextMenuItem
                      disabled={tabsClosedBy(tabs, { kind: 'others', id: tab.id }).length === 0}
                      onClick={() => requestBulkClose({ kind: 'others', id: tab.id })}
                    >
                      Close others
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={tabsClosedBy(tabs, { kind: 'right', id: tab.id }).length === 0}
                      onClick={() => requestBulkClose({ kind: 'right', id: tab.id })}
                    >
                      Close tabs to the right
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={tabsClosedBy(tabs, { kind: 'all' }).length === 0}
                      onClick={() => requestBulkClose({ kind: 'all' })}
                    >
                      Close all
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>

          {/* Split button: the main part opens HTTP at once (like the
              shortcut); the caret opens the protocol picker. */}
          <div className="ml-0.5 inline-flex shrink-0 items-center rounded-sp-btn">
            <ShortcutTooltip label="New HTTP request" shortcutId="new-tab">
              <button
                type="button"
                aria-label="New HTTP request"
                onClick={() => handleNewTab('http')}
                className={cn(
                  'inline-flex h-7 items-center justify-center gap-1 rounded-l-sp-btn pl-2 pr-1.5',
                  'text-sp-muted hover:bg-sp-hover hover:text-sp-text transition-colors',
                  'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
                )}
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </ShortcutTooltip>
            {/* sideOffset clears the floater's bottom edge so the menu never
                overlaps the strip. */}
            <ProtocolPicker
              onSelect={handleNewTab}
              sideOffset={10}
              trigger={
                <button
                  type="button"
                  aria-label="Choose request protocol"
                  className={cn(
                    'inline-flex h-7 items-center justify-center rounded-r-sp-btn px-1',
                    'border-l border-sp-line text-sp-muted',
                    'hover:bg-sp-hover hover:text-sp-text transition-colors',
                    'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
                  )}
                >
                  <ChevronDown className="size-3" aria-hidden="true" />
                </button>
              }
            />
          </div>
        </Floater>

        {isOverflowing && tabs.length > 1 && (
          <TabBarOverflowMenu
            tabs={tabs}
            activeTabId={activeTabId}
            onSelect={switchTab}
            nameOf={tabDisplayName}
          />
        )}
      </div>

      <AlertDialog
        open={pendingTab !== undefined}
        onOpenChange={(open) => {
          if (!open) setPendingCloseId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Close “{pendingTab ? tabDisplayName(pendingTab) : ''}”?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                {pendingTab?.isDirty && (
                  <p>This request has unsaved changes that will be lost if you close it.</p>
                )}
                {pendingIsLive && (
                  <p>This tab has a live connection — closing it will disconnect.</p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep open</AlertDialogCancel>
            {pendingTab?.isDirty &&
              (pendingTab.savedRequestId || !saveToCollectionBlockedReason(pendingTab)) && (
                <AlertDialogAction
                  onClick={(e) => {
                    // Bound tab: write back, then close only if it saved. Keep the
                    // dialog open on failure (preventDefault stops the action's
                    // auto-close) so the user can retry or choose another option;
                    // on success the tab is removed, which closes the dialog.
                    // Unbound: hand off to the save dialog and leave the tab open.
                    if (pendingTab.savedRequestId) {
                      e.preventDefault();
                      if (
                        saveTabBackToCollection(
                          pendingTab.request,
                          pendingTab.savedRequestId,
                          pendingTab
                        )
                      ) {
                        closeTab(pendingTab.id);
                      }
                    } else {
                      openSaveDialog(pendingTab.id);
                    }
                  }}
                >
                  {pendingTab.savedRequestId ? 'Save & close' : 'Save…'}
                </AlertDialogAction>
              )}
            <AlertDialogAction
              onClick={() => pendingTab && closeTab(pendingTab.id)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {pendingTab?.isDirty ? 'Discard' : 'Disconnect & close'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingBulkClose !== null}
        onOpenChange={(open) => {
          if (!open) setPendingBulkClose(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {bulkDirtyTabs.length > 0
                ? `Discard unsaved changes in ${bulkDirtyTabs.length} ${bulkDirtyTabs.length === 1 ? 'tab' : 'tabs'}?`
                : `Close ${bulkClosing.length} ${bulkClosing.length === 1 ? 'tab' : 'tabs'}?`}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                {bulkDirtyTabs.length > 0 && (
                  <>
                    <p>These requests have unsaved changes that will be lost if you close them:</p>
                    <ul className="mt-2 list-disc pl-5">
                      {bulkDirtyTabs.map((t) => (
                        <li key={t.id}>{tabDisplayName(t)}</li>
                      ))}
                    </ul>
                  </>
                )}
                {bulkLiveCount > 0 && (
                  <p className={cn(bulkDirtyTabs.length > 0 && 'mt-2')}>
                    {bulkLiveCount} live {bulkLiveCount === 1 ? 'connection' : 'connections'} will
                    be disconnected.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep open</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pendingBulkClose && runBulkClose(pendingBulkClose)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {bulkDirtyTabs.length > 0 ? 'Discard & close' : 'Disconnect & close'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Fallback dialog when used without onSaveToCollection prop
          (e.g. accessibility tests / standalone usage). */}
      {localSaveDialogTabId && (
        <SaveToCollectionDialog
          tabId={localSaveDialogTabId}
          open={true}
          onOpenChange={(o) => {
            if (!o) setLocalSaveDialogTabId(null);
          }}
        />
      )}
    </>
  );
}

/** Trailing key caps for a context-menu item (empty when not offered here). */
function MenuShortcut({ id }: { id: string }) {
  const hint = shortcutHint(id);
  return hint ? (
    <span aria-hidden="true" className="ml-auto pl-4 text-sp-11 text-sp-dim">
      {hint}
    </span>
  ) : null;
}

// Keep the previous symbol so existing import sites (Home + tests) compile
// without churn. New code should prefer `TabStrip`.
export const TabBar = TabStrip;
