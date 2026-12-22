import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import { type ScriptOutput, scriptOutputText, useShownScriptOutput } from '../scriptOutput';

const entry = (id: string, timestamp: number, message?: string): ConsoleEntry =>
  ({
    id,
    timestamp,
    request: { method: 'GET', url: 'https://x.test', headers: {} },
    response: { body: '' },
    ...(message && { scriptLogs: [{ type: 'log', message, timestamp }] }),
  }) as unknown as ConsoleEntry;

const output = (message: string, timestamp = 1): ScriptOutput => ({
  logs: [{ type: 'log', message, timestamp }],
  tests: [],
});
interface Props {
  list?: ConsoleEntry[];
  selected: string | null;
  live: ScriptOutput;
  tab?: string;
}
const NOTHING: ScriptOutput = { logs: [], tests: [] };

describe('useShownScriptOutput', () => {
  const entries = [entry('new', 200), entry('old', 100, 'captured')];
  const setup = (selected: string | null, live: ScriptOutput) =>
    renderHook(
      (p: Props) => useShownScriptOutput(p.list ?? entries, p.selected, p.live, p.tab ?? 'tab'),
      { initialProps: { selected, live } as Props }
    );

  it("shows the selected request's own output, not the latest send's", () => {
    const { result } = setup('old', output('live', 300));
    expect(result.current.entry?.id).toBe('old');
    expect(result.current.logs[0]?.message).toBe('captured');
  });

  it('shows nothing for a selected request without scripts', () => {
    const { result } = setup('new', output('live'));
    expect(result.current.logs).toEqual([]);
    expect(result.current.entry?.id).toBe('new');
  });

  it('shows live output when nothing is selected', () => {
    expect(setup(null, output('live')).result.current.logs[0]?.message).toBe('live');
  });

  it('shows a new uncaptured result, tests alone included, until a request is selected', () => {
    const { result, rerender } = setup('new', NOTHING);
    const live = { logs: [], tests: [{ name: 'ok', passed: true }] };
    rerender({ selected: 'new', live });
    expect(result.current.entry).toBeUndefined();
    expect(result.current.tests).toHaveLength(1);
    rerender({ selected: 'old', live });
    expect(result.current.entry?.id).toBe('old');
  });

  it('shows the neighbour of a removed request, not the output of the removed one', () => {
    const live = output('from the removed request', 300);
    const { result, rerender } = setup('new', live);
    rerender({ list: [entries[1]!], selected: 'old', live });
    expect(result.current.logs[0]?.message).toBe('captured');
  });

  it('keeps the selected request when the result is its own or another tab opens', () => {
    const { result, rerender } = setup('old', NOTHING);
    rerender({ selected: 'old', live: output('captured', 100) });
    expect(result.current.entry?.id).toBe('old');
    rerender({ selected: 'old', live: output('other tab'), tab: 'tab-2' });
    expect(result.current.entry?.id).toBe('old');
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
