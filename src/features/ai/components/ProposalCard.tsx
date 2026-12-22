import { Check, TriangleAlert, Undo2, Wand2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { describeProposal } from '@/features/ai/agent/proposalPreview';
import type { HttpRequest } from '@/types';

interface Props {
  name: string;
  input: string;
  /** The active HTTP request the preview diffs against (null when none). */
  activeRequest: HttpRequest | null;
  onApply: () => void;
  onDismiss: () => void;
  /**
   * Agent Mode only: turn the step down with a note and let the agent try
   * another way. Omitted outside an agent run.
   */
  onReject?: (feedback: string) => void;
}

const MAX_FEEDBACK = 1_000;

function prettyInput(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** One proposed tool call awaiting the user's Apply / Dismiss. */
export function ProposalCard({ name, input, activeRequest, onApply, onDismiss, onReject }: Props) {
  const preview = describeProposal(name, input, activeRequest);
  const [rejecting, setRejecting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const feedbackRef = useRef<HTMLTextAreaElement>(null);
  // Move focus into the feedback box when the user opens it.
  useEffect(() => {
    if (rejecting) feedbackRef.current?.focus();
  }, [rejecting]);
  const feedbackId = useId();
  const submitReject = () => {
    const note = feedback.trim();
    if (note && onReject) onReject(note);
  };
  return (
    <div
      className="rounded-sp-card border border-sp-line bg-sp-surface p-2.5"
      data-testid="ai-proposal-card"
    >
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <Wand2 className="h-3.5 w-3.5 text-sp-accent" aria-hidden="true" /> {preview.title}
      </div>
      {preview.warning && (
        <div
          role="alert"
          className="mt-1 flex items-start gap-1 rounded-sp-chip bg-warning/10 px-1.5 py-1 text-sp-11 text-warning"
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
                <pre className="mt-0.5 whitespace-pre-wrap rounded-sp-chip bg-danger/10 px-1 text-danger line-through">
                  {c.before}
                </pre>
              )}
              {c.after !== undefined && (
                <pre className="mt-0.5 whitespace-pre-wrap rounded-sp-chip bg-success/10 px-1 text-success">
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
          <Check className="h-3.5 w-3.5" /> Apply
        </Button>
        {onReject && !rejecting && (
          <Button size="sm" variant="outline" onClick={() => setRejecting(true)}>
            <Undo2 className="h-3.5 w-3.5" /> Try another way
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          {onReject ? 'Dismiss and stop' : 'Dismiss'}
        </Button>
      </div>
      {onReject && rejecting && (
        <form
          className="mt-1.5 flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            submitReject();
          }}
        >
          <label htmlFor={feedbackId} className="text-sp-11 text-muted-foreground">
            What should the agent do instead?
          </label>
          <Textarea
            id={feedbackId}
            value={feedback}
            maxLength={MAX_FEEDBACK}
            rows={2}
            ref={feedbackRef}
            onChange={(event) => setFeedback(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                submitReject();
              }
            }}
            className="min-h-0 px-2 py-1.5 text-xs md:text-xs"
          />
          <div className="flex gap-1.5">
            <Button size="sm" variant="outline" type="submit" disabled={!feedback.trim()}>
              Send feedback
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
