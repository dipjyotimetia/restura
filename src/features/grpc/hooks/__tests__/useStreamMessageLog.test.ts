import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import { createDefaultGrpcRequest } from '../../protocolMeta';
import { useStreamMessageLog } from '../useStreamMessageLog';

const first = 'tab-1';
const second = 'tab-2';

beforeEach(() => {
  const request = createDefaultGrpcRequest();
  useRequestStore.setState({
    tabs: [first, second].map((id) => ({ id, request, isDirty: false })),
    activeTabId: first,
  });
});

describe('useStreamMessageLog', () => {
  it('appends, replaces with a finished window (dropped defaults to 0) and resets', () => {
    const { result } = renderHook(() => useStreamMessageLog(first));
    act(() => result.current.append(first, 'a'));
    act(() => result.current.append(first, 'b'));
    expect(result.current.messages).toEqual(['a', 'b']);
    act(() => result.current.replace(first, ['x'], 4));
    expect(result.current).toMatchObject({ messages: ['x'], dropped: 4 });
    act(() => result.current.replace(first, ['y']));
    expect(result.current).toMatchObject({ messages: ['y'], dropped: 0 });
    act(() => result.current.reset(first));
    expect(result.current).toMatchObject({ messages: [], dropped: 0 });
  });

  it('keeps one log per tab, and drops the log of a closed tab', () => {
    const { result, rerender } = renderHook(({ tab }) => useStreamMessageLog(tab), {
      initialProps: { tab: first },
    });
    act(() => result.current.append(first, 'one'));
    rerender({ tab: second });
    expect(result.current.messages).toEqual([]);
    act(() => result.current.append(first, 'late'));
    act(() => result.current.append(second, 'two'));
    expect(result.current.messages).toEqual(['two']);
    rerender({ tab: first });
    expect(result.current.messages).toEqual(['one', 'late']);

    act(() =>
      useRequestStore.setState((s) => ({ tabs: s.tabs.filter((tab) => tab.id !== first) }))
    );
    act(() => result.current.append(second, 'three'));
    expect(result.current.messages).toEqual([]);
  });
});
