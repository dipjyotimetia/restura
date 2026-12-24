import { Gauge, Play, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { TextField } from '@/components/ui/spatial';
import { useNumberDraft, wholeNumber } from '@/hooks/useNumberDraft';
import { computeLoadStats } from '@/lib/shared/loadStats';
import { isElectron } from '@/lib/shared/platform';
import { useLoadTestStore } from '@/store/useLoadTestStore';
import type { LoadTestSetup } from '@/store/useUiStore';
import type { HttpRequest } from '@/types';
import { useLoadTest } from '../hooks/useLoadTest';
import { MAX_LOAD_CONCURRENCY, MAX_LOAD_ITERATIONS } from '../lib/loadTestRunner';

interface LoadTestDialogProps {
  request: HttpRequest | null;
  open: boolean;
  onClose: () => void;
  /** Numbers to start from, when running an earlier test again. */
  setup?: LoadTestSetup | null;
}

function Stat({ label, value, unit }: { label: string; value: string | number; unit?: string }) {
  return (
    <div className="rounded-sp-card border border-sp-line bg-sp-surface px-3 py-2">
      <div className="sp-label">{label}</div>
      <div className="font-mono text-sp-text text-sp-14 tabular-nums">
        {value}
        {unit && <span className="text-sp-dim text-sp-11 ml-0.5">{unit}</span>}
      </div>
    </div>
  );
}

function LatencyStat({ label, ms }: { label: string; ms: number | null }) {
  return ms === null ? (
    <Stat label={label} value="–" />
  ) : (
    <Stat label={label} value={ms.toFixed(0)} unit="ms" />
  );
}

export function LoadTestDialog({ request, open, onClose, setup }: LoadTestDialogProps) {
  const { running, progress, start, stop } = useLoadTest();
  const [iterations, setIterations] = useState(setup?.iterations ?? 100);
  const [concurrency, setConcurrency] = useState(setup?.concurrency ?? 10);
  const [iterationsCapped, setIterationsCapped] = useState(false);
  const [concurrencyCapped, setConcurrencyCapped] = useState(false);

  const iterationsInput = useNumberDraft(
    iterations,
    (typed) => {
      setIterations(Math.min(typed, MAX_LOAD_ITERATIONS));
      setIterationsCapped(typed > MAX_LOAD_ITERATIONS);
    },
    wholeNumber(1)
  );
  const concurrencyInput = useNumberDraft(
    concurrency,
    (typed) => {
      setConcurrency(Math.min(typed, MAX_LOAD_CONCURRENCY));
      setConcurrencyCapped(typed > MAX_LOAD_CONCURRENCY);
    },
    wholeNumber(1)
  );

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
  // A finished run that sent fewer than it was asked to was stopped.
  const stopped = !!progress?.done && progress.completed < progress.total;
  // Latency is only measured on successes; "0 ms" would read as very fast.
  const measured = stats !== null && stats.count > 0;
  const maxBar = stats ? Math.max(stats.p99, 1) : 1;
  const bars: Array<{ label: string; v: number }> = measured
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
      iterations,
      concurrency,
      stopped,
      rps,
      completedAt: Date.now(),
    });
  }, [progress?.done, stats, request, rps, addRun, iterations, concurrency, stopped]);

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
          <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-x-3 gap-y-1.5">
            <label className="min-w-0" htmlFor="load-test-iterations">
              <span className="sp-label">Total requests</span>
              <TextField
                mono
                id="load-test-iterations"
                aria-label="Total requests"
                type="number"
                min={1}
                max={MAX_LOAD_ITERATIONS}
                {...iterationsInput}
                disabled={running}
                aria-describedby={
                  iterationsCapped
                    ? 'load-test-iterations-help load-test-iterations-cap'
                    : 'load-test-iterations-help'
                }
                className="mt-1 w-full"
              />
            </label>
            <label className="min-w-0" htmlFor="load-test-concurrency">
              <span className="sp-label">Concurrency</span>
              <TextField
                mono
                id="load-test-concurrency"
                aria-label="Concurrency"
                type="number"
                min={1}
                max={MAX_LOAD_CONCURRENCY}
                {...concurrencyInput}
                disabled={running}
                aria-describedby={
                  concurrencyCapped
                    ? 'load-test-concurrency-help load-test-concurrency-cap'
                    : 'load-test-concurrency-help'
                }
                className="mt-1 w-full"
              />
            </label>
            {running ? (
              <Button type="button" variant="outline" onClick={stop} className="text-danger">
                <Square className="h-3.5 w-3.5" /> Stop
              </Button>
            ) : (
              <Button type="button" onClick={handleRun} disabled={!request}>
                <Play className="h-3.5 w-3.5" /> Run
              </Button>
            )}
            <p id="load-test-iterations-help" className="self-start text-sp-11 text-sp-dim">
              How many requests to send in total.
            </p>
            <p id="load-test-concurrency-help" className="self-start text-sp-11 text-sp-dim">
              How many requests run at the same time.
            </p>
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
            <p className="text-sp-11 text-sp-dim">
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
                {progress.completed} / {progress.total} · {pct}%
                {progress.done && (stopped ? ' · stopped' : ' · done')}
              </div>

              {stats && (
                <>
                  <div className="grid grid-cols-4 max-sm:grid-cols-2 gap-2">
                    <Stat label="Req/s" value={rps.toFixed(1)} />
                    <LatencyStat label="Mean" ms={measured ? stats.mean : null} />
                    <LatencyStat label="Min" ms={measured ? stats.min : null} />
                    <LatencyStat label="Max" ms={measured ? stats.max : null} />
                  </div>

                  <div className="space-y-1.5">
                    {bars.map((b) => (
                      <div key={b.label} className="flex items-center gap-2">
                        <span className="font-mono text-sp-11 text-sp-dim w-8">{b.label}</span>
                        <div className="flex-1 h-3 rounded-full bg-sp-surface-lo overflow-hidden">
                          <div
                            className="h-full rounded-full bg-sp-accent/60"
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
