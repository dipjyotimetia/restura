import { fireEvent, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSendShortcut } from './useSendShortcut';

describe('useSendShortcut', () => {
  it('runs the current action on Cmd/Ctrl+Enter only', () => {
    const { result } = renderHook(() => useSendShortcut());
    const action = vi.fn();
    result.current.current = action;

    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('does nothing without an action, or when another handler already claimed the key', () => {
    const { result } = renderHook(() => useSendShortcut());
    const unclaimed = new KeyboardEvent('keydown', {
      key: 'Enter',
      metaKey: true,
      cancelable: true,
    });
    window.dispatchEvent(unclaimed);
    expect(unclaimed.defaultPrevented).toBe(false);

    const action = vi.fn();
    result.current.current = action;
    const claimed = new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, cancelable: true });
    claimed.preventDefault();
    window.dispatchEvent(claimed);
    expect(action).not.toHaveBeenCalled();
  });

  it('stops listening on unmount', () => {
    const { result, unmount } = renderHook(() => useSendShortcut());
    const action = vi.fn();
    result.current.current = action;
    unmount();
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    expect(action).not.toHaveBeenCalled();
  });

  it('ignores Cmd/Ctrl+Enter typed inside a modal dialog but not a popover', () => {
    const { result } = renderHook(() => useSendShortcut());
    const action = vi.fn();
    result.current.current = action;

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const input = document.createElement('input');
    dialog.appendChild(input);
    document.body.appendChild(dialog);
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(action).not.toHaveBeenCalled();

    const popper = document.createElement('div');
    popper.setAttribute('data-radix-popper-content-wrapper', '');
    popper.appendChild(dialog);
    document.body.appendChild(popper);
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(action).toHaveBeenCalledTimes(1);
    popper.remove();
  });
});
