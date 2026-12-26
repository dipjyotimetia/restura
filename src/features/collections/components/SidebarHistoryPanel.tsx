import { Star, X } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { protocolLabel, RequestChip, requestChipProps } from '@/components/ui/spatial';
import { TabsContent } from '@/components/ui/tabs';
import { getStatusTextColor, httpLikeStatus } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import type { HistoryItem } from '@/types';
import {
  groupHistory,
  HISTORY_METHODS,
  type HistoryFilter,
  historySessionSummary,
  historyTarget,
  historyTime,
  splitTarget,
} from '../lib/sidebarSearch';
import { SidebarEmptyState } from './SidebarEmptyState';

const isMethod = (filter: HistoryFilter) => (HISTORY_METHODS as readonly string[]).includes(filter);

interface SidebarHistoryPanelProps {
  filteredHistory: HistoryItem[];
  favorites: string[];
  hasMoreHistory: boolean;
  filter: HistoryFilter;
  /** The filters that would show something. */
  presentFilters: readonly HistoryFilter[];
  searchQuery: string;
  totalHistoryCount: number;
  onLoadHistoryItem: (itemId: string) => void;
  onLoadMore: () => void;
  onFilterChange: (filter: HistoryFilter) => void;
  onToggleFavorite: (itemId: string) => void;
  onRemoveHistoryItem?: (itemId: string) => void;
  onClearHistory?: () => void;
}

export function SidebarHistoryPanel({
  filteredHistory,
  favorites,
  hasMoreHistory,
  filter,
  presentFilters,
  searchQuery,
  totalHistoryCount,
  onLoadHistoryItem,
  onLoadMore,
  onFilterChange,
  onToggleFavorite,
  onRemoveHistoryItem,
  onClearHistory,
}: SidebarHistoryPanelProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const narrowed = searchQuery !== '' || filter !== 'all';
  // One kind of request needs no filter, unless a link or an earlier choice set one.
  const chips: HistoryFilter[] =
    presentFilters.length > 1 || filter !== 'all'
      ? ['all', ...new Set([...presentFilters, ...(filter === 'all' ? [] : [filter])])]
      : [];
  return (
    <TabsContent value="history" className="flex-1 overflow-auto px-1 pt-2 pb-1 mt-0">
      {totalHistoryCount > 0 && (
        <div className="mb-2 flex items-start gap-1">
          <fieldset aria-label="Filter history" className="flex min-w-0 flex-1 flex-wrap gap-0.5">
            {chips.map((chip) => (
              <Button
                key={chip}
                variant="ghost"
                size="sm"
                aria-pressed={filter === chip}
                className="h-6 px-1.5 text-sp-11 text-sp-muted aria-pressed:bg-sp-active aria-pressed:text-sp-text"
                onClick={() => onFilterChange(chip)}
              >
                {chip === 'all' ? 'All' : isMethod(chip) ? chip : protocolLabel(chip)}
              </Button>
            ))}
          </fieldset>
          {onClearHistory && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 px-1.5 text-sp-11 text-sp-muted"
              onClick={() => setConfirmClear(true)}
            >
              Clear history
            </Button>
          )}
        </div>
      )}
      {onClearHistory && (
        <ConfirmDialog
          open={confirmClear}
          onOpenChange={setConfirmClear}
          title="Clear history?"
          description={`${totalHistoryCount} ${
            totalHistoryCount === 1 ? 'request is' : 'requests are'
          } deleted, favorites included. You can't undo this.`}
          confirmText="Clear history"
          onConfirm={() => {
            onClearHistory();
            setConfirmClear(false);
          }}
          variant="destructive"
        />
      )}

      {filteredHistory.length === 0 ? (
        <SidebarEmptyState title={narrowed ? 'No matching requests' : 'No history yet'} />
      ) : (
        groupHistory(filteredHistory).map((group) => (
          <section key={group.bucket} aria-label={group.bucket} className="mb-2">
            <h3 className="px-1.5 pb-1 text-sp-11 font-medium text-sp-dim">{group.bucket}</h3>
            {group.items.map((item) => (
              <HistoryRow
                key={item.id}
                item={item}
                time={historyTime(item.timestamp, group.bucket)}
                isFavorite={favorites.includes(item.id)}
                onLoad={() => onLoadHistoryItem(item.id)}
                onToggleFavorite={() => onToggleFavorite(item.id)}
                onRemove={onRemoveHistoryItem && (() => onRemoveHistoryItem(item.id))}
              />
            ))}
          </section>
        ))
      )}
      {hasMoreHistory && !narrowed && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 w-full text-sp-muted"
          onClick={onLoadMore}
        >
          Show more
        </Button>
      )}
    </TabsContent>
  );
}

function HistoryRow({
  item,
  time,
  isFavorite,
  onLoad,
  onToggleFavorite,
  onRemove,
}: {
  item: HistoryItem;
  time: string;
  isFavorite: boolean;
  onLoad: () => void;
  onToggleFavorite: () => void;
  onRemove: (() => void) | undefined;
}) {
  const { request, response } = item;
  const target = historyTarget(item);
  const { host, path } = splitTarget(target);
  const status = response && httpLikeStatus(request.type, response.status);
  return (
    <div className="group relative flex h-7 pointer-coarse:h-9 items-center gap-1.5 rounded-sp-btn px-1.5 transition-colors hover:bg-sp-hover focus-within:bg-sp-hover">
      {/* Full-row button underneath the content, so the row is
          keyboard-reachable without nesting the favorite button
          inside another button. */}
      <button
        type="button"
        onClick={onLoad}
        aria-label={`Open ${
          request.type === 'http' ? request.method : protocolLabel(request.type)
        } ${target}`}
        title={[target, new Date(item.timestamp).toLocaleString(), historySessionSummary(item)]
          .filter(Boolean)
          .join('\n')}
        className="absolute inset-0 rounded-sp-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      />
      <div className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-1.5">
        <RequestChip {...requestChipProps(request)} />
        <span
          className={cn(
            'min-w-5 shrink-0 font-mono text-sp-11 font-semibold',
            status !== undefined && getStatusTextColor(status)
          )}
        >
          {status === 0 ? 'Failed' : status}
        </span>
        {/* The path tells rows of one server apart, so the host gets only the room it leaves. */}
        <span className="flex min-w-0 flex-1 gap-1.5 font-mono text-xs text-foreground">
          {path && <span className="min-w-0 truncate">{path}</span>}
          <span className={cn('min-w-0 truncate', path && 'shrink-[1000] text-sp-muted')}>
            {host}
          </span>
        </span>
        {isFavorite && (
          <Star className="size-3 shrink-0 fill-warning text-warning group-hover:invisible group-has-focus-visible:invisible pointer-coarse:hidden" />
        )}
      </div>
      {/* The actions take the place of the time, so nothing moves on hover. On touch both show. */}
      <div className="pointer-events-none relative flex min-w-12 shrink-0 items-center justify-end">
        <span className="text-sp-11 text-sp-dim tabular-nums pointer-fine:group-hover:invisible pointer-fine:group-has-focus-visible:invisible">
          {time}
        </span>
        <div className="absolute right-0 flex opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 pointer-coarse:static pointer-coarse:opacity-100">
          <Button
            variant="ghost"
            size="icon"
            className="pointer-events-auto size-6"
            onClick={onToggleFavorite}
            aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          >
            <Star
              className={cn('size-3.5', isFavorite ? 'fill-warning text-warning' : 'text-sp-dim')}
            />
          </Button>
          {onRemove && (
            <Button
              variant="ghost"
              size="icon"
              className="pointer-events-auto size-6"
              onClick={onRemove}
              aria-label="Remove from history"
            >
              <X className="size-3.5 text-sp-dim" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
