import { Search } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Floater } from '@/components/ui/spatial';
import type { AiLabModelDetail } from '../types';

export interface ModelChecklistEntry {
  key: string;
  label: string;
  /** Group header this entry renders under (provider label). */
  group?: string;
  /** Slash-namespaced model id, shown as a tooltip and matched by the filter. */
  id?: string;
  /** Optional metadata from the provider's discovery. */
  detail?: AiLabModelDetail;
}

/** Show the filter box + bulk controls once the list stops being trivially scannable. */
const FILTER_THRESHOLD = 8;

/**
 * Bounded, scrollable multi-select of provider models. Shared by the
 * Playground, the eval builder, and the Arena, which all pick a set of models
 * to run against.
 *
 * Scales to large catalogs (a full OpenRouter discovery is 300+ models):
 * entries are grouped under their provider, a text filter narrows by
 * label/id, and select-all/clear operate on the currently filtered subset.
 *
 * What tells two models apart (size, quantization, context window) sits beside
 * the name, and the full model id is the tooltip.
 *
 * Memoized: parents re-render per streamed token / progress tick, and this
 * list (potentially 300+ rows) only needs to re-render when the catalog or
 * selection changes — callers keep `models`/callbacks referentially stable.
 */
export const ModelChecklist = memo(function ModelChecklist({
  models,
  selected,
  onToggle,
  onChangeSelected,
  onOpenModels,
}: {
  models: ModelChecklistEntry[];
  selected: Set<string>;
  onToggle: (key: string) => void;
  /** Enables the bulk select-all / clear controls when provided. */
  onChangeSelected?: (next: Set<string>) => void;
  /** Where models are added; offered when there are none. */
  onOpenModels: () => void;
}) {
  const [filter, setFilter] = useState('');

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        (m.id ?? '').toLowerCase().includes(q) ||
        (m.group ?? '').toLowerCase().includes(q)
    );
  }, [models, filter]);

  // Group in first-seen order; entries without a group render at the top.
  const groups = useMemo(() => {
    const order: string[] = [];
    const byGroup = new Map<string, ModelChecklistEntry[]>();
    for (const m of filtered) {
      const g = m.group ?? '';
      if (!byGroup.has(g)) {
        byGroup.set(g, []);
        order.push(g);
      }
      byGroup.get(g)!.push(m);
    }
    return order.map((g) => ({ name: g, entries: byGroup.get(g)! }));
  }, [filtered]);

  if (models.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sp-12 text-sp-muted">No models yet.</p>
        <Button variant="outline" size="sm" onClick={onOpenModels}>
          Open Models
        </Button>
      </div>
    );
  }

  const showControls = models.length > FILTER_THRESHOLD;
  const selectAllFiltered = () => {
    if (!onChangeSelected) return;
    const next = new Set(selected);
    for (const m of filtered) next.add(m.key);
    onChangeSelected(next);
  };
  const clearAll = () => onChangeSelected?.(new Set());

  return (
    <div className="space-y-1.5">
      {showControls && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sp-muted" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter models"
            aria-label="Filter models"
            className="pl-8"
          />
        </div>
      )}
      <Floater radius="btn" elevation="inset" className="max-h-72 overflow-auto px-1.5 pb-1.5">
        {filtered.length === 0 && (
          <p className="px-2 py-3 text-center text-sp-12 text-sp-muted">
            No models match “{filter.trim()}”.
          </p>
        )}
        {groups.map((group) => (
          <div key={group.name || '__ungrouped'}>
            {group.name && (
              <div className="sticky top-0 z-10 -mx-1.5 bg-sp-solid px-3.5 py-1.5 text-sp-11 font-medium text-sp-muted">
                {group.name}
              </div>
            )}
            {group.entries.map((m) => (
              <label
                key={m.key}
                title={m.id ?? m.label}
                className="flex cursor-pointer items-center gap-2 rounded-sp-btn px-2 py-1.5 text-sp-12 text-sp-text hover:bg-sp-hover"
              >
                <Checkbox checked={selected.has(m.key)} onCheckedChange={() => onToggle(m.key)} />
                <span className="min-w-0 flex-1 truncate">{m.label}</span>
                {summarizeDetail(m.detail).map((part) => (
                  <span key={part} className="shrink-0 text-sp-11 text-sp-muted">
                    {part}
                  </span>
                ))}
              </label>
            ))}
          </div>
        ))}
      </Floater>
      {onChangeSelected && showControls && (
        <div className="flex min-h-7 items-center gap-1 px-0.5 text-sp-11 text-sp-muted">
          <span className="mr-auto tabular-nums">{selected.size} selected</span>
          <Button variant="ghost" size="sm" onClick={selectAllFiltered}>
            Select {filter.trim() ? 'matching' : 'all'}
          </Button>
          <Button variant="ghost" size="sm" onClick={clearAll} disabled={selected.size === 0}>
            Clear
          </Button>
        </div>
      )}
    </div>
  );
});

/** Size and quantization tell local builds apart; the context window tells the rest apart. */
function summarizeDetail(detail: AiLabModelDetail | undefined): string[] {
  if (!detail) return [];
  return [
    detail.parameterSize,
    detail.quantizationLevel,
    detail.contextLength !== undefined && formatContext(detail.contextLength),
  ].filter((part): part is string => !!part);
}

function formatContext(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M context`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K context`;
  return `${tokens} context`;
}
