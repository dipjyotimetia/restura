import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { appendedVersion, useStickToBottom } from '../useStickToBottom';

function scrollableEl(): HTMLDivElement {
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollHeight', { value: 1000, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
  el.scrollTop = 0;
  return el;
}

describe('useStickToBottom (T-9)', () => {
  it('offers "Jump to latest" when rows keep arriving at a constant (capped) row count', () => {
    const { result, rerender } = renderHook(({ v }) => useStickToBottom<HTMLDivElement>(v), {
      initialProps: { v: appendedVersion(1000, 0) },
    });
    const el = scrollableEl();
    result.current.ref.current = el;
    el.scrollTop = 0; // scrolled up, of 1000
    act(() => result.current.onScroll());

    // The log is full: length stays 1000, droppedCount grows with every append.
    rerender({ v: appendedVersion(1000, 1) });

    expect(result.current.showJump).toBe(true);
  });

  it('follows the stream while at the bottom even at the cap', () => {
    const { result, rerender } = renderHook(({ v }) => useStickToBottom<HTMLDivElement>(v), {
      initialProps: { v: appendedVersion(1000, 0) },
    });
    const el = scrollableEl();
    result.current.ref.current = el;

    rerender({ v: appendedVersion(1000, 5) });

    expect(el.scrollTop).toBe(1000);
    expect(result.current.showJump).toBe(false);
  });

  it('goes to the end when the log element is mounted again while following', () => {
    const { result } = renderHook(() => useStickToBottom<HTMLDivElement>(5));
    result.current.ref.current = scrollableEl();
    result.current.ref.current = null; // panel hidden

    const shownAgain = scrollableEl();
    result.current.ref.current = shownAgain;

    expect(shownAgain.scrollTop).toBe(1000);
  });

  it('leaves a remounted log alone once the reader has scrolled up', () => {
    const { result } = renderHook(() => useStickToBottom<HTMLDivElement>(5));
    const el = scrollableEl();
    result.current.ref.current = el;
    el.scrollTop = 0;
    act(() => result.current.onScroll());

    const shownAgain = scrollableEl();
    result.current.ref.current = shownAgain;

    expect(shownAgain.scrollTop).toBe(0);
  });

  it('treats version 0 as a cleared log and resumes following', () => {
    const { result, rerender } = renderHook(({ v }) => useStickToBottom<HTMLDivElement>(v), {
      initialProps: { v: 10 },
    });
    const el = scrollableEl();
    result.current.ref.current = el;
    el.scrollTop = 0;
    act(() => result.current.onScroll());
    rerender({ v: 11 });
    expect(result.current.showJump).toBe(true);

    rerender({ v: 0 });

    expect(result.current.showJump).toBe(false);
  });
});
