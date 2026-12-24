import type { ResponseRetentionMode } from '@shared/collection-run/evidence';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  MinusCircle,
  Play,
  RotateCcw,
  StopCircle,
  Upload,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { RequestChip } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useCollectionRun } from '../hooks/useCollectionRun';
import { type IterationRow, loadDataFile } from '../lib/dataLoader';
import { findFolder, flattenRunnables, skippedConnectionPresets } from '../lib/flattenRunnables';

export interface RunnerScope {
  collectionId: string;
  /** When set, run only this folder's subtree; otherwise the whole collection. */
  folderId?: string;
}

interface Props {
  scope: RunnerScope | null;
  onClose: () => void;
  /** Safe persisted configuration used by failed/selected reruns. */
  initialConfig?: {
    selectedIds?: string[];
    environmentId?: string;
    iterations?: number;
    delayMs?: number;
    stopOnFailure?: boolean;
    retention?: ResponseRetentionMode;
    usedDataFile?: boolean;
  };
}

function StatusIcon({ status }: { status: 'pending' | 'success' | 'failed' | 'skipped' }) {
  switch (status) {
    case 'success':
      return <CheckCircle2 className="h-4 w-4 text-success" />;
    case 'failed':
      return <XCircle className="h-4 w-4 text-danger" />;
    case 'skipped':
      return <MinusCircle className="h-4 w-4 text-warning" />;
    default:
      return <Clock className="h-4 w-4 text-muted-foreground" />;
  }
}

function CollectionRunnerDialogInner({ scope, onClose, initialConfig }: Props) {
  const collection = useCollectionStore((s) =>
    scope ? s.collections.find((c) => c.id === scope.collectionId) : undefined
  );
  const environments = useEnvironmentStore((s) => s.environments);
  const activeEnvironmentId = useEnvironmentStore((s) => s.activeEnvironmentId);

  const { running, progress, start, stop } = useCollectionRun();
  // A close attempt (Esc / overlay / ×) while running is refused; say why.
  const [closeBlocked, setCloseBlocked] = useState(false);
  useEffect(() => {
    if (!running) setCloseBlocked(false);
  }, [running]);

  const [environmentId, setEnvironmentId] = useState<string>(activeEnvironmentId ?? 'none');
  const [iterations, setIterations] = useState(1);
  const [delayMs, setDelayMs] = useState(0);
  const [stopOnFailure, setStopOnFailure] = useState(false);
  const [retention, setRetention] = useState<ResponseRetentionMode>('metadata');
  const [dataRows, setDataRows] = useState<IterationRow[]>([]);
  const [dataFileName, setDataFileName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // The ordered, selectable run list. Rebuilt whenever the scope changes.
  const allRunnables = useMemo(() => {
    if (!collection) return [];
    return flattenRunnables(
      collection.items,
      scope?.folderId,
      {
        preRequestScript: collection.preRequestScript,
        testScript: collection.testScript,
      },
      collection.auth,
      collection
    );
  }, [collection, scope?.folderId]);

  const skippedPresets = useMemo(
    () => (collection ? skippedConnectionPresets(collection.items, scope?.folderId) : []),
    [collection, scope?.folderId]
  );

  const [order, setOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const scopeKey = `${scope?.collectionId ?? ''}:${scope?.folderId ?? ''}`;

  // Initialise order + selection when the dialog opens on a new scope (i.e.
  // when the runnable set changes). The active environment is read fresh here
  // rather than depended on, so switching environments elsewhere while the
  // dialog is open does NOT wipe the user's in-progress run configuration.
  useEffect(() => {
    setOrder(allRunnables.map((r) => r.itemId));
    const available = new Set(allRunnables.map((r) => r.itemId));
    setSelected(
      initialConfig?.selectedIds
        ? new Set(initialConfig.selectedIds.filter((id) => available.has(id)))
        : new Set(available)
    );
    setEnvironmentId(
      initialConfig?.environmentId ?? useEnvironmentStore.getState().activeEnvironmentId ?? 'none'
    );
    setIterations(initialConfig?.iterations ?? 1);
    setDelayMs(initialConfig?.delayMs ?? 0);
    setStopOnFailure(initialConfig?.stopOnFailure ?? false);
    setRetention(initialConfig?.retention ?? 'metadata');
    setDataRows([]);
    setDataFileName(null);
  }, [scopeKey, initialConfig]);

  const scopeName = useMemo(() => {
    if (!collection) return '';
    if (scope?.folderId)
      return findFolder(collection.items, scope.folderId)?.name ?? collection.name;
    return collection.name;
  }, [collection, scope?.folderId]);

  const orderedRunnables = useMemo(() => {
    const byId = new Map(allRunnables.map((r) => [r.itemId, r]));
    return order.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
  }, [order, allRunnables]);

  const selectedRunnables = useMemo(
    () => orderedRunnables.filter((r) => selected.has(r.itemId)),
    [orderedRunnables, selected]
  );

  const move = (itemId: string, dir: -1 | 1) => {
    setOrder((prev) => {
      const idx = prev.indexOf(itemId);
      const next = idx + dir;
      if (idx < 0 || next < 0 || next >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[next]] = [copy[next]!, copy[idx]!];
      return copy;
    });
  };

  const handleDataFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const rows = await loadDataFile(file);
      setDataRows(rows);
      setDataFileName(`${file.name} (${rows.length} rows)`);
    } catch (err) {
      toast.error(`Failed to parse data file: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRun = () => {
    if (!collection || selectedRunnables.length === 0) return;
    if (initialConfig?.usedDataFile && dataRows.length === 0) {
      toast.warning('Choose the original CSV or JSON data file before rerunning');
      return;
    }
    start({
      collection,
      scopeName,
      runnables: selectedRunnables,
      environmentId,
      iterations,
      dataRows,
      delayMs,
      stopOnFailure,
      retention,
    });
  };

  const results = progress?.results ?? [];
  // Until the first progress event lands, estimate the denominator the same way
  // the runner will (requests × iterations, or × data rows when data-driven) so
  // the bar doesn't briefly overshoot 100% on multi-iteration runs.
  const total =
    progress?.total ?? selectedRunnables.length * Math.max(1, dataRows.length || iterations);
  // Whether to show the per-iteration badge — derived from the results so it
  // stays correct even if the data file is cleared after the run finishes.
  const showIteration = results.some((r) => r.iteration > 0);
  const isOpen = scope !== null;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (open) return;
        if (running) setCloseBlocked(true);
        else onClose();
      }}
    >
      <DialogContent className="max-w-4xl h-[82vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Play className="h-4 w-4 text-primary" />
            Run {scope?.folderId ? 'folder' : 'collection'} — {scopeName}
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-3 max-sm:grid-cols-1 gap-5 flex-1 min-h-0 overflow-hidden max-sm:overflow-y-auto">
          {/* Config */}
          <div className="col-span-1 border-r border-sp-line -ml-1 pl-1 py-1 pr-5 space-y-4 overflow-auto max-sm:border-r-0 max-sm:pr-1 max-sm:overflow-visible">
            <div className="space-y-1.5">
              <label htmlFor="cr-environment" className="text-xs font-medium">
                Environment
              </label>
              <Select value={environmentId} onValueChange={setEnvironmentId} disabled={running}>
                <SelectTrigger id="cr-environment" className="h-8 text-xs">
                  <SelectValue placeholder="Select environment" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No environment</SelectItem>
                  {environments.map((env) => (
                    <SelectItem key={env.id} value={env.id}>
                      {env.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cr-iterations" className="text-xs font-medium">
                Iterations{' '}
                {dataRows.length > 0 && (
                  <span className="text-muted-foreground">(data file overrides)</span>
                )}
              </label>
              <DraftNumberInput
                id="cr-iterations"
                min={1}
                value={iterations}
                toSaved={(typed) => Math.max(1, Math.trunc(typed))}
                onValueChange={setIterations}
                disabled={running || dataRows.length > 0}
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cr-data-file" className="text-xs font-medium">
                Data file (CSV / JSON)
              </label>
              <input
                id="cr-data-file"
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,text/csv,application/json"
                aria-label="Data file (CSV / JSON)"
                className="hidden"
                onChange={(e) => {
                  void handleDataFile(e.target.files?.[0] ?? undefined);
                  // Choosing the same file again, after editing it, must reload it.
                  e.target.value = '';
                }}
              />
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs flex-1 justify-start"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={running}
                >
                  <Upload className="h-3.5 w-3.5" />
                  {dataFileName ? 'Replace' : 'Upload'}
                </Button>
                {dataRows.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="h-8 w-8"
                    onClick={() => {
                      setDataRows([]);
                      setDataFileName(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    disabled={running}
                    aria-label="Clear data file"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
              {dataFileName && (
                <p className="text-sp-11 text-muted-foreground truncate">{dataFileName}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cr-delay" className="text-xs font-medium">
                Delay between requests (ms)
              </label>
              <DraftNumberInput
                id="cr-delay"
                min={0}
                value={delayMs}
                toSaved={(typed) => Math.max(0, Math.trunc(typed))}
                onValueChange={setDelayMs}
                disabled={running}
                className="h-8 text-xs"
              />
            </div>

            <label
              htmlFor="cr-stop-on-failure"
              className="flex items-center gap-2 text-xs font-medium"
            >
              <Checkbox
                id="cr-stop-on-failure"
                checked={stopOnFailure}
                onCheckedChange={(c) => setStopOnFailure(!!c)}
                disabled={running}
              />
              Stop on failure
            </label>

            <div className="space-y-1.5">
              <label htmlFor="cr-retention" className="text-xs font-medium">
                Response evidence
              </label>
              <Select
                value={retention}
                onValueChange={(value) => setRetention(value as ResponseRetentionMode)}
                disabled={running}
              >
                <SelectTrigger id="cr-retention" className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="metadata">Metadata only (default)</SelectItem>
                  <SelectItem value="failures">Failures only (64 KiB each)</SelectItem>
                  <SelectItem value="all">All responses (16 KiB each)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-sp-11 text-muted-foreground leading-relaxed">
                Evidence is redacted before storage. Binary bodies are never retained; run and total
                limits apply.
              </p>
              {initialConfig?.usedDataFile && dataRows.length === 0 && (
                <p className="text-sp-11 text-warning leading-relaxed">
                  This rerun used a data file originally. Choose the file again; its rows are never
                  retained.
                </p>
              )}
            </div>

            {running && closeBlocked && (
              <div
                role="status"
                className="rounded-sp-btn border border-warning/40 bg-warning/10 p-2 space-y-1.5"
              >
                <p className="text-sp-11 text-warning">Stop the run to close this dialog.</p>
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full h-7 text-xs"
                  onClick={() => {
                    stop();
                    onClose();
                  }}
                >
                  Stop &amp; close
                </Button>
              </div>
            )}
            {running ? (
              <Button className="w-full" variant="destructive" onClick={stop}>
                <StopCircle className="h-4 w-4" /> Stop
              </Button>
            ) : (
              <Button
                className="w-full"
                onClick={handleRun}
                disabled={!collection || selectedRunnables.length === 0}
              >
                <Play className="h-4 w-4" /> Run {selectedRunnables.length} request
                {selectedRunnables.length === 1 ? '' : 's'}
              </Button>
            )}
            {!running && (
              <p className="text-sp-11 text-muted-foreground leading-relaxed">
                Stop cancels the request that is running and skips the rest.
                {skippedPresets.length > 0 &&
                  ` ${skippedPresets.length} connection preset${skippedPresets.length === 1 ? '' : 's'} (Kafka / MQTT / WebSocket / Socket.IO) skipped (they open in their panel and are not run).`}
              </p>
            )}
          </div>

          {/* Run list / results */}
          <div className="col-span-2 flex flex-col overflow-hidden max-sm:col-span-1 max-sm:min-h-[320px]">
            {results.length > 0 || running ? (
              <>
                <div className="mb-3 space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">
                      {progress?.current
                        ? `Running ${progress.current.itemName}…`
                        : progress?.done
                          ? progress.outcome === 'aborted'
                            ? 'Stopped'
                            : 'Done'
                          : 'Starting…'}
                    </span>
                    <span className="font-mono tabular-nums">
                      {results.length} / {total}
                    </span>
                  </div>
                  <Progress value={(results.length / Math.max(total, 1)) * 100} />
                  {progress?.done && <RunSummary results={results} />}
                </div>
                <ScrollArea className="flex-1 border border-sp-line rounded-sp-card">
                  <div className="divide-y divide-border/40">
                    {results.map((r, i) => (
                      <div key={`${r.itemId}-${r.iteration}-${i}`} className="px-3 py-2 space-y-1">
                        <div className="flex items-center gap-2 text-xs">
                          <StatusIcon status={r.status} />
                          <ProtocolBadge protocol={r.protocol} />
                          <span className="flex-1 truncate">{r.itemName}</span>
                          {r.assertions.length > 0 && (
                            <span className="font-mono text-sp-11 text-muted-foreground tabular-nums">
                              {r.assertions.filter((a) => a.passed && !a.skipped).length}/
                              {r.assertions.length} ✓
                              {r.assertions.some((a) => a.skipped)
                                ? ` · ${r.assertions.filter((a) => a.skipped).length} skipped`
                                : ''}
                            </span>
                          )}
                          {showIteration ? (
                            <span className="text-sp-11 text-muted-foreground">
                              #{r.iteration + 1}
                            </span>
                          ) : null}
                          <span className="w-16 text-right font-mono text-sp-11 text-muted-foreground tabular-nums">
                            {r.durationMs != null
                              ? `${r.durationMs}ms`
                              : r.skippedReason
                                ? 'skip'
                                : '-'}
                          </span>
                          <span className="w-10 text-right">
                            {r.httpStatus != null ? (
                              <span
                                className={cn(
                                  'font-mono text-sp-11 font-bold px-1 py-0.5 rounded-sp-chip',
                                  r.status === 'success'
                                    ? 'bg-success/10 text-success'
                                    : 'bg-danger/10 text-danger'
                                )}
                              >
                                {r.httpStatus}
                              </span>
                            ) : (
                              '-'
                            )}
                          </span>
                        </div>
                        {r.skippedReason && (
                          <p className="pl-6 text-sp-11 text-warning">{r.skippedReason}</p>
                        )}
                        {r.error && (
                          <p className="pl-6 text-sp-11 text-danger break-words">{r.error}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </>
            ) : (
              <RunList
                runnables={orderedRunnables}
                selected={selected}
                onToggle={(id) =>
                  setSelected((prev) => {
                    const next = new Set(prev);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  })
                }
                onMove={move}
              />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ProtocolBadge({ protocol }: { protocol: string }) {
  return <RequestChip type={protocol} fallback={protocol.toUpperCase()} />;
}

function RunSummary({ results }: { results: { status: string }[] }) {
  const passed = results.filter((r) => r.status === 'success').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  return (
    <div className="flex items-center gap-3 text-sp-11 font-mono">
      <span className="text-success">{passed} passed</span>
      <span className="text-danger">{failed} failed</span>
      {skipped > 0 && <span className="text-warning">{skipped} skipped</span>}
    </div>
  );
}

function RunList({
  runnables,
  selected,
  onToggle,
  onMove,
}: {
  runnables: { itemId: string; name: string; request: { type: string; method?: string } }[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
}) {
  if (runnables.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground border border-sp-line rounded-sp-card">
        No requests in this scope.
      </div>
    );
  }
  return (
    <ScrollArea className="flex-1 border border-sp-line rounded-sp-card">
      <div className="divide-y divide-border/40">
        {runnables.map((r, idx) => {
          return (
            <div
              key={r.itemId}
              className="group flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-sp-hover"
            >
              <Checkbox
                aria-label={`Run ${r.name}`}
                checked={selected.has(r.itemId)}
                onCheckedChange={() => onToggle(r.itemId)}
              />
              <RequestChip
                type={r.request.type}
                method={r.request.type === 'http' ? (r.request.method ?? 'GET') : undefined}
                fallback={r.request.type.toUpperCase()}
              />
              <span className="flex-1 truncate">{r.name}</span>
              <div className="flex items-center opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100">
                <button
                  type="button"
                  className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  onClick={() => onMove(r.itemId, -1)}
                  disabled={idx === 0}
                  aria-label="Move up"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  onClick={() => onMove(r.itemId, 1)}
                  disabled={idx === runnables.length - 1}
                  aria-label="Move down"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}

export const CollectionRunnerDialog = withErrorBoundary(CollectionRunnerDialogInner);
