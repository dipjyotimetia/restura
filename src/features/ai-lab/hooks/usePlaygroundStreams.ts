import { MAX_CONCURRENT_STREAMS } from '@shared/ai-lab/concurrencyPool';
import { useCallback, useEffect, useRef, useState } from 'react';
import { finalCellStatus } from '../lib/cellStatus';
import { type LlmCallSpec, streamLlm } from '../lib/llmClient';
import { applyCellEvent, type CellState } from '../lib/playgroundCell';
import { StreamRunGuard } from '../lib/streamRunGuard';
import type { AiLabProviderConfig } from '../types';

/** One model's stream in a Playground run. */
export interface StreamJob {
  key: string;
  cfg: AiLabProviderConfig;
  spec: LlmCallSpec;
}

/**
 * The Playground's streaming cells: one per model, fed by its stream, with
 * Stop, unmount and a newer run all cancelling the older streams.
 */
export function usePlaygroundStreams() {
  const [cells, setCells] = useState<Record<string, CellState>>({});
  const [activeCount, setActiveCount] = useState(0);
  // One generation per run: Stop/unmount/new run cancels streams that are
  // still starting the moment their handle arrives, and drops their events.
  const streamsRef = useRef<StreamRunGuard | null>(null);
  streamsRef.current ??= new StreamRunGuard();
  const streams = streamsRef.current;
  // Token deltas are buffered here and flushed on a short timer: each chunk
  // arrives as its own IPC event (React can't batch across them), so applying
  // them directly meant a full re-render per token per model. Usage/error/end
  // events still update state directly — they're rare.
  const pendingDeltasRef = useRef<Record<string, string>>({});
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushDeltas = useCallback(() => {
    flushTimerRef.current = null;
    const pending = pendingDeltasRef.current;
    if (Object.keys(pending).length === 0) return;
    pendingDeltasRef.current = {};
    setCells((prev) => {
      const next = { ...prev };
      for (const [key, text] of Object.entries(pending)) {
        const cell = next[key] ?? { text: '', status: 'streaming' as const };
        next[key] = { ...cell, text: cell.text + text };
      }
      return next;
    });
  }, []);

  const queueDelta = useCallback(
    (key: string, text: string) => {
      pendingDeltasRef.current[key] = (pendingDeltasRef.current[key] ?? '') + text;
      flushTimerRef.current ??= setTimeout(flushDeltas, 80);
    },
    [flushDeltas]
  );

  // Cancel any in-flight streams when the tab unmounts (AI Lab sub-tabs unmount
  // on switch). Without this, orphaned streams keep running and fire setState on
  // the unmounted component. Only `.cancel()` here — no setState on unmount.
  useEffect(() => {
    return () => {
      streams.stopAll();
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    };
  }, [streams]);

  const stop = () => {
    // Events from the stopped run are ignored from here on (including the
    // cancelled onEnd), so finalise its cells here: still-starting streams
    // never got a handle and would otherwise sit in "streaming" for good.
    streams.stopAll();
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushDeltas();
    setActiveCount(0);
    setCells((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([key, cell]) => [
          key,
          cell.status === 'streaming' || cell.status === 'waiting'
            ? {
                ...cell,
                status: finalCellStatus(cell.status, 'cancelled'),
                error:
                  cell.status === 'waiting'
                    ? 'Stopped before it started'
                    : 'Stopped before completion',
              }
            : cell,
        ])
      )
    );
  };

  const start = async (jobs: StreamJob[]) => {
    const generation = streams.begin();
    const live = () => streams.isCurrent(generation);
    setActiveCount(jobs.length);
    setCells(
      Object.fromEntries(
        jobs.map((j, i) => [
          j.key,
          { text: '', status: i < MAX_CONCURRENT_STREAMS ? 'streaming' : 'waiting' } as CellState,
        ])
      )
    );
    const queue = [...jobs];
    const startNext = async (): Promise<void> => {
      const job = live() ? queue.shift() : undefined;
      if (!job) return;
      setCells((prev) => {
        const cell = prev[job.key];
        return cell?.status === 'waiting'
          ? { ...prev, [job.key]: { ...cell, status: 'streaming' } }
          : prev;
      });
      await open(job);
    };

    // Each stream is adopted as soon as it starts, not after every start
    // settles, so Stop reaches it. If one fails to start (e.g. hitting the
    // per-sender concurrency cap), the others still run and remain cancellable,
    // and the failed cell shows an error instead of stranding the UI in "Stop".
    const open = async ({ key, cfg, spec }: StreamJob): Promise<void> => {
      let handle: Awaited<ReturnType<typeof streamLlm>>;
      try {
        handle = await streamLlm(spec, {
          onChunk: (ev) => {
            if (!live()) return;
            if (ev.type === 'delta') {
              queueDelta(key, ev.text);
              return;
            }
            setCells((prev) => {
              const next = applyCellEvent(prev[key], ev, cfg);
              return next ? { ...prev, [key]: next } : prev;
            });
          },
          onEnd: (reason) => {
            if (!live()) return;
            // Apply any buffered tail before finalising the cell status.
            flushDeltas();
            setActiveCount((c) => Math.max(0, c - 1));
            setCells((prev) => {
              const cell = prev[key];
              if (!cell) return prev;
              return {
                ...prev,
                [key]: {
                  ...cell,
                  status: finalCellStatus(cell.status, reason),
                  ...(reason === 'cancelled' && cell.status !== 'error'
                    ? { error: 'Stopped before completion' }
                    : {}),
                },
              };
            });
            void startNext();
          },
        });
      } catch (cause) {
        if (!live()) return;
        // Stream never started: surface the error and release its activeCount slot.
        setActiveCount((c) => Math.max(0, c - 1));
        const message = cause instanceof Error ? cause.message : String(cause);
        setCells((prev) => ({
          ...prev,
          [key]: { ...(prev[key] ?? { text: '' }), status: 'error', error: message },
        }));
        await startNext();
        return;
      }
      // Stopped, unmounted or superseded while starting: cancel it now.
      streams.adopt(generation, handle);
    };
    await Promise.all(jobs.slice(0, MAX_CONCURRENT_STREAMS).map(startNext));
  };

  return { cells, activeCount, start, stop };
}
