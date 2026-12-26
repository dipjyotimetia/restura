import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSettingsSection } from '@/hooks/useSettingsSection';

describe('useSettingsSection', () => {
  beforeEach(() => window.history.replaceState(null, '', '#/'));

  it('opens on the section a link names, and ignores one that does not exist', () => {
    window.history.replaceState(null, '', '#/?settings=proxy');
    const { result, unmount } = renderHook(() => useSettingsSection());
    expect(result.current).toMatchObject({ open: true, section: 'proxy' });
    unmount();

    window.history.replaceState(null, '', '#/?settings=nope');
    const second = renderHook(() => useSettingsSection());
    expect(second.result.current).toMatchObject({ open: false, section: null });
  });

  it('writes the section to the URL and keeps the other choices there', () => {
    window.history.replaceState(null, '', '#/?panel=history');
    const { result } = renderHook(() => useSettingsSection());
    act(() => result.current.openSettings('shortcuts'));
    expect(window.location.hash).toBe('#/?panel=history&settings=shortcuts');
    act(() => result.current.closeSettings());
    expect(window.location.hash).toBe('#/?panel=history');
    // Still named while the drawer animates shut.
    expect(result.current).toMatchObject({ open: false, section: 'shortcuts' });
  });

  it('keeps the route, so settings open over the AI Lab too', () => {
    window.history.replaceState(null, '', '#/ai-lab');
    const { result } = renderHook(() => useSettingsSection());
    act(() => result.current.openSettings('general'));
    expect(window.location.hash).toBe('#/ai-lab?settings=general');
  });
});
