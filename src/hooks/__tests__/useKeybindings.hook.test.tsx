import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock('@/lib/shared/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/platform')>()),
  isMac: () => platform.mac,
}));

import { __test, type Keybinding, useKeybindings } from '../useKeybindings';

beforeEach(() => {
  platform.mac = false;
});
afterEach(() => vi.unstubAllGlobals());

const press = (init: KeyboardEventInit & { key: string }, target: Element | Window = window) =>
  fireEvent.keyDown(target, init);

describe('useKeybindings dispatch', () => {
  it('runs the first matching binding only and prevents the default', () => {
    const first = vi.fn();
    const second = vi.fn();
    renderHook(() =>
      useKeybindings([
        { combo: 'mod+s', handler: first },
        { combo: 'mod+s', handler: second },
      ])
    );
    const notPrevented = press({ key: 's', ctrlKey: true });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(notPrevented).toBe(false);
  });

  it('skips a disabled binding and falls through to the next match', () => {
    const disabled = vi.fn();
    const fallback = vi.fn();
    renderHook(() =>
      useKeybindings([
        { combo: 'mod+s', handler: disabled, enabled: false },
        { combo: 'mod+s', handler: fallback },
      ])
    );
    press({ key: 's', ctrlKey: true });
    expect(disabled).not.toHaveBeenCalled();
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('leaves the default alone when preventDefault is false', () => {
    const handler = vi.fn();
    renderHook(() => useKeybindings([{ combo: 'mod+s', handler, preventDefault: false }]));
    const notPrevented = press({ key: 's', ctrlKey: true });
    expect(handler).toHaveBeenCalled();
    expect(notPrevented).toBe(true);
  });

  it('ignores keys typed into an input unless the binding allows it', () => {
    const blocked = vi.fn();
    const allowed = vi.fn();
    renderHook(() =>
      useKeybindings([
        { combo: 'mod+b', handler: blocked },
        { combo: 'mod+k', handler: allowed, allowInInput: true },
      ])
    );
    const input = document.createElement('input');
    document.body.appendChild(input);
    press({ key: 'b', ctrlKey: true }, input);
    press({ key: 'k', ctrlKey: true }, input);
    input.remove();
    expect(blocked).not.toHaveBeenCalled();
    expect(allowed).toHaveBeenCalledTimes(1);
  });

  it('uses the latest handlers without rebinding, and stops listening on unmount', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ handler }: { handler: Keybinding['handler'] }) =>
        useKeybindings([{ combo: 'mod+s', handler }]),
      { initialProps: { handler: first } }
    );
    rerender({ handler: second });
    press({ key: 's', ctrlKey: true });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    unmount();
    press({ key: 's', ctrlKey: true });
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('comboMatches platform and modifiers', () => {
  const { comboMatches } = __test;
  const ev = (init: KeyboardEventInit & { key: string }) => new KeyboardEvent('keydown', init);

  it('treats Cmd as mod on desktop macOS even when navigator is not a Mac', () => {
    platform.mac = true;
    expect(comboMatches('mod+s', ev({ key: 's', metaKey: true }))).toBe(true);
    expect(comboMatches('mod+s', ev({ key: 's', ctrlKey: true }))).toBe(false);
  });

  it('falls back to Ctrl/Meta when there is no navigator at all', () => {
    vi.stubGlobal('navigator', undefined);
    expect(comboMatches('mod+s', ev({ key: 's', ctrlKey: true }))).toBe(true);
  });

  it('copes with a navigator that reports no user agent', () => {
    vi.stubGlobal('navigator', {});
    expect(comboMatches('mod+s', ev({ key: 's', ctrlKey: true }))).toBe(true);
  });

  it('treats iPad / iPhone user agents as Mac', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' });
    expect(comboMatches('mod+s', ev({ key: 's', metaKey: true }))).toBe(true);
    expect(comboMatches('mod+s', ev({ key: 's', ctrlKey: true }))).toBe(false);
  });

  it('requires Alt only when the combo asks for it', () => {
    expect(comboMatches('mod+alt+x', ev({ key: 'x', ctrlKey: true }))).toBe(false);
    expect(comboMatches('mod+alt+x', ev({ key: 'x', ctrlKey: true, altKey: true }))).toBe(true);
  });

  it('rejects a physical-key combo when an unrequested Alt is held', () => {
    expect(
      comboMatches('mod+keyw', ev({ key: 'w', code: 'KeyW', ctrlKey: true, altKey: true }))
    ).toBe(false);
    expect(comboMatches('mod+keyw', ev({ key: 'w', code: 'KeyW', ctrlKey: true }))).toBe(true);
  });
});

describe('useKeybindings modal guard', () => {
  it('skips bindings while a modal dialog is open unless allowInModal is set', () => {
    const blocked = vi.fn();
    const allowed = vi.fn();
    renderHook(() =>
      useKeybindings([
        { combo: 'mod+s', handler: blocked },
        { combo: 'mod+b', handler: allowed, allowInModal: true },
      ])
    );
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-state', 'open');
    document.body.appendChild(dialog);
    const notPrevented = press({ key: 's', ctrlKey: true });
    press({ key: 'b', ctrlKey: true });
    expect(blocked).not.toHaveBeenCalled();
    expect(notPrevented).toBe(true);
    expect(allowed).toHaveBeenCalledTimes(1);

    // A non-modal Radix popover (role=dialog inside a popper wrapper) does not block.
    const popper = document.createElement('div');
    popper.setAttribute('data-radix-popper-content-wrapper', '');
    popper.appendChild(dialog);
    document.body.appendChild(popper);
    press({ key: 's', ctrlKey: true });
    expect(blocked).toHaveBeenCalledTimes(1);
    popper.remove();
  });
});
