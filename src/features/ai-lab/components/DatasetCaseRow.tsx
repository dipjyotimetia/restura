import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import { memo } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Floater, Segmented } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import { caseSummary, type EditableCase } from '../lib/datasetDraft';
import { useVarRows } from '../lib/useVarRows';

/** A value keeps its line breaks and shows up to eight of them. */
const linesShown = (text: string) => Math.min(8, text.split('\n').length);

/**
 * One case row (collapsed one-liner or expanded editor). Memoized with stable
 * parent callbacks so a keystroke in one case (or the dataset name) doesn't
 * re-render every other row — with "Expand all" on a big import that was
 * hundreds of rows of derived work (entries, dup-key scan, summary) per
 * keystroke.
 */
export const DatasetCaseRow = memo(function DatasetCaseRow({
  c,
  index,
  isOpen,
  onUpdate,
  onRemove,
  onToggle,
}: {
  c: EditableCase;
  index: number;
  isOpen: boolean;
  onUpdate: (key: string, patch: Partial<EditableCase>) => void;
  onRemove: (key: string) => void;
  onToggle: (key: string) => void;
}) {
  const [entries, setVars] = useVarRows(c.vars, (vars) => onUpdate(c._key, { vars }));
  const removeButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`Remove case ${index + 1}`}
      title="Remove case"
      onClick={() => onRemove(c._key)}
    >
      <X className="h-3.5 w-3.5" />
    </Button>
  );

  if (!isOpen) {
    return (
      <Floater className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => onToggle(c._key)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={false}
          aria-label={`Expand case ${index + 1}`}
        >
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-sp-muted" />
          <span className="shrink-0 text-sp-12 font-semibold text-sp-text">Case {index + 1}</span>
          <span className="truncate text-sp-11 text-sp-muted">{caseSummary(c)}</span>
        </button>
        {removeButton}
      </Floater>
    );
  }

  const keyCounts = new Map<string, number>();
  for (const [k] of entries) keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
  const dupKeys = [...keyCounts.entries()].filter(([k, n]) => k && n > 1).map(([k]) => k);

  return (
    <Floater className="space-y-2.5 p-3">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onToggle(c._key)}
          className="flex items-center gap-2 text-left"
          aria-expanded
          aria-label={`Collapse case ${index + 1}`}
        >
          <ChevronDown className="h-3.5 w-3.5 text-sp-muted" />
          <span className="text-sp-12 font-semibold text-sp-text">Case {index + 1}</span>
        </button>
        {removeButton}
      </div>
      <div className="space-y-1.5">
        <span className="sp-label">Variables</span>
        {entries.length === 0 && <p className="text-sp-11 text-sp-muted">No variables yet.</p>}
        {entries.map(([k, v], vi) => (
          <div key={vi} className="flex items-center gap-2">
            <Input
              aria-label="Variable name"
              placeholder="key"
              value={k}
              onChange={(e) =>
                setVars(entries.map((pair, i) => (i === vi ? [e.target.value, pair[1]] : pair)))
              }
              className="w-1/3 font-mono text-sp-12"
            />
            <Textarea
              aria-label="Variable value"
              placeholder="value"
              rows={linesShown(v)}
              value={v}
              onChange={(e) =>
                setVars(entries.map((pair, i) => (i === vi ? [pair[0], e.target.value] : pair)))
              }
              className="min-h-9 flex-1 resize-y font-mono text-sp-12"
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Remove variable"
              title="Remove variable"
              onClick={() => setVars(entries.filter((_, i) => i !== vi))}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
        {dupKeys.length > 0 && (
          <p className="text-sp-11 text-warning">
            Duplicate variable {dupKeys.length === 1 ? 'name' : 'names'} ({dupKeys.join(', ')}) —
            only the last value survives.
          </p>
        )}
        <Button variant="ghost" size="sm" onClick={() => setVars([...entries, ['', '']])}>
          <Plus className="h-3.5 w-3.5" /> Add variable
        </Button>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`dataset-case-${index}-expected`} className="sp-label">
          Expected (optional)
        </Label>
        <Textarea
          id={`dataset-case-${index}-expected`}
          rows={linesShown(c.expected ?? '')}
          className="min-h-9 resize-y"
          value={c.expected ?? ''}
          onChange={(e) => onUpdate(c._key, { expected: e.target.value || undefined })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`dataset-case-${index}-reference`} className="sp-label">
          Reference (optional)
        </Label>
        <Textarea
          id={`dataset-case-${index}-reference`}
          rows={2}
          value={c.reference ?? ''}
          onChange={(e) => onUpdate(c._key, { reference: e.target.value || undefined })}
        />
      </div>
      <div className="space-y-1.5">
        <span className="sp-label block">Split</span>
        <Segmented<'train' | 'test' | 'untagged'>
          size="sm"
          ariaLabel={`Case ${index + 1} split`}
          value={c.split ?? 'untagged'}
          onChange={(value) =>
            onUpdate(c._key, { split: value === 'untagged' ? undefined : value })
          }
          options={[
            { value: 'untagged', label: 'Untagged' },
            { value: 'train', label: 'Train' },
            { value: 'test', label: 'Test (held out)' },
          ]}
        />
        <p className="text-sp-11 text-sp-muted">
          Tune a prompt against train cases and read the held-out test cases only to confirm; train
          up with test flat means the prompt overfit. Untagged counts as train.
        </p>
      </div>
      {c.turns !== undefined && (
        <p className="text-sp-11 text-sp-muted">
          Multi-turn conversation preserved — edit turns in JSON mode.
        </p>
      )}
    </Floater>
  );
});
