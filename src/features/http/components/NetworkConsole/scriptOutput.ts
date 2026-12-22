import type { ConsoleEntry, ConsoleLog, ConsoleTest } from '@/store/useConsoleStore';

export interface ScriptOutput {
  logs: ConsoleLog[];
  tests: ConsoleTest[];
}

export interface ShownScriptOutput extends ScriptOutput {
  /** The request the output belongs to. Absent for live output not captured yet. */
  entry?: ConsoleEntry;
}

/**
 * Which script output the Scripts tab (and its badge) shows: the selected
 * request's captured output, so an older request shows its own logs. Live
 * output wins while it is newer than anything captured, i.e. while a send is
 * still running or capture is paused.
 */
export function shownScriptOutput(
  entries: readonly ConsoleEntry[],
  selectedEntryId: string | null,
  live: ScriptOutput
): ShownScriptOutput {
  const selected = entries.find((entry) => entry.id === selectedEntryId);
  if (!selected) return live;
  const newestCapture = entries.reduce((max, entry) => Math.max(max, entry.timestamp), 0);
  const newestLive = live.logs.at(-1)?.timestamp ?? 0;
  if (newestLive > newestCapture) return live;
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
