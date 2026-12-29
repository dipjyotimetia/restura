import type { ScriptConsoleLine } from '../reporters/types.js';
import type { RunScriptResult } from './scriptRunner.js';

/**
 * A phase's own `console.*` lines. The executor also logs one `✓ name` /
 * `✗ name: error` line per `pm.test` (the app console shows them); those are
 * already reported as assertions, so one such line per assertion is dropped.
 */
function scriptConsoleLines(
  phase: ScriptConsoleLine['phase'],
  result: RunScriptResult | undefined
): ScriptConsoleLine[] {
  if (!result) return [];
  const recorded = new Map<string, number>();
  for (const a of result.assertions) {
    const key = a.skipped
      ? `info\0○ ${a.name} (skipped)`
      : a.passed
        ? `info\0✓ ${a.name}`
        : `error\0✗ ${a.name}: ${a.error}`;
    recorded.set(key, (recorded.get(key) ?? 0) + 1);
  }
  const lines: ScriptConsoleLine[] = [];
  for (const l of result.logs) {
    const key = `${l.type}\0${l.message}`;
    const left = recorded.get(key) ?? 0;
    if (left > 0) {
      recorded.set(key, left - 1);
      continue;
    }
    lines.push({ phase, type: l.type, message: l.message });
  }
  return lines;
}

/**
 * The scripts' `console.*` lines for a request's result (pre-request first),
 * or nothing when the scripts logged none.
 */
export function consoleLogsField(
  pre: RunScriptResult | undefined,
  test: RunScriptResult | undefined
): { consoleLogs?: ScriptConsoleLine[] } {
  const lines = [...scriptConsoleLines('pre-request', pre), ...scriptConsoleLines('test', test)];
  return lines.length > 0 ? { consoleLogs: lines } : {};
}
