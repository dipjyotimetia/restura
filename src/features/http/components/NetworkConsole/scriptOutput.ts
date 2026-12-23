import { useState } from 'react';
import { sanitizeConsoleText } from '@/lib/shared/console-sanitization';
import {
  type ConsoleEntry,
  type ConsoleLog,
  type ConsoleTest,
  useConsoleStore,
} from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';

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
  // Captured text went through the console's redaction; the live text did not.
  const clean = (text = '') => sanitizeConsoleText(text);
  const key = ({ logs, tests }: ScriptOutput) =>
    JSON.stringify([
      logs.map((log) => log.timestamp),
      tests.map((t) => [clean(t.name), t.passed, clean(t.error)]),
    ]);
  return key({ logs: entry.scriptLogs ?? [], tests: entry.tests ?? [] }) === key(live);
}

/**
 * Whether the live output is newer than the choice made in Network: a script
 * result arrived after the last request was selected or captured. That is a send
 * still running, skipped by its script, or made while capture is paused.
 * Call it where it stays mounted, so a result that arrives while the console is
 * closed counts too.
 */
export function useLiveScriptsNewer(
  logs: readonly ConsoleLog[],
  tests: readonly ConsoleTest[] | undefined
): boolean {
  const selectedEntryId = useConsoleStore((s) => s.selectedEntryId);
  // The live output belongs to the active request tab; switching is not a result.
  const tabId = useRequestStore((s) => s.activeTabId);
  const [seen, setSeen] = useState({ logs, tests, selectedEntryId, tabId, newer: false });
  const reselected = seen.selectedEntryId !== selectedEntryId || seen.tabId !== tabId;
  if (!reselected && seen.logs === logs && seen.tests === tests) return seen.newer;
  const newer = !reselected && (logs.length > 0 || (tests?.length ?? 0) > 0);
  setSeen({ logs, tests, selectedEntryId, tabId, newer });
  return newer;
}

/**
 * Which script output the Scripts tab (and its badge) shows: the selected
 * request's captured output, unless uncaptured live output is newer.
 */
export function shownScriptOutput(
  entries: readonly ConsoleEntry[],
  selectedEntryId: string | null,
  live: ScriptOutput,
  liveIsNewer: boolean
): ShownScriptOutput {
  const selected = entries.find((entry) => entry.id === selectedEntryId);
  if (!selected || (liveIsNewer && !isCapturedOn(selected, live))) return live;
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
