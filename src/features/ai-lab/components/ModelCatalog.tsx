import { Search, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/shared/utils';
import type { ModelOption } from '../lib/modelOptions';
import { EmptyState } from './EmptyState';
import { ShowMore, useShowMore } from './ShowMore';

export function ModelCatalog({
  options,
  favoriteKeys,
  onToggleFavorite,
}: {
  options: ModelOption[];
  favoriteKeys: ReadonlySet<string>;
  onToggleFavorite: (key: string) => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => {
      const detail = option.detail;
      return [
        option.shortLabel,
        option.model,
        option.cfg.label,
        option.cfg.provider,
        detail?.vendor,
        detail?.family,
        detail?.modality,
        detail?.parameterSize,
        detail?.quantizationLevel,
      ].some((value) => value?.toLowerCase().includes(needle));
    });
  }, [options, query]);

  const { shown, hidden, showMore } = useShowMore(filtered, 50, query);

  if (options.length === 0) {
    return <EmptyState message="Connect a provider to see its models." />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative shrink-0 px-4 py-3">
        <Search
          className="pointer-events-none absolute left-6.5 top-1/2 size-3.5 -translate-y-1/2 text-sp-muted"
          aria-hidden
        />
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search models"
          placeholder="Search models"
          className="pl-8"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-1.5">
        {filtered.length === 0 && (
          <p className="p-6 text-center text-sp-12 text-sp-muted">
            No models match “{query.trim()}”.
          </p>
        )}
        {shown.map((option) => {
          const favorite = favoriteKeys.has(option.key);
          return (
            <article
              key={option.key}
              className="flex items-center gap-3 rounded-sp-btn px-2.5 py-1.5 hover:bg-sp-hover"
            >
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sp-13 font-medium text-sp-text">
                  {option.shortLabel}
                </h3>
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sp-11 text-sp-muted">
                  <span>{option.cfg.label}</span>
                  {option.model !== option.shortLabel && (
                    <span className="truncate font-mono" title={option.model}>
                      {option.model}
                    </span>
                  )}
                  {metadata(option).map((item) => (
                    <span key={item} className="whitespace-nowrap">
                      {item}
                    </span>
                  ))}
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${favorite ? 'Remove' : 'Add'} ${option.shortLabel} ${favorite ? 'from' : 'to'} favorites`}
                title={favorite ? 'Remove from favorites' : 'Add to favorites'}
                onClick={() => onToggleFavorite(option.key)}
              >
                <Star
                  className={cn(
                    'size-3.5',
                    favorite ? 'fill-current text-sp-text' : 'text-sp-muted'
                  )}
                />
              </Button>
            </article>
          );
        })}
        <ShowMore hidden={hidden} onClick={showMore} />
      </div>
    </div>
  );
}

/** What decides between two models: size, context window, output limit and price. */
function metadata(option: ModelOption): string[] {
  const detail = option.detail;
  if (!detail) return [];
  const values: string[] = [];
  if (detail.parameterSize) values.push(detail.parameterSize);
  if (detail.quantizationLevel) values.push(detail.quantizationLevel);
  if (detail.contextLength) values.push(`${formatTokens(detail.contextLength)} context`);
  if (detail.maxOutputTokens) values.push(`${formatTokens(detail.maxOutputTokens)} output`);
  if (detail.pricing?.promptPerMTokUSD !== undefined) {
    values.push(`$${detail.pricing.promptPerMTokUSD.toFixed(2)} per million input tokens`);
  }
  return values;
}

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}
