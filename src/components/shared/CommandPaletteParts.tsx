import {
  Bug,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Cookie,
  Download,
  FlaskConical,
  Keyboard,
  type LucideIcon,
  Maximize2,
  Minimize2,
  Server,
  Sparkles,
  Wifi,
} from 'lucide-react';
import { memo } from 'react';
import { Kbd, MethodChip, ProtoChip } from '@/components/ui/spatial';
import { openCollectionItem } from '@/features/collections/lib/openCollectionItem';
import { openHistoryEntry } from '@/features/collections/lib/openHistoryEntry';
import { historyTarget } from '@/features/collections/lib/sidebarSearch';
import { collapseAllTree, expandAllTree } from '@/features/collections/lib/treeEvents';
import { openCookieManager } from '@/features/http/lib/openCookieManager';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isElectron, openExternalUrl } from '@/lib/shared/platform';
import { shortcutHint } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { DEFAULT_REQUEST_NAMES } from '@/store/useRequestStore';
import type {
  Collection,
  CollectionItem,
  CollectionRequest,
  HistoryItem,
  RequestTab,
  UiDensity,
} from '@/types';
import { sourceUrlOf } from './lib/openAs';
import { tabDisplayName } from './TabBar';
import { DESKTOP_RELEASES_URL } from './WebNativeDownloadBanner';

/** Row model, grouping and rendering for the command palette. */

export type ItemKind = 'request' | 'new' | 'action' | 'setting' | 'environment';

export interface PaletteItem {
  id: string;
  kind: ItemKind;
  name: string;
  path?: string;
  /** Searched but not shown ("switch environment" on an environment's name). */
  keywords?: string;
  /** When kind === 'request' and the request is HTTP */
  method?: string;
  /** When kind === 'new', or kind === 'request' for non-HTTP protocols */
  proto?: string;
  /** When kind === 'action' | 'setting' */
  icon?: LucideIcon;
  /** When kind === 'request' — flagged as recent */
  recent?: boolean;
  /** When kind === 'environment' — currently-active marker. */
  activeMarker?: boolean;
  shortcut?: string;
  group: 'Open tabs' | 'Recent' | 'Requests' | 'Actions' | 'New' | 'Environments' | 'Settings';
  /**
   * Leave the palette mounted after selecting — for actions that open their
   * own confirm dialog, which lives in (and unmounts with) the palette.
   */
  keepOpen?: boolean;
  /**
   * Listed but not runnable here (e.g. "Desktop only", or a setting the
   * current window overrides) — shown dimmed with this reason; selecting it
   * is a no-op.
   */
  disabledReason?: string;
  onSelect: () => void;
}

export const GROUP_ORDER: ReadonlyArray<PaletteItem['group']> = [
  'Recent',
  'Open tabs',
  'Requests',
  'Actions',
  'New',
  'Environments',
  'Settings',
];

/**
 * Rows drawn per group. A workspace can hold thousands of requests; nobody
 * scrolls through them here, and drawing them all froze the window.
 */
export const GROUP_ROW_LIMIT = 50;

export interface PaletteGroup {
  group: PaletteItem['group'];
  items: PaletteItem[];
  /** Position of the first row in `shown`, for keyboard selection. */
  start: number;
  /** Matches left out by GROUP_ROW_LIMIT. */
  hidden: number;
}

/** Group matches in display order; `shown` is every drawn row, top to bottom. */
export function groupItems(matches: readonly PaletteItem[]): {
  groups: PaletteGroup[];
  shown: PaletteItem[];
} {
  const byGroup = new Map<PaletteItem['group'], PaletteItem[]>();
  for (const item of matches) {
    const list = byGroup.get(item.group);
    if (list) list.push(item);
    else byGroup.set(item.group, [item]);
  }
  const groups: PaletteGroup[] = [];
  const shown: PaletteItem[] = [];
  for (const group of GROUP_ORDER) {
    const all = byGroup.get(group);
    if (!all) continue;
    const items = all.slice(0, GROUP_ROW_LIMIT);
    groups.push({ group, items, start: shown.length, hidden: all.length - items.length });
    shown.push(...items);
  }
  return { groups, shown };
}

export const LISTBOX_ID = 'command-palette-listbox';

/**
 * App-shell actions (AI chat, AI Lab, bug report, desktop download). AI
 * surfaces run in the desktop app; on web they stay listed (disabled) so the
 * palette says where they went instead of hiding them.
 */
export function shellActionItems({
  onToggleAi,
  onOpenBugReport,
}: {
  onToggleAi?: (() => void) | undefined;
  onOpenBugReport?: (() => void) | undefined;
}): PaletteItem[] {
  const desktopOnly = (capability: 'ai.basic' | 'aiLab.basic') =>
    hasCapability(capability) ? {} : { disabledReason: 'Desktop only' };
  const items: PaletteItem[] = [
    {
      id: 'manage-cookies',
      kind: 'action',
      group: 'Actions',
      name: 'Manage cookies',
      keywords: 'cookie jar session',
      icon: Cookie,
      onSelect: openCookieManager,
    },
    {
      id: 'toggle-ai',
      kind: 'action',
      group: 'Actions',
      name: 'Toggle AI chat',
      icon: Sparkles,
      ...desktopOnly('ai.basic'),
      onSelect: () => onToggleAi?.(),
    },
    {
      id: 'open-ai-lab',
      kind: 'action',
      group: 'Actions',
      name: 'Open AI Lab',
      icon: FlaskConical,
      ...desktopOnly('aiLab.basic'),
      onSelect: () => {
        window.location.hash = '#/ai-lab';
      },
    },
  ];
  if (onOpenBugReport) {
    items.push({
      id: 'report-bug',
      kind: 'action',
      group: 'Actions',
      name: 'Report a bug',
      icon: Bug,
      onSelect: onOpenBugReport,
    });
  }
  if (!isElectron()) {
    // Permanent route to the download once the web banner is dismissed.
    items.push({
      id: 'get-desktop-app',
      kind: 'action',
      group: 'Actions',
      name: 'Get the desktop app',
      icon: Download,
      onSelect: () => void openExternalUrl(DESKTOP_RELEASES_URL),
    });
  }
  return items;
}
export const optionId = (itemId: string) => `cmd-option-${itemId}`;

/** Shortcut label for a palette row, from the shared registry for this platform. */
export function hint(id: string): string | undefined {
  return shortcutHint(id);
}

interface PaletteRowProps {
  item: PaletteItem;
  index: number;
  active: boolean;
  onHighlight: (index: number) => void;
  onRun: (item: PaletteItem) => void;
}

const PROTO_ICON: Record<string, LucideIcon> = {
  WS: Wifi,
  SOCKETIO: Wifi,
  GRPC: Server,
  MCP: Server,
  SSE: Wifi,
  HTTP: Code2,
  GQL: Code2,
};

/** Memoized: moving the highlight redraws two rows, not the whole list. */
export const PaletteRow = memo(function PaletteRow({
  item,
  index,
  active,
  onHighlight,
  onRun,
}: PaletteRowProps) {
  const Icon =
    item.icon ?? (item.kind === 'new' && item.proto ? PROTO_ICON[item.proto] : undefined);

  return (
    <div
      id={optionId(item.id)}
      role="option"
      aria-selected={active}
      {...(item.disabledReason && { 'aria-disabled': true })}
      tabIndex={-1}
      data-cmd-index={index}
      onMouseEnter={() => onHighlight(index)}
      onClick={() => onRun(item)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onRun(item);
        }
      }}
      className={cn(
        'relative flex items-center gap-3 mx-2 px-3 py-2 rounded-sp-btn',
        item.disabledReason ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
        'text-sp-13 text-sp-text',
        active ? 'bg-sp-active' : 'hover:bg-sp-hover'
      )}
      style={active ? { boxShadow: 'inset 2px 0 0 0 var(--sp-accent)' } : undefined}
    >
      {/* Leading visual */}
      <div className="shrink-0 inline-flex items-center justify-center">
        {/* proto exists only on 'request' (non-HTTP) and 'new' items; method
            only on HTTP 'request' items — so a flat chain covers all kinds. */}
        {item.proto ? (
          <ProtoChip protocol={item.proto} size="sm" />
        ) : item.method ? (
          <MethodChip method={item.method} size="sm" />
        ) : Icon ? (
          <Icon size={15} className="text-sp-muted" />
        ) : null}
      </div>

      {/* Name + path */}
      <div className="flex-1 min-w-0 flex items-baseline gap-2">
        <span className="truncate whitespace-nowrap text-sp-text font-medium">{item.name}</span>
        {item.path && (
          <span className="truncate text-sp-dim text-sp-11 font-mono">{item.path}</span>
        )}
      </div>

      {/* Trailing */}
      <div className="shrink-0 inline-flex items-center gap-2">
        {item.disabledReason && (
          <span className="text-sp-11 text-sp-dim whitespace-nowrap">{item.disabledReason}</span>
        )}
        {item.activeMarker && <Check size={13} className="text-sp-accent" />}
        {item.recent && (
          <span
            className="font-mono rounded-sp-chip px-1.5 py-0.5"
            style={{
              fontSize: 9,
              fontWeight: 700,
              letterSpacing: '0.06em',
              background: 'var(--sp-accent-glow-15)',
              color: 'var(--sp-accent)',
            }}
          >
            RECENT
          </span>
        )}
        {item.shortcut && <Kbd size="xs">{item.shortcut}</Kbd>}
        {item.kind === 'action' && !item.shortcut && active && (
          <Keyboard size={12} className="text-sp-dim" />
        )}
      </div>
    </div>
  );
});

export function chipForRequest(req: {
  type: CollectionRequest['type'];
  method?: unknown;
  body?: unknown;
}): {
  method?: string;
  proto?: string;
} {
  // An HTTP request with a GraphQL body reads as GraphQL (as in the sidebar).
  if (req.type === 'http' && (req.body as { type?: unknown } | undefined)?.type === 'graphql') {
    return { proto: 'graphql' };
  }
  if (req.type === 'http' && typeof req.method === 'string') {
    return { method: req.method };
  }
  return { proto: req.type };
}

/** One row per saved request, with the folder path it sits in. */
export function collectionRequestItems(
  collections: readonly Collection[],
  recentRequestIds: ReadonlySet<string>
): PaletteItem[] {
  const out: PaletteItem[] = [];
  const walk = (items: readonly CollectionItem[] | undefined, path: string) => {
    for (const item of items ?? []) {
      if (item.type === 'folder') {
        walk(item.items, `${path} / ${item.name}`);
      } else if (item.type === 'request' && item.request) {
        out.push({
          id: `req-${item.id}`,
          kind: 'request',
          group: 'Requests',
          name: item.name,
          path,
          ...chipForRequest(item.request),
          recent: recentRequestIds.has(item.id),
          onSelect: () => openCollectionItem(item),
        });
      }
    }
  };
  for (const collection of collections) walk(collection.items, collection.name);
  return out;
}

const RECENT_LIMIT = 5;

/**
 * Quick reopen of the last few executed requests. Distinct from the RECENT badge
 * in Requests: these come straight from history and open the exact request that
 * ran (even if not saved to a collection). A request that was never named shows
 * its URL instead of "New Request".
 */
export function recentItems(history: readonly HistoryItem[]): PaletteItem[] {
  const seen = new Set<string>();
  const items: PaletteItem[] = [];
  for (const entry of history) {
    const { request } = entry;
    if (seen.has(request.id)) continue;
    seen.add(request.id);
    const chip = chipForRequest(request);
    const target = historyTarget(entry);
    const named = request.name && !DEFAULT_REQUEST_NAMES.has(request.name);
    items.push({
      id: `recent-${entry.id}`,
      kind: 'request',
      group: 'Recent',
      name: (named ? request.name : target) || chip.method || request.type.toUpperCase(),
      ...(named && target ? { path: target } : {}),
      ...chip,
      onSelect: () => void openHistoryEntry(entry),
    });
    if (items.length >= RECENT_LIMIT) break;
  }
  return items;
}

/** Every open tab except the active one, so unsaved scratch tabs are reachable from ⌘K. */
export function openTabItems(
  tabs: readonly RequestTab[],
  activeTabId: string | undefined,
  switchTab: (id: string) => void
): PaletteItem[] {
  return tabs
    .filter((tab) => tab.id !== activeTabId)
    .map((tab) => {
      // Connection-mode tabs keep their URL in their own store (WebSocket,
      // Socket.IO); tab.request only holds the HTTP placeholder.
      const url = sourceUrlOf(tab)?.trim() ?? '';
      const path = [tab.isDirty ? 'unsaved' : '', url].filter(Boolean).join(' · ');
      return {
        id: `tab-${tab.id}`,
        kind: 'request',
        group: 'Open tabs',
        name: tabDisplayName(tab),
        ...(path && { path }),
        ...(tab.modeOverride ? { proto: tab.modeOverride } : chipForRequest(tab.request)),
        onSelect: () => switchTab(tab.id),
      };
    });
}

/** Collapse / expand every folder in the sidebar tree. */
export function treeActionItems(): PaletteItem[] {
  return [
    {
      id: 'tree-collapse-all',
      kind: 'action',
      group: 'Actions',
      name: 'Collapse all folders',
      icon: ChevronsDownUp,
      onSelect: collapseAllTree,
    },
    {
      id: 'tree-expand-all',
      kind: 'action',
      group: 'Actions',
      name: 'Expand all folders',
      icon: ChevronsUpDown,
      onSelect: expandAllTree,
    },
  ];
}

/** Settings row that flips UI density (Settings → Appearance holds the same switch). */
export function densityToggleItem(
  density: UiDensity | undefined,
  update: (patch: { density: UiDensity }) => void
): PaletteItem {
  const compact = density === 'compact';
  return {
    id: 'toggle-density',
    kind: 'setting',
    group: 'Settings',
    name: compact ? 'Switch to comfortable density' : 'Switch to compact density',
    icon: compact ? Maximize2 : Minimize2,
    onSelect: () => update({ density: compact ? 'comfortable' : 'compact' }),
  };
}
