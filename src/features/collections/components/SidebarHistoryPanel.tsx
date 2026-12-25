import { History, Star, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Stagger, StaggerItem } from '@/components/ui/motion';
import { protocolLabel, RequestChip } from '@/components/ui/spatial';
import { TabsContent } from '@/components/ui/tabs';
import { httpLikeStatus } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import type { HistoryItem, HistoryRequestType } from '@/types';
import {
  groupHistory,
  historySessionSummary,
  historyTarget,
  PROTOCOL_FILTER_PREFIX,
} from '../lib/sidebarSearch';
import { SidebarEmptyState } from './SidebarEmptyState';

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;

// Active filter tint: the same --color-method-* tokens MethodChip renders.
const METHOD_FILTER_ACTIVE: Record<(typeof HTTP_METHODS)[number], string> = {
  GET: 'bg-method-get/15 text-method-get hover:bg-method-get/20',
  POST: 'bg-method-post/15 text-method-post hover:bg-method-post/20',
  PUT: 'bg-method-put/15 text-method-put hover:bg-method-put/20',
  DELETE: 'bg-method-delete/15 text-method-delete hover:bg-method-delete/20',
  PATCH: 'bg-method-patch/15 text-method-patch hover:bg-method-patch/20',
};

interface SidebarHistoryPanelProps {
  filteredHistory: HistoryItem[];
  favorites: string[];
  hasMoreHistory: boolean;
  methodFilter: string | null;
  searchQuery: string;
  staggerInitial: false | 'hidden';
  totalHistoryCount: number;
  visibleHistoryCount: number;
  onLoadHistoryItem: (itemId: string) => void;
  onLoadMore: () => void;
  onMethodFilterChange: (method: string | null) => void;
  onToggleFavorite: (itemId: string) => void;
  /** Non-HTTP protocols present in history, offered as filter chips. */
  availableProtocols?: readonly HistoryRequestType[];
  onRemoveHistoryItem?: (itemId: string) => void;
  onClearHistory?: () => void;
}

export function SidebarHistoryPanel({
  filteredHistory,
  favorites,
  hasMoreHistory,
  methodFilter,
  searchQuery,
  staggerInitial,
  totalHistoryCount,
  visibleHistoryCount,
  onLoadHistoryItem,
  onLoadMore,
  onMethodFilterChange,
  onToggleFavorite,
  availableProtocols = [],
  onRemoveHistoryItem,
  onClearHistory,
}: SidebarHistoryPanelProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  return (
    <TabsContent value="history" className="flex-1 overflow-auto px-1 pt-2 pb-1 mt-0">
      {totalHistoryCount > 0 && (
        <div className="flex flex-wrap items-center gap-0.5 mb-1">
          <Button
            variant={methodFilter === null ? 'secondary' : 'ghost'}
            size="sm"
            className="h-6 text-sp-11 px-1.5"
            onClick={() => onMethodFilterChange(null)}
          >
            All
          </Button>
          {HTTP_METHODS.map((method) => (
            <Button
              key={method}
              aria-label={method}
              variant={methodFilter === method ? 'secondary' : 'ghost'}
              size="sm"
              className={cn(
                'h-6 text-sp-11 font-mono px-1.5',
                methodFilter === method && METHOD_FILTER_ACTIVE[method]
              )}
              onClick={() => onMethodFilterChange(methodFilter === method ? null : method)}
            >
              {method === 'DELETE' ? 'DEL' : method}
            </Button>
          ))}
          {availableProtocols
            .filter((protocol) => protocol !== 'http')
            .map((protocol) => {
              const value = `${PROTOCOL_FILTER_PREFIX}${protocol}`;
              return (
                <Button
                  key={protocol}
                  variant={methodFilter === value ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-6 text-sp-11 font-mono px-1.5"
                  onClick={() => onMethodFilterChange(methodFilter === value ? null : value)}
                >
                  {protocolLabel(protocol)}
                </Button>
              );
            })}
        </div>
      )}
      {totalHistoryCount > 0 && onClearHistory && (
        <div className="mb-2 flex items-center justify-between pl-1.5 text-sp-11 text-sp-dim">
          <span>
            {(searchQuery || methodFilter) && `${filteredHistory.length} of `}
            {totalHistoryCount} {totalHistoryCount === 1 ? 'request' : 'requests'}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-sp-11 text-sp-dim hover:text-danger"
            onClick={() => setConfirmClear(true)}
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            Clear history
          </Button>
        </div>
      )}
      {onClearHistory && (
        <ConfirmDialog
          open={confirmClear}
          onOpenChange={setConfirmClear}
          title="Clear history?"
          description={`Remove all ${totalHistoryCount} history ${
            totalHistoryCount === 1 ? 'entry' : 'entries'
          }, including favorites? This action cannot be undone.`}
          confirmText="Clear"
          cancelText="Cancel"
          onConfirm={() => {
            onClearHistory();
            setConfirmClear(false);
          }}
          variant="destructive"
        />
      )}

      {filteredHistory.length === 0 ? (
        <SidebarEmptyState
          icon={History}
          title={searchQuery || methodFilter ? 'No matching requests' : 'No history yet'}
          hint={
            searchQuery || methodFilter
              ? 'Try adjusting your filters'
              : 'Requests you send appear here, newest first'
          }
        />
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
                    title={historyTarget(item)}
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
                          'h-3.5 w-3.5 transition-all',
                          favorites.includes(item.id)
                            ? 'text-warning fill-warning scale-110'
                            : 'text-sp-dim group-hover:text-warning'
                        )}
                      />
                    </Button>
                    <RequestChip
                      type={item.request.type}
                      method={item.request.type === 'http' ? item.request.method : undefined}
                    />
                    {item.response &&
                      (() => {
                        const status = httpLikeStatus(item.request.type, item.response.status);
                        return (
                          <span
                            className={cn(
                              'text-sp-11 font-mono font-semibold px-1.5 py-0.5 rounded-sp-chip tabular-nums',
                              status >= 200 && status < 300
                                ? 'bg-success/10 text-success'
                                : status >= 400 || status === 0
                                  ? 'bg-danger/10 text-danger'
                                  : 'bg-warning/10 text-warning'
                            )}
                          >
                            {status === 0 ? 'ERR' : status}
                          </span>
                        );
                      })()}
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
                    {group.bucket === 'Today' || group.bucket === 'Yesterday'
                      ? new Date(item.timestamp).toLocaleTimeString()
                      : new Date(item.timestamp).toLocaleString()}
                    {item.session && (
                      <span
                        className="ml-2 font-mono tabular-nums"
                        title={`${item.session.sent} sent, ${item.session.received} received`}
                      >
                        {historySessionSummary(item)}
                      </span>
                    )}
                  </span>
                </StaggerItem>
              ))}
            </Stagger>
          </section>
        ))
      )}
      {hasMoreHistory && !searchQuery && !methodFilter && (
        <Button variant="outline" size="sm" className="w-full mt-3 text-xs" onClick={onLoadMore}>
          Load More ({totalHistoryCount - visibleHistoryCount} remaining)
        </Button>
      )}
    </TabsContent>
  );
}
