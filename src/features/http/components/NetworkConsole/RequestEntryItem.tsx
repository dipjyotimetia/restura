'use client';

import { Pin, PinOff, X } from 'lucide-react';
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
import { httpLikeStatus } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import {
  type ConsoleEntry,
  entryToCurl,
  entryToHttpRequest,
  getConsoleEntryActions,
  useConsoleStore,
} from '@/store/useConsoleStore';
import { StatusText } from './EntryDetailParts';
import { openHttpDraft } from './openDraft';

interface RequestEntryItemProps {
  entry: ConsoleEntry;
  isSelected: boolean;
  onClick: () => void;
  isCompareChecked: boolean;
  /** Toggle this entry's membership in the compare set. */
  onToggleCompare: () => void;
}

/** Requests slower than this are marked. */
const SLOW_MS = 1000;

const formatDuration = (ms: number) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`);

/**
 * What a row leads with. HTTP shows the path, since the host repeats from row to
 * row. gRPC and MCP put a method name where the verb goes, so their second line
 * says which server it went to, and gRPC keeps the short method name: the full
 * `package.Service/Method` never fits the chip.
 */
function rowLabel(
  protocol: ConsoleEntry['protocol'],
  request: ConsoleEntry['request'],
  fullUrl: string
): { method: string; target: string } {
  let path = fullUrl;
  let host = fullUrl;
  try {
    const url = new URL(fullUrl);
    path = url.pathname + url.search;
    host = url.host || fullUrl;
  } catch {
    // Unresolved templates and bare `host:port` targets are shown as they are.
  }
  if (protocol === 'grpc') {
    const [service = '', method] = request.method.split('/');
    return method
      ? { method, target: `${host}/${service}` }
      : { method: request.method, target: host };
  }
  if (protocol === 'mcp') {
    // `tools/call:echo`: the tool is what tells rows apart, so it leads.
    const [operation = '', name] = request.method.split(/:(.*)/s);
    return name ? { method: name, target: host } : { method: operation, target: host };
  }
  return { method: request.method, target: path };
}

export default function RequestEntryItem({
  entry,
  isSelected,
  onClick,
  isCompareChecked,
  onToggleCompare,
}: RequestEntryItemProps) {
  const { request, response } = entry;
  const removeEntry = useConsoleStore((s) => s.removeEntry);
  const togglePin = useConsoleStore((s) => s.togglePin);

  const isSlow = response.time >= SLOW_MS;
  const failedTests = entry.tests?.filter((t) => !t.passed).length ?? 0;
  const actions = getConsoleEntryActions(entry);
  const canOpenHttpDraft = actions.openNativeDraft && entry.nativeDraft?.kind === 'http';

  // Prefer the URL as sent; older entries only have the typed, possibly templated one.
  const fullUrl = entry.resolvedUrl ?? request.url;
  const { method: displayMethod, target: displayUrl } = rowLabel(entry.protocol, request, fullUrl);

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

  const handleOpenCopy = (target: 'new-tab' | 'current-tab') => {
    const draft = entryToHttpRequest(entry);
    if (draft) openHttpDraft(draft, target);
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
          <Checkbox
            checked={isCompareChecked}
            onCheckedChange={onToggleCompare}
            aria-label="Select for compare"
            title="Select for compare"
            className={cn(
              'mt-0.5 h-3.5 w-3.5 transition-opacity',
              !isCompareChecked &&
                'opacity-0 pointer-coarse:opacity-100 group-hover/entry:opacity-100 focus-visible:opacity-100'
            )}
          />
          <button
            type="button"
            onClick={onClick}
            aria-pressed={isSelected}
            aria-label={`${request.method} ${displayUrl}`}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center gap-2 mb-1">
              {/* gRPC "methods" are full service paths — truncate rather than
                  push the status and protocol out of the row. */}
              <MethodChip
                method={displayMethod}
                size="sm"
                title={request.method}
                className="min-w-0 shrink"
              />
              <StatusText status={httpLikeStatus(entry.protocol, response.status)} />
              {entry.protocol && entry.protocol !== 'http' && (
                <ProtoChip protocol={entry.protocol} className="shrink-0" />
              )}
              {failedTests > 0 && (
                <span className="shrink-0 text-sp-11 text-danger">
                  {failedTests} {failedTests === 1 ? 'test' : 'tests'} failed
                </span>
              )}
              {entry.pinned && (
                <Pin className="h-3 w-3 shrink-0 fill-current text-sp-muted" aria-label="Pinned" />
              )}
              <span
                className={cn(
                  'ml-auto shrink-0 text-sp-11 tabular-nums',
                  isSlow ? 'text-warning' : 'text-muted-foreground'
                )}
                title={isSlow ? 'Slower than one second' : undefined}
              >
                {formatDuration(response.time)}
              </span>
            </div>
            <div className="text-xs text-sp-muted truncate font-mono" title={fullUrl}>
              {displayUrl}
            </div>
            {entry.runLabel && (
              <div className="truncate text-sp-11 text-sp-dim">{entry.runLabel}</div>
            )}
          </button>
          <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
            <button
              type="button"
              onClick={() => togglePin(entry.id)}
              className="opacity-0 pointer-coarse:opacity-100 group-hover/entry:opacity-100 p-0.5 rounded-sp-chip text-muted-foreground hover:text-foreground transition-opacity focus-visible:opacity-100"
              aria-label={entry.pinned ? 'Unpin request' : 'Pin request'}
              title={entry.pinned ? 'Unpin' : 'Pin: clearing keeps it'}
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
              aria-label="Remove request"
              title="Remove"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        {canOpenHttpDraft && (
          <ContextMenuItem onClick={() => handleOpenCopy('new-tab')}>
            Open copy in new tab
          </ContextMenuItem>
        )}
        {canOpenHttpDraft && (
          <ContextMenuItem onClick={() => handleOpenCopy('current-tab')}>
            Load copy into current tab
          </ContextMenuItem>
        )}
        {actions.copyCode && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={handleCopyCurl}>Copy as cURL</ContextMenuItem>
          </>
        )}
        <ContextMenuItem onClick={handleCopyUrl}>Copy URL</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={onToggleCompare}>
          {isCompareChecked ? 'Unselect for compare' : 'Select for compare'}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => togglePin(entry.id)}>
          {entry.pinned ? 'Unpin request' : 'Pin request'}
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => removeEntry(entry.id)}
          className="text-danger focus:text-danger"
        >
          Remove request
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
