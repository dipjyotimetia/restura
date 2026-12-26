import { useMemo, useState } from 'react';
import { useStopToClose } from '@/components/shared/useStopToClose';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HelpTip, TextField } from '@/components/ui/spatial';
import { useNumberDraft, wholeNumber } from '@/hooks/useNumberDraft';
import { computeLoadStats } from '@/lib/shared/loadStats';
import { isElectron } from '@/lib/shared/platform';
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

  // A finished run that sent fewer than it was asked to was stopped.
  const stopped = !!progress?.done && progress.completed < progress.total;
  // Latency is only measured on successes; "0 ms" would read as very fast.
  const measured = stats !== null && stats.count > 0 ? stats : null;
  const latencies: Array<[string, number | undefined]> = [
    ['Min', measured?.min],
    ['Mean', measured?.mean],
    ['p50', measured?.p50],
    ['p90', measured?.p90],
    ['p95', measured?.p95],
    ['p99', measured?.p99],
    ['Max', measured?.max],
  ];

  const handleRun = () => {
    if (request) start(request, { iterations, concurrency });
  };
  const { requestClose, notice } = useStopToClose(running, stop, onClose);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && requestClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Load test</DialogTitle>
          <DialogDescription className="flex items-baseline gap-2 text-sp-12">
            {request ? (
              <>
                <span className="font-medium">{request.method}</span>
                <code className="break-all">{request.url}</code>
              </>
            ) : (
              'No request'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {notice}
          <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-x-3 max-sm:grid-cols-2 max-sm:gap-y-3">
            <div className="min-w-0">
              <label className="sp-label flex h-5 items-center" htmlFor="load-test-iterations">
                Total requests
              </label>
              <TextField
                mono
                id="load-test-iterations"
                type="number"
                min={1}
                max={MAX_LOAD_ITERATIONS}
                {...iterationsInput}
                disabled={running}
                aria-describedby={iterationsCapped ? 'load-test-iterations-cap' : undefined}
                className="mt-1 w-full"
              />
            </div>
            <div className="min-w-0">
              <div className="flex h-5 items-center gap-1">
                <label className="sp-label" htmlFor="load-test-concurrency">
                  Concurrency
                </label>
                <HelpTip label="Concurrency">
                  How many requests run at the same time.
                  {!isElectron() &&
                    ' Browsers allow about 6 per server; the desktop app allows more.'}
                </HelpTip>
              </div>
              <TextField
                mono
                id="load-test-concurrency"
                type="number"
                min={1}
                max={MAX_LOAD_CONCURRENCY}
                {...concurrencyInput}
                disabled={running}
                aria-describedby={concurrencyCapped ? 'load-test-concurrency-cap' : undefined}
                className="mt-1 w-full"
              />
            </div>
            {running ? (
              <Button type="button" variant="outline" onClick={stop} className="w-28 text-danger">
                Stop
              </Button>
            ) : (
              <Button type="button" onClick={handleRun} disabled={!request} className="w-28">
                Run load test
              </Button>
            )}
          </div>

          {(iterationsCapped || concurrencyCapped) && (
            <div className="text-sp-12 text-warning space-y-0.5" role="status">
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

          {progress && (
            <>
              <div className="space-y-1.5">
                <div className="h-1.5 rounded-full bg-sp-surface-lo overflow-hidden">
                  <div
                    className="h-full bg-sp-accent transition-[width] duration-150"
                    style={{ width: `${(progress.completed / progress.total) * 100}%` }}
                  />
                </div>
                <div className="flex justify-between gap-3 text-sp-12 text-sp-muted tabular-nums">
                  <span>
                    {progress.completed} of {progress.total} requests
                  </span>
                  {progress.done && <span>{stopped ? 'Stopped' : 'Done'}</span>}
                </div>
              </div>
              {progress.throttled && (
                <p role="status" className="text-sp-12 text-warning">
                  Restura&rsquo;s own request limit is reached: waiting before sending more. These
                  requests are not counted as errors.
                </p>
              )}

              {stats && (
                <>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sp-13">
                    <dt className="text-sp-muted">Req/s</dt>
                    <dd className="font-mono tabular-nums">{rps.toFixed(1)}</dd>
                    {stats.errors > 0 && (
                      <>
                        <dt className="text-sp-muted">Failed (no reply, 4xx or 5xx)</dt>
                        <dd className="font-mono tabular-nums text-danger">{stats.errors}</dd>
                      </>
                    )}
                  </dl>
                  <table className="w-full table-fixed text-right text-sp-12 tabular-nums">
                    <caption className="sp-label mb-1 text-left">Latency (ms)</caption>
                    <thead className="text-sp-muted">
                      <tr>
                        {latencies.map(([label]) => (
                          <th key={label} scope="col" className="font-normal">
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="font-mono text-sp-text">
                      <tr>
                        {latencies.map(([label, ms]) => (
                          <td key={label}>{ms === undefined ? '–' : ms.toFixed(0)}</td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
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
