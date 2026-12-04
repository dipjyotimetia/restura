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
    result.current.ref.current = scrollableEl();
    act(() => result.current.onScroll()); // scrolled up: scrollTop 0 of 1000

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

  it('treats version 0 as a cleared log and resumes following', () => {
    const { result, rerender } = renderHook(({ v }) => useStickToBottom<HTMLDivElement>(v), {
      initialProps: { v: 10 },
    });
    result.current.ref.current = scrollableEl();
    act(() => result.current.onScroll());
    rerender({ v: 11 });
    expect(result.current.showJump).toBe(true);

    rerender({ v: 0 });

    expect(result.current.showJump).toBe(false);
  });
});
