import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { readUrlChoice, useUrlChoice, writeUrlChoice } from '@/hooks/useUrlChoice';

const PANELS = ['collections', 'history', 'runs'] as const;
const usePanel = () => useUrlChoice('panel', PANELS, 'collections');

describe('useUrlChoice', () => {
  beforeEach(() => window.history.replaceState(null, '', '#/'));

  it('starts from the URL, so a view survives a refresh', () => {
    window.history.replaceState(null, '', '#/?panel=runs');
    expect(renderHook(usePanel).result.current[0]).toBe('runs');
  });

  it('writes the choice beside the others and leaves the default out', () => {
    window.history.replaceState(null, '', '#/ai-lab?settings=proxy');
    const { result } = renderHook(usePanel);
    act(() => result.current[1]('history'));
    expect(window.location.hash).toBe('#/ai-lab?settings=proxy&panel=history');
    act(() => result.current[1]('collections'));
    expect(window.location.hash).toBe('#/ai-lab?settings=proxy');
  });

  it('adds no Back step', () => {
    const before = window.history.length;
    const { result } = renderHook(usePanel);
    act(() => result.current[1]('history'));
    expect(window.history.length).toBe(before);
  });

  it('ignores a value it does not know', () => {
    window.history.replaceState(null, '', '#/?panel=<script>');
    expect(renderHook(usePanel).result.current[0]).toBe('collections');
  });

  it('keeps two readers in step, and drops a cleared choice', () => {
    const a = renderHook(usePanel);
    const b = renderHook(usePanel);
    act(() => a.result.current[1]('runs'));
    expect(b.result.current[0]).toBe('runs');
    act(() => writeUrlChoice('panel', null));
    expect(a.result.current[0]).toBe('collections');
    expect(readUrlChoice('panel')).toBeNull();
  });
});
