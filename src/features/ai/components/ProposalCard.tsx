import { Check, TriangleAlert, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { describeProposal } from '@/features/ai/agent/proposalPreview';
import type { HttpRequest } from '@/types';

interface Props {
  name: string;
  input: string;
  /** The active HTTP request the preview diffs against (null when none). */
  activeRequest: HttpRequest | null;
  onApply: () => void;
  onDismiss: () => void;
}

function prettyInput(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** One proposed tool call awaiting the user's Apply / Dismiss. */
export function ProposalCard({ name, input, activeRequest, onApply, onDismiss }: Props) {
  const preview = describeProposal(name, input, activeRequest);
  return (
    <div
      className="rounded-md border border-border/40 bg-muted/30 p-2"
      data-testid="ai-proposal-card"
    >
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <Wand2 className="h-3.5 w-3.5 text-sp-accent" aria-hidden="true" /> {preview.title}
      </div>
      {preview.warning && (
        <div
          role="alert"
          className="mt-1 flex items-start gap-1 rounded bg-warning/10 px-1.5 py-1 text-sp-11 text-warning"
          data-testid="ai-proposal-warning"
        >
          <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{preview.warning}</span>
        </div>
      )}
      {preview.changes.length > 0 && (
        <ul className="mt-1 max-h-32 space-y-1 overflow-auto text-sp-11">
          {preview.changes.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static per-render diff list
            <li key={`${c.label}-${i}`} className="break-words">
              <span className="font-medium text-sp-text">{c.label}</span>{' '}
              {c.before !== undefined && c.after === undefined && (
                <span className="text-danger">(removed)</span>
              )}
              {c.before === undefined && c.after !== undefined && (
                <span className="text-success">(added)</span>
              )}
              {c.before !== undefined && (
                <pre className="mt-0.5 whitespace-pre-wrap rounded bg-danger/10 px-1 text-danger line-through">
                  {c.before}
                </pre>
              )}
              {c.after !== undefined && (
                <pre className="mt-0.5 whitespace-pre-wrap rounded bg-success/10 px-1 text-success">
                  {c.after}
                </pre>
              )}
            </li>
          ))}
        </ul>
      )}
      {/* Expanded when the summary shows nothing, hid a placeholder value, or
          carries a warning: the raw input is then the full account of what
          Apply will do, so it must not sit behind a click. */}
      <details
        className="mt-1 text-sp-11 text-muted-foreground"
        open={preview.changes.length === 0 || preview.suppressed || !!preview.warning}
        data-testid="ai-proposal-details"
      >
        <summary className="cursor-pointer select-none">Details ({name})</summary>
        <pre className="mt-1 whitespace-pre-wrap break-words max-h-24 overflow-auto">
          {prettyInput(input)}
        </pre>
      </details>
      <div className="mt-1.5 flex gap-1.5">
        <Button size="sm" onClick={onApply}>
          <Check className="mr-1 h-3.5 w-3.5" /> Apply
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
