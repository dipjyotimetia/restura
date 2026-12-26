import { diffCollectionRuns } from '@shared/collection-run/run-diff';
import { CheckCircle2, ChevronDown, MinusCircle, Play, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { HelpTip, RequestChip } from '@/components/ui/spatial';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { downloadBlob } from '@/lib/shared/file-utils';
import { cn } from '@/lib/shared/utils';
import {
  renderCollectionRunHtml,
  renderCollectionRunJson,
  renderCollectionRunJUnit,
} from '../lib/collectionRunExport';
import type { CollectionRequestResult, CollectionRunResult } from '../lib/collectionRunner';

function StatusIcon({ status }: { status: CollectionRequestResult['status'] }) {
  if (status === 'success') return <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />;
  if (status === 'failed') return <XCircle className="h-3.5 w-3.5 text-danger shrink-0" />;
  return <MinusCircle className="h-3.5 w-3.5 text-warning shrink-0" />;
}

/** What was kept of a response. */
function evidenceLine(evidence: NonNullable<CollectionRequestResult['evidence']>): string {
  if (evidence.unavailable) {
    return evidence.binary ? 'Binary response body not kept.' : 'Response body not kept.';
  }
  const changes = [
    evidence.truncated ? 'cut short' : '',
    evidence.redacted ? 'secrets redacted' : '',
  ].filter(Boolean);
  const size = `${evidence.contentType || 'text'}, ${evidence.sizeBytes} bytes`;
  return changes.length > 0 ? `${size} (${changes.join(', ')})` : size;
}

function RequestRow({ r, onRerun }: { r: CollectionRequestResult; onRerun?: () => void }) {
  return (
    <div className="px-3 py-2 space-y-1">
      <div className="flex items-center gap-2 text-xs">
        <StatusIcon status={r.status} />
        <RequestChip {...(r.chip ?? { type: r.protocol })} fallback={r.protocol.toUpperCase()} />
        <span className="flex-1 truncate">{r.itemName}</span>
        <span className="font-mono text-sp-11 text-muted-foreground tabular-nums">
          {r.durationMs != null ? `${r.durationMs}ms` : ''}
        </span>
        {r.httpStatus != null && (
          <span
            className={cn(
              'font-mono text-sp-11 font-semibold',
              r.status === 'success' ? 'text-success' : 'text-danger'
            )}
          >
            {r.httpStatus}
          </span>
        )}
      </div>
      {r.skippedReason && <p className="pl-6 text-sp-11 text-warning">{r.skippedReason}</p>}
      {r.error && <p className="pl-6 text-sp-11 text-danger">{r.error}</p>}
      {r.assertions.length > 0 && (
        <div className="pl-6 space-y-0.5">
          {r.assertions.map((a, i) => (
            <div key={i} className="flex items-center gap-1.5 text-sp-11">
              {a.skipped ? (
                <MinusCircle className="h-3 w-3 text-warning shrink-0" />
              ) : a.passed ? (
                <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
              ) : (
                <XCircle className="h-3 w-3 text-danger shrink-0" />
              )}
              <span className={cn(a.passed ? 'text-muted-foreground' : 'text-danger')}>
                {a.name}
                {a.skipped ? ' (skipped)' : ''}
                {a.error ? `: ${a.error}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {r.evidence && (
        <div className="pl-6 space-y-1 text-sp-11 text-muted-foreground">
          <p>{evidenceLine(r.evidence)}</p>
          {r.evidence.excerpt !== undefined && (
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-sp-btn bg-sp-surface-lo p-2 font-mono">
              {r.evidence.excerpt}
            </pre>
          )}
        </div>
      )}
      {onRerun && (
        <Button variant="ghost" size="sm" className="ml-6 h-6 text-sp-11" onClick={onRerun}>
          <Play className="h-3 w-3" /> Run request
        </Button>
      )}
    </div>
  );
}

/** What differs between a request here and in the compared run, in words. */
function comparisonLine(r: CollectionRequestResult, other?: CollectionRequestResult): string {
  if (!other) return 'Not in the other run.';
  const changes: string[] = [];
  if (other.httpStatus !== r.httpStatus) {
    changes.push(`status ${other.httpStatus ?? 'none'} → ${r.httpStatus ?? 'none'}`);
  }
  if (other.status !== r.status) changes.push(`${OUTCOME[other.status]} → ${OUTCOME[r.status]}`);
  if (other.evidence?.hash !== r.evidence?.hash) changes.push('different response body');
  if (changes.length === 0) return 'Same status and response.';
  const delta = (r.durationMs ?? 0) - (other.durationMs ?? 0);
  const speed = delta === 0 ? '' : `, ${Math.abs(delta)} ms ${delta > 0 ? 'slower' : 'faster'}`;
  return `Changed: ${changes.join(', ')}${speed}`;
}

const OUTCOME = { success: 'passed', failed: 'failed', skipped: 'skipped' } as const;

interface CollectionRunDetailProps {
  run: CollectionRunResult | null;
  /** Runs of the same collection, offered for comparison. */
  otherRuns?: readonly CollectionRunResult[];
  onClose: () => void;
  onRerun?: (requestIds: string[]) => void;
}

export function CollectionRunDetail({ run, ...props }: CollectionRunDetailProps) {
  return run ? <OpenRunDetail key={run.id} run={run} {...props} /> : null;
}

function OpenRunDetail({
  run,
  otherRuns = [],
  onClose,
  onRerun,
}: CollectionRunDetailProps & { run: CollectionRunResult }) {
  const [comparisonId, setComparisonId] = useState('');
  const comparable = otherRuns.filter((other) => other.id !== run.id);
  const comparisonRun = comparable.find((other) => other.id === comparisonId);

  // Group by iteration so data-driven runs read clearly.
  const byIteration = new Map<number, CollectionRequestResult[]>();
  for (const r of run.requests) {
    const list = byIteration.get(r.iteration) ?? [];
    list.push(r);
    byIteration.set(r.iteration, list);
  }
  const iterations = [...byIteration.keys()].sort((a, b) => a - b);
  const showIterationHeaders = run.iterations > 1;
  // The first of a request that ran more than once in an iteration, as before.
  const compared = new Map<string, CollectionRequestResult>();
  for (const r of comparisonRun?.requests ?? []) {
    const key = `${r.iteration}:${r.itemId}`;
    if (!compared.has(key)) compared.set(key, r);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-2xl h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{run.scopeName}</DialogTitle>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-sp-12 text-sp-muted">
            <span className="text-success">{run.summary.passed} passed</span>
            {run.summary.failed > 0 && (
              <span className="text-danger">{run.summary.failed} failed</span>
            )}
            {run.summary.skipped > 0 && (
              <span className="text-warning">{run.summary.skipped} skipped</span>
            )}
            {run.outcome === 'aborted' && <span className="text-warning">Stopped</span>}
            <span className="font-mono tabular-nums">{run.durationMs}ms</span>
            <div className="ml-auto flex items-center gap-1.5">
              {onRerun && run.summary.failed > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    onRerun(run.requests.filter((r) => r.status === 'failed').map((r) => r.itemId))
                  }
                >
                  Rerun failed requests
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    Export results
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() =>
                      downloadBlob(renderCollectionRunJson(run), `restura-run-${run.id}.json`)
                    }
                  >
                    JSON
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      downloadBlob(
                        renderCollectionRunJUnit(run),
                        `restura-run-${run.id}.xml`,
                        'application/xml'
                      )
                    }
                  >
                    JUnit
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      downloadBlob(
                        renderCollectionRunHtml(run),
                        `restura-run-${run.id}.html`,
                        'text/html'
                      )
                    }
                  >
                    HTML
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          {comparable.length > 0 && (
            <div className="flex items-center gap-2 pt-1 text-sp-12 text-sp-muted">
              <label htmlFor="run-comparison">Compare with</label>
              <HelpTip label="comparing runs">
                A response that was not kept, was cut short or was redacted cannot be compared.
              </HelpTip>
              <select
                id="run-comparison"
                value={comparisonId}
                onChange={(event) => setComparisonId(event.target.value)}
                className="h-7 min-w-0 flex-1 rounded-sp-btn border border-sp-line bg-sp-field px-2 text-sp-12 text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
              >
                <option value="">No other run</option>
                {comparable.map((other) => (
                  <option key={other.id} value={other.id}>
                    {`${other.scopeName}, ${formatRelativeTime(other.startedAt)}`}
                  </option>
                ))}
              </select>
            </div>
          )}
          {comparisonRun && <RunDiffSummary run={run} comparisonRun={comparisonRun} />}
        </DialogHeader>
        <ScrollArea className="flex-1">
          {iterations.map((iter) => (
            <div
              key={iter}
              className="[contain-intrinsic-height:auto_60px] [content-visibility:auto]"
            >
              {showIterationHeaders && (
                <div className="sticky top-0 bg-sp-solid px-3 py-1 text-sp-11 font-medium text-muted-foreground">
                  Iteration {iter + 1}
                </div>
              )}
              <div className="divide-y divide-border/40">
                {byIteration.get(iter)!.map((r, i) => {
                  const other = compared.get(`${r.iteration}:${r.itemId}`);
                  return (
                    <div key={`${r.itemId}-${i}`}>
                      <RequestRow r={r} onRerun={onRerun ? () => onRerun([r.itemId]) : undefined} />
                      {comparisonRun && (
                        <p className="px-9 pb-2 text-sp-11 text-muted-foreground">
                          {comparisonLine(r, other)}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

const MAX_LISTED_CHANGES = 12;

/** "What changed": the two runs' differences in plain words, oldest run as the baseline. */
function RunDiffSummary({
  run,
  comparisonRun,
}: {
  run: CollectionRunResult;
  comparisonRun: CollectionRunResult;
}) {
  const [older, newer] =
    comparisonRun.startedAt <= run.startedAt ? [comparisonRun, run] : [run, comparisonRun];
  const diff = diffCollectionRuns(older, newer);
  const hidden = diff.changes.length - MAX_LISTED_CHANGES;
  return (
    <section
      aria-label="What changed between the runs"
      className="rounded-sp-btn bg-sp-surface-lo p-2 text-sp-11"
    >
      <p className="font-medium text-foreground">{diff.headline}</p>
      {diff.setup.length > 0 && (
        <ul className="mt-1 list-disc pl-4 text-muted-foreground">
          {diff.setup.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {diff.changes.length > 0 && (
        <ul className="mt-1 max-h-32 list-disc overflow-auto pl-4 text-muted-foreground">
          {diff.changes.slice(0, MAX_LISTED_CHANGES).map((change) => (
            <li key={`${change.kind}:${change.itemId}:${change.iteration}:${change.visit}`}>
              {change.detail}
            </li>
          ))}
          {hidden > 0 && <li>…and {hidden} more changes below.</li>}
        </ul>
      )}
    </section>
  );
}
