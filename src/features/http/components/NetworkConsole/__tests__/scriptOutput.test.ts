import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { type ConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';
import {
  isCapturedOn,
  type ScriptOutput,
  scriptOutputText,
  shownScriptOutput,
  useLiveScriptsNewer,
} from '../scriptOutput';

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
const NOTHING: ScriptOutput = { logs: [], tests: [] };
const TESTS_ONLY: ScriptOutput = { logs: [], tests: [{ name: 'ok', passed: true }] };

describe('shown script output', () => {
  const entries = [entry('new', 200), entry('old', 100, 'captured')];
  const select = (selectedEntryId: string | null) => useConsoleStore.setState({ selectedEntryId });
  const setup = (live: ScriptOutput) =>
    renderHook(
      (p: ScriptOutput) => {
        const newer = useLiveScriptsNewer(p.logs, p.tests);
        const { entries: list, selectedEntryId } = useConsoleStore();
        return shownScriptOutput(list, selectedEntryId, p, newer);
      },
      { initialProps: live }
    );
  beforeEach(() => {
    useConsoleStore.setState({ entries, selectedEntryId: 'old' });
    useRequestStore.setState({ activeTabId: 'tab' });
  });

  it("shows the selected request's own output, not the latest send's", () => {
    const { result } = setup(output('live', 300));
    expect(result.current.entry?.id).toBe('old');
    expect(result.current.logs[0]?.message).toBe('captured');
  });

  it('shows nothing for a selected request without scripts', () => {
    select('new');
    const { result } = setup(output('live'));
    expect(result.current.logs).toEqual([]);
    expect(result.current.entry?.id).toBe('new');
  });

  it('shows live output when nothing is selected', () => {
    select(null);
    expect(setup(output('live')).result.current.logs[0]?.message).toBe('live');
  });

  it('shows a new uncaptured result, tests alone included, until a request is selected', () => {
    const { result, rerender } = setup(NOTHING);
    rerender(TESTS_ONLY);
    expect(result.current.entry).toBeUndefined();
    expect(result.current.tests).toHaveLength(1);
    act(() => select('new'));
    expect(result.current.entry?.id).toBe('new');
  });

  it('shows the neighbour of a removed request, not the output of the removed one', () => {
    select('new');
    const { result } = setup(output('from the removed request', 300));
    act(() => useConsoleStore.setState({ entries: [entries[1]!], selectedEntryId: 'old' }));
    expect(result.current.logs[0]?.message).toBe('captured');
  });

  it('keeps the selected request when the result is its own or another tab opens', () => {
    const { result, rerender } = setup(NOTHING);
    rerender(output('captured', 100));
    expect(result.current.entry?.id).toBe('old');
    act(() => useRequestStore.setState({ activeTabId: 'tab-2' }));
    expect(result.current.entry?.id).toBe('old');
  });
});

it('tells whether live output is already on a request', () => {
  expect(isCapturedOn(undefined, NOTHING)).toBe(false);
  expect(isCapturedOn(entry('plain', 1), NOTHING)).toBe(true);
  expect(isCapturedOn(entry('plain', 1), TESTS_ONLY)).toBe(false);
});

it('takes a result without tests as nothing new', () => {
  const { result, rerender } = renderHook(({ logs }) => useLiveScriptsNewer(logs, undefined), {
    initialProps: { logs: [] as ScriptOutput['logs'] },
  });
  rerender({ logs: [] });
  expect(result.current).toBe(false);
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
