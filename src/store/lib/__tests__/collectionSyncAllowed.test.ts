import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ on: true, listeners: new Set<() => void>() }));
vi.mock('@/lib/shared/feature-flags', async (importOriginal) => {
  const { useEffect, useState } = await import('react');
  return {
    ...(await importOriginal<typeof import('@/lib/shared/feature-flags')>()),
    getFlag: () => flags.on,
    subscribeFlags: (cb: () => void) => {
      flags.listeners.add(cb);
      return () => flags.listeners.delete(cb);
    },
    useFlag: () => {
      const [on, setOn] = useState(flags.on);
      useEffect(() => {
        const cb = () => setOn(flags.on);
        flags.listeners.add(cb);
        return () => void flags.listeners.delete(cb);
      }, []);
      return on;
    },
  };
});

import { useSettingsStore } from '../../useSettingsStore';
import {
  isCollectionSyncAllowed,
  isCollectionSyncOptedIn,
  subscribeCollectionSyncAllowed,
  useCollectionSyncAllowed,
} from '../collectionSyncAllowed';

const setOptIn = (enabled: boolean) =>
  useSettingsStore.getState().updateSettings({ collectionSync: { enabled } });
const setFlag = (on: boolean) => {
  flags.on = on;
  for (const cb of flags.listeners) cb();
};

beforeEach(() => {
  flags.on = true;
  setOptIn(false);
});
afterEach(() => setOptIn(false));

describe('collection sync allowed = opt-in AND kill switch (ADR 0047)', () => {
  it('needs both the opt-in and the flag', () => {
    expect(isCollectionSyncAllowed()).toBe(false);
    setOptIn(true);
    expect(isCollectionSyncOptedIn()).toBe(true);
    expect(isCollectionSyncAllowed()).toBe(true);
    setFlag(false);
    expect(isCollectionSyncOptedIn()).toBe(true);
    expect(isCollectionSyncAllowed()).toBe(false);
  });

  it('the hook follows both', () => {
    const { result } = renderHook(() => useCollectionSyncAllowed());
    expect(result.current).toBe(false);
    act(() => {
      setOptIn(true);
    });
    expect(result.current).toBe(true);
    act(() => {
      setFlag(false);
    });
    expect(result.current).toBe(false);
  });

  it('notifies only when the combined value changes', () => {
    const seen: boolean[] = [];
    const stop = subscribeCollectionSyncAllowed((allowed) => seen.push(allowed));
    setOptIn(true);
    setOptIn(true);
    setFlag(false);
    setFlag(true);
    setOptIn(false);
    stop();
    setOptIn(true);
    expect(seen).toEqual([true, false, true, false]);
  });
});
