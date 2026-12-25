import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryItem, HttpRequest } from '@/types';
import { useHistoryStore } from '../../useHistoryStore';
import { useSettingsStore } from '../../useSettingsStore';
import { capHistory } from '../capHistory';
import { trimHistoryWhenCapIsLowered } from '../historyCap';

const request: HttpRequest = {
  id: 'r',
  name: 'r',
  type: 'http',
  method: 'GET',
  url: 'https://api.test',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};
const items = (count: number): HistoryItem[] =>
  Array.from({ length: count }, (_, n) => ({
    id: `h${n}`,
    request,
    timestamp: count - n,
  }));
const setCap = (maxHistoryItems: number) =>
  useSettingsStore.getState().updateSettings({ maxHistoryItems });
const count = () => useHistoryStore.getState().history.length;

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  setCap(1000);
  useHistoryStore.setState({ history: items(200), favorites: ['h150'] });
  stop = trimHistoryWhenCapIsLowered();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe('lowering "Max history items"', () => {
  it('deletes the oldest entries without waiting for a send, but no favorite', () => {
    setCap(20);
    vi.advanceTimersByTime(5_000);
    expect(count()).toBe(21);
    expect(useHistoryStore.getState().favorites).toEqual(['h150']);
  });

  it('ignores a number passed through on the way to a higher one', () => {
    setCap(50); // typing "500"
    vi.advanceTimersByTime(4_000);
    setCap(500);
    vi.advanceTimersByTime(60_000);
    expect(count()).toBe(200);
  });

  it('leaves history alone when another setting changes, or after it stopped', () => {
    useSettingsStore.getState().updateSettings({ theme: 'light' });
    vi.advanceTimersByTime(60_000);
    setCap(10);
    stop();
    vi.advanceTimersByTime(60_000);
    expect(count()).toBe(200);
  });

  it('keeps 100 entries when settings hold no number, and always at least one', () => {
    expect(capHistory(items(150), [], undefined).history).toHaveLength(100);
    expect(capHistory(items(3), ['gone'], 0)).toEqual({ history: [items(3)[0]], favorites: [] });
  });
});
