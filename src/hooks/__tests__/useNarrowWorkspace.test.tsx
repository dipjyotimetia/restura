import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import {
  DOCKED_SIDEBAR_NARROW_QUERY,
  NARROW_WORKSPACE_QUERY,
  useNarrowWorkspace,
} from '../useNarrowWorkspace';

const media = vi.hoisted(() => ({ matching: '' }));
vi.mock('../useMediaQuery', () => ({
  useMediaQuery: (query: string) => query === media.matching,
}));

describe('useNarrowWorkspace', () => {
  beforeEach(() => {
    media.matching = '';
    useSettingsStore.getState().updateSettings({ sidebarCollapsed: false });
  });

  it('is false on a wide window', () => {
    expect(renderHook(() => useNarrowWorkspace()).result.current).toBe(false);
  });

  it('is true on a narrow window whatever the sidebar does', () => {
    media.matching = NARROW_WORKSPACE_QUERY;
    useSettingsStore.getState().updateSettings({ sidebarCollapsed: true });
    expect(renderHook(() => useNarrowWorkspace()).result.current).toBe(true);
  });

  it('stacks in the in-between band only while the sidebar is docked', () => {
    media.matching = DOCKED_SIDEBAR_NARROW_QUERY;
    const { result } = renderHook(() => useNarrowWorkspace());
    expect(result.current).toBe(true);
    act(() => {
      useSettingsStore.getState().updateSettings({ sidebarCollapsed: true });
    });
    expect(result.current).toBe(false);
  });
});
