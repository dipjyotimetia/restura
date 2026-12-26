import { Star, X } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Stagger, StaggerItem } from '@/components/ui/motion';
import { protocolLabel, RequestChip } from '@/components/ui/spatial';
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
  staggerInitial: false | 'hidden';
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
  staggerInitial,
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
            <Stagger className="flex flex-col gap-0.5" initial={staggerInitial}>
              {group.items.map((item) => (
                <StaggerItem
                  key={item.id}
                  className="group relative px-1.5 py-1.5 rounded-sp-btn hover:bg-sp-hover transition-colors focus-within:bg-sp-hover"
                >
                  {/* Full-row button underneath the content, so the row is
                      keyboard-reachable without nesting the favorite button
                      inside another button. */}
                  <button
                    type="button"
                    onClick={() => onLoadHistoryItem(item.id)}
                    aria-label={`Open ${
                      item.request.type === 'http'
                        ? item.request.method
                        : protocolLabel(item.request.type)
                    } ${historyTarget(item)}`}
                    title={[historyTarget(item), historySessionSummary(item)]
                      .filter(Boolean)
                      .join('\n')}
                    className="absolute inset-0 rounded-sp-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
                  />
                  <div className="pointer-events-none relative flex items-center gap-1.5 mb-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="pointer-events-auto h-6 w-6"
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleFavorite(item.id);
                      }}
                      aria-label={
                        favorites.includes(item.id) ? 'Remove from favorites' : 'Add to favorites'
                      }
                    >
                      <Star
                        className={cn(
                          'h-3.5 w-3.5',
                          favorites.includes(item.id) ? 'text-warning fill-warning' : 'text-sp-dim'
                        )}
                      />
                    </Button>
                    <RequestChip
                      type={item.request.type}
                      method={item.request.type === 'http' ? item.request.method : undefined}
                    />
                    {item.response && (
                      <HistoryStatus
                        status={httpLikeStatus(item.request.type, item.response.status)}
                      />
                    )}
                    {onRemoveHistoryItem && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="pointer-events-auto ml-auto h-6 w-6 opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100"
                        onClick={(event) => {
                          event.stopPropagation();
                          onRemoveHistoryItem(item.id);
                        }}
                        aria-label="Remove from history"
                      >
                        <X className="h-3.5 w-3.5 text-sp-dim" />
                      </Button>
                    )}
                  </div>
                  {/* Two lines: requests to one endpoint differ at the end, in the query. */}
                  <p className="pointer-events-none relative text-xs font-mono line-clamp-2 break-all pl-6 mb-1 text-foreground">
                    {historyTarget(item)}
                  </p>
                  <span className="pointer-events-none relative text-sp-11 text-sp-dim pl-6 block">
                    {historyTime(item.timestamp, group.bucket)}
                  </span>
                </StaggerItem>
              ))}
            </Stagger>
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

function HistoryStatus({ status }: { status: number }) {
  return (
    <span className={cn('font-mono text-sp-11 font-semibold', getStatusTextColor(status))}>
      {status || 'Failed'}
    </span>
  );
}
