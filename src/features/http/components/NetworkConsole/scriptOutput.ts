import { useState } from 'react';
import type { ConsoleEntry, ConsoleLog, ConsoleTest } from '@/store/useConsoleStore';

export interface ScriptOutput {
  logs: ConsoleLog[];
  tests: ConsoleTest[];
}

export interface ShownScriptOutput extends ScriptOutput {
  /** The request the output belongs to. Absent for live output not captured yet. */
  entry?: ConsoleEntry;
}

/** The live output is already on a captured request: a send stores both. */
export function isCapturedOn(entry: ConsoleEntry | undefined, live: ScriptOutput): boolean {
  if (!entry) return false;
  const key = ({ logs, tests }: ScriptOutput) =>
    JSON.stringify([logs.map((log) => log.timestamp), tests.map((t) => [t.name, t.passed])]);
  return key({ logs: entry.scriptLogs ?? [], tests: entry.tests ?? [] }) === key(live);
}

/**
 * Which script output the Scripts tab (and its badge) shows. Selecting a request
 * shows its own captured output. A script result that arrives afterwards and is
 * on no captured request (a send still running, skipped by its script, or made
 * while capture is paused) takes over until a request is selected or captured.
 */
export function useShownScriptOutput(
  entries: readonly ConsoleEntry[],
  selectedEntryId: string | null,
  live: ScriptOutput,
  /** The request tab `live` belongs to: switching tabs is not a new result. */
  liveTabId: string | null
): ShownScriptOutput {
  const [seen, setSeen] = useState({ live, selectedEntryId, liveTabId, followLive: false });
  let { followLive } = seen;
  if (
    seen.live !== live ||
    seen.selectedEntryId !== selectedEntryId ||
    seen.liveTabId !== liveTabId
  ) {
    if (seen.selectedEntryId !== selectedEntryId || seen.liveTabId !== liveTabId) {
      followLive = false;
    } else {
      followLive = live.logs.length > 0 || live.tests.length > 0;
    }
    setSeen({ live, selectedEntryId, liveTabId, followLive });
  }
  const selected = entries.find((entry) => entry.id === selectedEntryId);
  if (!selected || (followLive && !isCapturedOn(selected, live))) return live;
  return { logs: selected.scriptLogs ?? [], tests: selected.tests ?? [], entry: selected };
}

/** Plain text of the shown output, for the clipboard. */
export function scriptOutputText({ logs, tests }: ScriptOutput): string {
  return [
    ...tests.map(
      (test) =>
        `${test.passed ? 'PASS' : 'FAIL'} ${test.name}${test.error ? `: ${test.error}` : ''}`
    ),
    ...logs.map((log) => `[${log.type}] ${log.message}`),
  ].join('\n');
}
