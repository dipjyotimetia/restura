import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { showEnvironment, useShownEnvironment } from '../showEnvironment';

it('reaches a manager that loads afterwards and one that is already open, once each', () => {
  const opened = vi.fn();
  window.addEventListener('restura:open-environments', opened);
  showEnvironment('first');
  const onShow = vi.fn();
  const { unmount } = renderHook(() => useShownEnvironment(onShow));
  expect(onShow.mock.calls).toEqual([['first']]);
  showEnvironment('second');
  // Opened from the menu: no environment was asked for.
  window.dispatchEvent(new CustomEvent('restura:open-environments'));
  expect(onShow.mock.calls).toEqual([['first'], ['second']]);
  expect(opened).toHaveBeenCalledTimes(3);
  unmount();
  window.removeEventListener('restura:open-environments', opened);
});
