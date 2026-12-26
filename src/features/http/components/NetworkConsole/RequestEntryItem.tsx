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
import { RequestChip } from '@/components/ui/spatial';
import { httpLikeStatus } from '@/lib/shared/console-format';
import { plural } from '@/lib/shared/plural';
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
 * What a row says after its chip. The path, since the host repeats from row to
 * row; gRPC and MCP lead with the method or tool name, then the server.
 */
function rowLabel(
  protocol: ConsoleEntry['protocol'],
  request: ConsoleEntry['request'],
  fullUrl: string
): { name?: string; target: string } {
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
      ? { name: method, target: `${host}/${service}` }
      : { name: request.method, target: host };
  }
  if (protocol === 'mcp') {
    // `tools/call:echo`: the tool is what tells rows apart, so it leads.
    const [operation = '', name] = request.method.split(/:(.*)/s);
    return { name: name || operation, target: host };
  }
  return { target: path };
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
  const { name, target: displayUrl } = rowLabel(entry.protocol, request, fullUrl);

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
            'group/entry flex h-7 items-center gap-2 rounded-sp-btn px-2 pointer-coarse:h-9 hover:bg-sp-hover transition-colors',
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
              'h-3.5 w-3.5 transition-opacity',
              !isCompareChecked &&
                'opacity-0 pointer-coarse:opacity-100 group-hover/entry:opacity-100 focus-visible:opacity-100'
            )}
          />
          <button
            type="button"
            onClick={onClick}
            aria-pressed={isSelected}
            aria-label={`${request.method} ${displayUrl}`}
            title={[`${request.method} ${fullUrl}`, entry.runLabel].filter(Boolean).join('\n')}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <RequestChip type={entry.protocol ?? 'http'} method={request.method} />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-sp-muted">
              {name && <span className="mr-2 text-sp-text">{name}</span>}
              {displayUrl}
            </span>
            {failedTests > 0 && (
              <span className="shrink-0 text-sp-11 text-danger">
                {plural(failedTests, 'test')} failed
              </span>
            )}
            {entry.pinned && (
              <Pin className="h-3 w-3 shrink-0 fill-current text-sp-muted" aria-label="Pinned" />
            )}
            <span className="shrink-0">
              <StatusText status={httpLikeStatus(entry.protocol, response.status)} />
            </span>
            <span
              className={cn(
                'min-w-11 shrink-0 text-right text-sp-11 tabular-nums',
                isSlow ? 'text-warning' : 'text-muted-foreground'
              )}
              title={isSlow ? 'Slower than one second' : undefined}
            >
              {formatDuration(response.time)}
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-0.5">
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
