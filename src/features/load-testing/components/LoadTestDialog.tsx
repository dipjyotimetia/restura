import { Gauge, Play, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { computeLoadStats } from '@/lib/shared/loadStats';
import { isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import { useLoadTestStore } from '@/store/useLoadTestStore';
import type { HttpRequest } from '@/types';
import { useLoadTest } from '../hooks/useLoadTest';
import { MAX_LOAD_CONCURRENCY, MAX_LOAD_ITERATIONS } from '../lib/loadTestRunner';

/** Parse a number input to `1..max`; `capped` is true when the typed value exceeded `max`. */
function parseBounded(raw: string, max: number): { value: number; capped: boolean } {
  const n = Math.floor(Number(raw)) || 1;
  if (n > max) return { value: max, capped: true };
  return { value: Math.max(1, n), capped: false };
}

interface LoadTestDialogProps {
  request: HttpRequest | null;
  open: boolean;
  onClose: () => void;
}

function Stat({ label, value, unit }: { label: string; value: string | number; unit?: string }) {
  return (
    <div className="rounded-sp-btn border border-sp-line px-3 py-2">
      <div className="sp-label">{label}</div>
      <div className="font-mono text-sp-text text-sp-14 tabular-nums">
        {value}
        {unit && <span className="text-sp-dim text-sp-11 ml-0.5">{unit}</span>}
      </div>
    </div>
  );
}

export function LoadTestDialog({ request, open, onClose }: LoadTestDialogProps) {
  const { running, progress, start, stop } = useLoadTest();
  const [iterations, setIterations] = useState(100);
  const [concurrency, setConcurrency] = useState(10);
  const [iterationsCapped, setIterationsCapped] = useState(false);
  const [concurrencyCapped, setConcurrencyCapped] = useState(false);

  const stats = useMemo(() => {
    if (!progress) return null;
    const latencies = progress.samples.filter((s) => s.ok).map((s) => s.timeMs);
    const errors = progress.samples.filter((s) => !s.ok).length;
    return computeLoadStats(latencies, progress.elapsedMs, errors);
  }, [progress]);

  // Throughput over ALL completed requests (success + failure), not just the OK
  // ones the latency percentiles are computed from.
  const rps =
    progress && progress.elapsedMs > 0 ? progress.completed / (progress.elapsedMs / 1000) : 0;

  const pct = progress ? Math.round((progress.completed / progress.total) * 100) : 0;
  const maxBar = stats ? Math.max(stats.p99, 1) : 1;
  const bars: Array<{ label: string; v: number }> = stats
    ? [
        { label: 'p50', v: stats.p50 },
        { label: 'p90', v: stats.p90 },
        { label: 'p95', v: stats.p95 },
        { label: 'p99', v: stats.p99 },
      ]
    : [];

  // Record each completed run once into the Runs panel's history.
  const recordedRef = useRef(false);
  const addRun = useLoadTestStore((s) => s.addRun);
  const handleRun = () => {
    if (!request) return;
    recordedRef.current = false;
    start(request, { iterations, concurrency });
  };
  useEffect(() => {
    if (!progress?.done || !stats || !request || recordedRef.current) return;
    recordedRef.current = true;
    addRun({
      id: uuidv4(),
      method: request.method,
      url: request.url,
      requestName: request.name || request.url,
      request,
      stats,
      rps,
      completedAt: Date.now(),
    });
  }, [progress?.done, stats, request, rps, addRun]);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader icon={Gauge}>
          <DialogTitle>Load test</DialogTitle>
          <DialogDescription className="text-sp-12 text-sp-dim">
            {request ? `${request.method} ${request.url}` : 'No request'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-end gap-3">
            <label className="flex-1">
              <span className="sp-label">Total requests</span>
              <input
                aria-label="Total requests"
                type="number"
                min={1}
                max={MAX_LOAD_ITERATIONS}
                value={iterations}
                disabled={running}
                aria-describedby={
                  iterationsCapped
                    ? 'load-test-iterations-help load-test-iterations-cap'
                    : 'load-test-iterations-help'
                }
                onChange={(e) => {
                  const { value, capped } = parseBounded(e.target.value, MAX_LOAD_ITERATIONS);
                  setIterations(value);
                  setIterationsCapped(capped);
                }}
                className="mt-1 w-full h-8 px-2 rounded-sp-btn bg-sp-surface-lo border border-sp-line text-sp-12 font-mono outline-none focus:border-sp-line-strong"
              />
            </label>
            <label className="flex-1">
              <span className="sp-label">Concurrency</span>
              <input
                aria-label="Concurrency"
                type="number"
                min={1}
                max={MAX_LOAD_CONCURRENCY}
                value={concurrency}
                disabled={running}
                aria-describedby={
                  concurrencyCapped
                    ? 'load-test-concurrency-help load-test-concurrency-cap'
                    : 'load-test-concurrency-help'
                }
                onChange={(e) => {
                  const { value, capped } = parseBounded(e.target.value, MAX_LOAD_CONCURRENCY);
                  setConcurrency(value);
                  setConcurrencyCapped(capped);
                }}
                className="mt-1 w-full h-8 px-2 rounded-sp-btn bg-sp-surface-lo border border-sp-line text-sp-12 font-mono outline-none focus:border-sp-line-strong"
              />
            </label>
            {running ? (
              <button
                type="button"
                onClick={stop}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-sp-btn bg-danger/15 text-danger text-sp-12 font-medium hover:bg-danger/25 transition-colors"
              >
                <Square className="h-3.5 w-3.5" /> Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={handleRun}
                disabled={!request}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-sp-btn bg-sp-accent/15 text-sp-accent text-sp-12 font-medium hover:bg-sp-accent/25 transition-colors disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" /> Run
              </button>
            )}
          </div>
          <div className="-mt-2 grid grid-cols-2 gap-3 pr-20 text-sp-11 text-sp-dim">
            <p id="load-test-iterations-help">How many requests to send in total.</p>
            <p id="load-test-concurrency-help">How many requests run at the same time.</p>
          </div>

          {(iterationsCapped || concurrencyCapped) && (
            <div className="text-sp-11 text-warning font-mono space-y-0.5" role="status">
              {iterationsCapped && (
                <p id="load-test-iterations-cap">
                  Capped at {MAX_LOAD_ITERATIONS.toLocaleString('en-US')} requests.
                </p>
              )}
              {concurrencyCapped && (
                <p id="load-test-concurrency-cap">
                  Capped at {MAX_LOAD_CONCURRENCY.toLocaleString('en-US')} concurrent requests.
                </p>
              )}
            </div>
          )}

          {!isElectron() && (
            <p className="text-sp-11 text-sp-dim font-mono">
              Browsers cap concurrent connections per origin (~6); desktop reaches higher
              concurrency.
            </p>
          )}

          {progress && (
            <>
              <div className="h-1.5 rounded-full bg-sp-surface-lo overflow-hidden">
                <div
                  className="h-full bg-sp-accent transition-[width] duration-150"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="text-sp-11 text-sp-dim font-mono">
                {progress.completed} / {progress.total} · {pct}%{progress.done && ' · done'}
              </div>

              {stats && (
                <>
                  <div className="grid grid-cols-4 gap-2">
                    <Stat label="Req/s" value={rps.toFixed(1)} />
                    <Stat label="Mean" value={stats.mean.toFixed(0)} unit="ms" />
                    <Stat label="Min" value={stats.min.toFixed(0)} unit="ms" />
                    <Stat label="Max" value={stats.max.toFixed(0)} unit="ms" />
                  </div>

                  <div className="space-y-1.5">
                    {bars.map((b) => (
                      <div key={b.label} className="flex items-center gap-2">
                        <span className="font-mono text-sp-11 text-sp-dim w-8">{b.label}</span>
                        <div className="flex-1 h-4 rounded bg-sp-surface-lo overflow-hidden">
                          <div
                            className={cn('h-full bg-sp-accent/60')}
                            style={{ width: `${Math.max(2, (b.v / maxBar) * 100)}%` }}
                          />
                        </div>
                        <span className="font-mono text-sp-11 text-sp-text tabular-nums w-14 text-right">
                          {b.v.toFixed(0)} ms
                        </span>
                      </div>
                    ))}
                  </div>

                  {stats.errors > 0 && (
                    <p className="text-sp-12 text-warning font-mono">
                      {stats.errors} error{stats.errors === 1 ? '' : 's'} (non-2xx/3xx or failed)
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default LoadTestDialog;
