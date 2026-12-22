'use client';

import {
  Copy,
  ExternalLink,
  GitCompare,
  Pin,
  PinOff,
  RotateCw,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { Checkbox } from '@/components/ui/checkbox';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { MethodChip, ProtoChip } from '@/components/ui/spatial';
import {
  formatBytes,
  formatRelativeTime,
  getStatusTextColor,
  httpLikeStatus,
} from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import {
  type ConsoleEntry,
  entryToCurl,
  entryToHttpRequest,
  getConsoleEntryActions,
  useConsoleStore,
} from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';

interface RequestEntryItemProps {
  entry: ConsoleEntry;
  isSelected: boolean;
  onClick: () => void;
  /** When true, render a compare-mode checkbox at the left edge of the row. */
  isCompareChecked?: boolean;
  /** Toggle this entry's membership in the compare set. */
  onToggleCompare?: () => void;
  /** When non-null, "Compare with selected" appears in the context menu. */
  onPinForCompare?: () => void;
  /** Slowest response time in the current list — scales the waterfall bar. */
  maxTime?: number;
  /** Requests slower than this (ms) get a "slow" marker. */
  slowThresholdMs?: number;
}

const formatDuration = (ms: number) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`);

export default function RequestEntryItem({
  entry,
  isSelected,
  onClick,
  isCompareChecked,
  onToggleCompare,
  onPinForCompare,
  maxTime,
  slowThresholdMs = 1000,
}: RequestEntryItemProps) {
  const { request, response, timestamp } = entry;
  const displayStatus = httpLikeStatus(entry.protocol, response.status);
  const statusColor = getStatusTextColor(displayStatus);
  const removeEntry = useConsoleStore((s) => s.removeEntry);
  const togglePin = useConsoleStore((s) => s.togglePin);
  const openTab = useRequestStore((s) => s.openTab);

  const isSlow = response.time >= slowThresholdMs;
  const barPct = maxTime && maxTime > 0 ? Math.max(2, (response.time / maxTime) * 100) : 0;
  const passedTests = entry.tests?.filter((t) => t.passed).length ?? 0;
  const totalTests = entry.tests?.length ?? 0;
  const updateRequest = useRequestStore((s) => s.updateRequest);
  const actions = getConsoleEntryActions(entry);
  const canOpenHttpDraft = actions.openNativeDraft && entry.nativeDraft?.kind === 'http';

  // Extract pathname from URL for display — prefer the resolved URL (falls
  // back to the raw, possibly templated `request.url` for older entries).
  const fullUrl = entry.resolvedUrl ?? request.url;
  let displayUrl = fullUrl;
  try {
    const url = new URL(fullUrl);
    displayUrl = url.pathname + url.search;
    if (displayUrl.length > 40) {
      displayUrl = `${displayUrl.substring(0, 37)}...`;
    }
  } catch {
    if (displayUrl.length > 40) {
      displayUrl = `${displayUrl.substring(0, 37)}...`;
    }
  }

  const handleCopyCurl = async () => {
    try {
      await navigator.clipboard.writeText(entryToCurl(entry));
      toast.success('Copied as cURL');
    } catch {
      toast.error('Failed to copy');
    }
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      toast.success('URL copied');
    } catch {
      toast.error('Failed to copy');
    }
  };

  const handleOpenSafeDraftInNewTab = () => {
    const req = entryToHttpRequest(entry);
    if (!req) return;
    openTab(req, { switchTo: true });
    toast.success('Opened safe HTTP draft.');
  };

  const handleOpenSafeDraftInActiveTab = () => {
    // Only safe for HTTP tabs — other protocols have different request shapes.
    // Read at click time: subscribing to the active tab would re-render every
    // console row (up to 100) on each keystroke in the request editor.
    const { tabs, activeTabId } = useRequestStore.getState();
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (activeTab?.request.type !== 'http') {
      handleOpenSafeDraftInNewTab();
      return;
    }
    const req = entryToHttpRequest(entry);
    if (!req) return;
    updateRequest({
      method: req.method,
      url: req.url,
      headers: req.headers,
      params: req.params,
      body: req.body,
      auth: req.auth,
    });
    toast.success('Opened safe HTTP draft.');
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            'group/entry flex items-start gap-2 rounded-sp-btn px-2 py-2 hover:bg-sp-hover transition-colors',
            entry.pinned && 'bg-sp-surface',
            isSelected && 'bg-sp-active hover:bg-sp-active'
          )}
        >
          {onToggleCompare && (
            <Checkbox
              checked={isCompareChecked ?? false}
              onCheckedChange={onToggleCompare}
              aria-label="Select for compare"
              className="mt-0.5 h-3.5 w-3.5"
            />
          )}
          <button
            type="button"
            onClick={onClick}
            aria-pressed={isSelected}
            aria-label={`${request.method} ${displayUrl}`}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center gap-2 mb-1">
              {/* gRPC "methods" are full service paths — truncate rather than
                  push the status and protocol badges out of the row. */}
              <MethodChip
                method={request.method}
                size="sm"
                title={request.method}
                className="min-w-0 shrink"
              />
              <span className={cn('shrink-0 text-xs font-medium tabular-nums', statusColor)}>
                {displayStatus || 'ERR'}
              </span>
              {entry.protocol && entry.protocol !== 'http' && (
                <ProtoChip protocol={entry.protocol} className="shrink-0" />
              )}
              {isSlow && (
                <span title={`Slow (≥${slowThresholdMs}ms)`}>
                  <Zap className="h-3 w-3 text-warning" aria-hidden="true" />
                </span>
              )}
              {entry.pinned && (
                <Pin className="h-3 w-3 text-primary fill-primary" aria-hidden="true" />
              )}
              <span className="ml-auto text-sp-11 text-muted-foreground group-hover/entry:hidden">
                {formatRelativeTime(timestamp)}
              </span>
            </div>
            <div className="text-xs text-sp-muted truncate font-mono">{displayUrl}</div>
            {/* Waterfall bar — duration relative to the slowest entry in view. */}
            {barPct > 0 && (
              <div className="mt-1 h-1 rounded-full bg-sp-line overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full',
                    // Same neutral/accent bar as the response waterfall; amber
                    // only once the request crosses the slow threshold.
                    isSlow ? 'bg-warning' : 'bg-sp-accent'
                  )}
                  style={{ width: `${barPct}%` }}
                />
              </div>
            )}
            <div className="flex items-center gap-3 mt-1 text-sp-11 text-muted-foreground">
              <span className={cn(isSlow && 'text-warning')}>{formatDuration(response.time)}</span>
              {entry.requestSize != null && (
                <span title="Request size">↑ {formatBytes(entry.requestSize)}</span>
              )}
              <span title="Response size">↓ {formatBytes(response.size)}</span>
              {totalTests > 0 && (
                <span
                  className={cn(
                    'font-mono tabular-nums',
                    passedTests === totalTests ? 'text-success' : 'text-danger'
                  )}
                  title="Test assertions"
                >
                  {passedTests}/{totalTests} ✓
                </span>
              )}
              {entry.runLabel && (
                <span
                  className="ml-auto truncate max-w-[90px] text-sp-accent"
                  title={`Run: ${entry.runLabel}`}
                >
                  ⚡ {entry.runLabel}
                </span>
              )}
            </div>
          </button>
          <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
            <button
              type="button"
              onClick={() => togglePin(entry.id)}
              className="opacity-0 pointer-coarse:opacity-100 group-hover/entry:opacity-100 p-0.5 rounded-sp-chip text-muted-foreground hover:text-foreground transition-opacity focus-visible:opacity-100"
              aria-label={entry.pinned ? 'Unpin entry' : 'Pin entry'}
              title={entry.pinned ? 'Unpin' : 'Pin (keeps across clears)'}
            >
              {entry.pinned ? (
                <PinOff className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Pin className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => removeEntry(entry.id)}
              className="opacity-0 pointer-coarse:opacity-100 group-hover/entry:opacity-100 p-0.5 rounded-sp-chip text-muted-foreground hover:text-danger transition-opacity focus-visible:opacity-100"
              aria-label="Remove entry"
              title="Remove"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        {canOpenHttpDraft && (
          <ContextMenuItem onClick={handleOpenSafeDraftInActiveTab}>
            <RotateCw className="h-3.5 w-3.5 mr-2" />
            Open safe HTTP draft
          </ContextMenuItem>
        )}
        {canOpenHttpDraft && (
          <ContextMenuItem onClick={handleOpenSafeDraftInNewTab}>
            <ExternalLink className="h-3.5 w-3.5 mr-2" />
            Open safe HTTP draft in new tab
          </ContextMenuItem>
        )}
        {actions.copyCode && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={handleCopyCurl}>
              <Copy className="h-3.5 w-3.5 mr-2" />
              Copy as cURL
            </ContextMenuItem>
          </>
        )}
        <ContextMenuItem onClick={handleCopyUrl}>
          <Copy className="h-3.5 w-3.5 mr-2" />
          Copy URL
        </ContextMenuItem>
        {onPinForCompare && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={onPinForCompare}>
              <GitCompare className="h-3.5 w-3.5 mr-2" />
              {isCompareChecked ? 'Unselect for compare' : 'Select for compare'}
            </ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => togglePin(entry.id)}>
          {entry.pinned ? (
            <>
              <PinOff className="h-3.5 w-3.5 mr-2" />
              Unpin entry
            </>
          ) : (
            <>
              <Pin className="h-3.5 w-3.5 mr-2" />
              Pin entry
            </>
          )}
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => removeEntry(entry.id)}
          className="text-danger focus:text-danger"
        >
          <Trash2 className="h-3.5 w-3.5 mr-2" />
          Remove entry
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
