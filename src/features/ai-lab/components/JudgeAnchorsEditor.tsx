import { Plus, X } from 'lucide-react';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { JudgeAnchor } from '../types';
import { FieldLabel } from './FieldLabel';

interface JudgeAnchorsEditorProps {
  anchors: JudgeAnchor[] | undefined;
  /** `undefined` when the last anchor is removed, so the scorer config stays clean. */
  onChange: (anchors: JudgeAnchor[] | undefined) => void;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** Calibration examples that pin the judge's 0-1 scale (sent with every judge call). */
export function JudgeAnchorsEditor({ anchors, onChange }: JudgeAnchorsEditorProps) {
  const list = anchors ?? [];
  const update = (index: number, patch: Partial<JudgeAnchor>) =>
    onChange(list.map((anchor, current) => (current === index ? { ...anchor, ...patch } : anchor)));

  return (
    <div className="space-y-2" data-testid="judge-anchors-editor">
      <FieldLabel help="Answers with the score they deserve. The judge sees them on every call.">
        Scored examples
      </FieldLabel>
      {list.map((anchor, index) => (
        <div key={index} className="space-y-1.5">
          <div className="flex items-center gap-2">
            <DraftNumberInput
              className="w-20"
              step={0.1}
              min={0}
              max={1}
              aria-label={`Example ${index + 1} score, 0 to 1`}
              value={anchor.score}
              toSaved={clamp01}
              onValueChange={(score) => update(index, { score })}
            />
            <Input
              className="flex-1"
              aria-label={`Example ${index + 1} reason`}
              placeholder="Why this score (optional)"
              value={anchor.note ?? ''}
              onChange={(event) => {
                const { note: _drop, ...rest } = anchor;
                onChange(
                  list.map((current, i) =>
                    i === index
                      ? event.target.value
                        ? { ...rest, note: event.target.value }
                        : rest
                      : current
                  )
                );
              }}
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove example ${index + 1}`}
              title="Remove example"
              onClick={() => {
                const next = list.filter((_, current) => current !== index);
                onChange(next.length > 0 ? next : undefined);
              }}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <Textarea
            rows={2}
            aria-label={`Example ${index + 1} answer`}
            placeholder="Answer"
            value={anchor.output}
            onChange={(event) => update(index, { output: event.target.value })}
          />
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onChange([...list, { output: '', score: 0.5 }])}
      >
        <Plus className="h-3.5 w-3.5" /> Add example
      </Button>
    </div>
  );
}
