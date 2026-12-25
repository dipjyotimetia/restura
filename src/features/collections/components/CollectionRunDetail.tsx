import { diffCollectionRuns } from '@shared/collection-run/run-diff';
import { CheckCircle2, Download, MinusCircle, Play, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { RequestChip } from '@/components/ui/spatial';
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

function RequestRow({ r, onRerun }: { r: CollectionRequestResult; onRerun?: () => void }) {
  return (
    <div className="px-3 py-2 space-y-1">
      <div className="flex items-center gap-2 text-xs">
        <StatusIcon status={r.status} />
        <RequestChip type={r.protocol} fallback={r.protocol.toUpperCase()} />
        <span className="flex-1 truncate">{r.itemName}</span>
        <span className="font-mono text-sp-11 text-muted-foreground tabular-nums">
          {r.durationMs != null ? `${r.durationMs}ms` : ''}
        </span>
        {r.httpStatus != null && (
          <span
            className={cn(
              'font-mono text-sp-11 font-bold px-1 py-0.5 rounded-sp-chip',
              r.status === 'success' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'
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
                {a.error ? ` — ${a.error}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {r.evidence && (
        <div className="pl-6 space-y-1 text-sp-11 text-muted-foreground">
          <p>
            {r.evidence.unavailable
              ? r.evidence.binary
                ? 'Response evidence unavailable: binary body was not retained.'
                : 'Response evidence was not retained.'
              : `${r.evidence.contentType || 'text'} · ${r.evidence.sizeBytes} bytes${r.evidence.truncated ? ' · excerpt truncated' : ''}${r.evidence.redacted ? ' · redacted' : ''}`}
          </p>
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
  if (!other) return 'No matching request in comparison run.';
  const changes: string[] = [];
  if (other.httpStatus !== r.httpStatus) {
    changes.push(`status ${other.httpStatus ?? 'none'} → ${r.httpStatus ?? 'none'}`);
  }
  if (other.status !== r.status) changes.push(`${OUTCOME[other.status]} → ${OUTCOME[r.status]}`);
  if (other.evidence?.hash !== r.evidence?.hash) changes.push('different response body');
  if (changes.length === 0) return 'Same status and response.';
  const delta = (r.durationMs ?? 0) - (other.durationMs ?? 0);
  const speed = delta === 0 ? '' : ` · ${Math.abs(delta)} ms ${delta > 0 ? 'slower' : 'faster'}`;
  return `Changed: ${changes.join(', ')}${speed}`;
}

const OUTCOME = { success: 'passed', failed: 'failed', skipped: 'skipped' } as const;

export function CollectionRunDetail({
  run,
  onClose,
  onRerun,
  comparisonRun,
}: {
  run: CollectionRunResult | null;
  onClose: () => void;
  onRerun?: (requestIds: string[]) => void;
  comparisonRun?: CollectionRunResult | null;
}) {
  if (!run) return null;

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
      open={run !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-2xl h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span>{run.scopeName}</span>
            <span className="text-xs font-mono font-normal text-muted-foreground">
              <span className="text-success">{run.summary.passed} passed</span>
              {' · '}
              <span className="text-danger">{run.summary.failed} failed</span>
              {run.summary.skipped > 0 && (
                <>
                  {' · '}
                  <span className="text-warning">{run.summary.skipped} skipped</span>
                </>
              )}
              {run.outcome === 'aborted' && (
                <>
                  {' · '}
                  <span className="text-warning">stopped</span>
                </>
              )}
              {' · '}
              {run.durationMs}ms
            </span>
          </DialogTitle>
          <div className="flex flex-wrap gap-1.5 pt-1">
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-sp-11"
              onClick={() =>
                onRerun?.(run.requests.filter((r) => r.status === 'failed').map((r) => r.itemId))
              }
              disabled={run.summary.failed === 0}
            >
              <Play className="h-3 w-3" /> Rerun failed
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-sp-11"
              onClick={() =>
                downloadBlob(renderCollectionRunJson(run), `restura-run-${run.id}.json`)
              }
            >
              <Download className="h-3 w-3" /> JSON
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-sp-11"
              onClick={() =>
                downloadBlob(
                  renderCollectionRunJUnit(run),
                  `restura-run-${run.id}.xml`,
                  'application/xml'
                )
              }
            >
              <Download className="h-3 w-3" /> JUnit
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-sp-11"
              onClick={() =>
                downloadBlob(
                  renderCollectionRunHtml(run),
                  `restura-run-${run.id}.html`,
                  'text/html'
                )
              }
            >
              <Download className="h-3 w-3" /> HTML
            </Button>
          </div>
          {comparisonRun && (
            <p className="text-sp-11 text-muted-foreground">
              Comparing with {comparisonRun.scopeName}; missing, redacted, or truncated evidence is
              inconclusive.
            </p>
          )}
          {comparisonRun && comparisonRun.id !== run.id && (
            <RunDiffSummary run={run} comparisonRun={comparisonRun} />
          )}
        </DialogHeader>
        <ScrollArea className="flex-1 border border-sp-line rounded-sp-card">
          {iterations.map((iter) => (
            <div
              key={iter}
              className="[contain-intrinsic-height:auto_60px] [content-visibility:auto]"
            >
              {showIterationHeaders && (
                <div className="sticky top-0 bg-sp-solid px-3 py-1 text-sp-11 font-mono font-semibold text-muted-foreground">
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
      className="rounded-sp-btn border border-border/60 bg-sp-surface-lo p-2 text-sp-11"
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
