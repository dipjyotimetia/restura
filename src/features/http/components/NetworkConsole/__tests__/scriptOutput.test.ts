import { describe, expect, it } from 'vitest';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import { scriptOutputText, shownScriptOutput } from '../scriptOutput';

const entry = (id: string, timestamp: number, message?: string): ConsoleEntry =>
  ({
    id,
    timestamp,
    request: { method: 'GET', url: 'https://x.test', headers: {} },
    response: { body: '' },
    ...(message && { scriptLogs: [{ type: 'log', message, timestamp }] }),
  }) as unknown as ConsoleEntry;

const live = (timestamp: number) => ({
  logs: [{ type: 'log' as const, message: 'live', timestamp }],
  tests: [],
});

describe('shownScriptOutput', () => {
  const entries = [entry('new', 200), entry('old', 100, 'captured')];

  it("shows the selected request's own output, not the latest send's", () => {
    const shown = shownScriptOutput(entries, 'old', live(190));
    expect(shown.entry?.id).toBe('old');
    expect(shown.logs[0]?.message).toBe('captured');
  });

  it('shows nothing for a selected request without scripts', () => {
    const shown = shownScriptOutput(entries, 'new', live(190));
    expect(shown.logs).toEqual([]);
    expect(shown.entry?.id).toBe('new');
  });

  it('shows live output while it is newer than every captured request', () => {
    const shown = shownScriptOutput(entries, 'old', live(300));
    expect(shown.entry).toBeUndefined();
    expect(shown.logs[0]?.message).toBe('live');
  });

  it('shows live output when nothing is selected', () => {
    expect(shownScriptOutput(entries, null, live(1)).logs[0]?.message).toBe('live');
  });
});

it('formats tests and logs as text', () => {
  expect(
    scriptOutputText({
      logs: [{ type: 'warn', message: 'careful', timestamp: 1 }],
      tests: [
        { name: 'ok', passed: true },
        { name: 'bad', passed: false, error: 'expected 1' },
      ],
    })
  ).toBe('PASS ok\nFAIL bad: expected 1\n[warn] careful');
});
