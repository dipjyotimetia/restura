import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EvalBudget } from './eval-budget';

describe('EvalBudget', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  it('trips the CPU ceiling before the longer wall ceiling', () => {
    const budget = new EvalBudget();
    budget.begin(0);
    vi.setSystemTime(60);
    expect(budget.exceeded(0, 50, 5_000)).toBe(true);
    expect(budget.stoppedAt(5_000)).toBe(50);
  });

  it('does not count host waits against the CPU ceiling', () => {
    const budget = new EvalBudget();
    budget.begin(0);
    vi.setSystemTime(10);
    budget.pause();
    vi.setSystemTime(300);
    expect(budget.cpuMs(300)).toBe(10);
    expect(budget.exceeded(0, 50, 5_000)).toBe(false);
    budget.resume();
    vi.setSystemTime(320);
    expect(budget.cpuMs(320)).toBe(30);
  });

  it('counts work run during a wait, then pauses again', () => {
    const budget = new EvalBudget();
    budget.begin(0);
    budget.pause();
    const result = budget.run(() => {
      vi.setSystemTime(40);
      return 'done';
    });
    expect(result).toBe('done');
    vi.setSystemTime(500);
    expect(budget.cpuMs(500)).toBe(40);
  });

  it('trips the wall ceiling and keeps the first ceiling that stopped it', () => {
    const budget = new EvalBudget();
    budget.begin(0);
    budget.pause();
    vi.setSystemTime(6_000);
    expect(budget.exceeded(0, 50, 5_000)).toBe(true);
    budget.stop(50);
    expect(budget.stoppedAt(1)).toBe(5_000);
  });

  it('does nothing outside an eval', () => {
    const budget = new EvalBudget();
    budget.resume();
    expect(budget.cpuMs(100)).toBe(0);
    expect(budget.run(() => 1)).toBe(1);
    expect(budget.stoppedAt(7)).toBe(7);
  });
});
