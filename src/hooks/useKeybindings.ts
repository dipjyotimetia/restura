import { useEffect, useRef } from 'react';
import { isMac } from '@/lib/shared/platform';

/**
 * Central keyboard-shortcut registry. Replaces ad-hoc `window.addEventListener`
 * blocks scattered across components so combos live in one place and share a
 * single listener + consistent input-focus scoping.
 *
 * `combo` grammar: parts joined by '+', case-insensitive. `mod` = ⌘ on macOS /
 * Ctrl elsewhere. Examples: 'mod+s', 'mod+shift+c', 'mod+,', 'mod+/'. Physical-key
 * tokens (`keyw`, `digit1`, `bracketright`) match `KeyboardEvent.code`; `ctrl`
 * is the literal Control key on every OS.
 */
export interface Keybinding {
  combo: string;
  handler: (e: KeyboardEvent) => void;
  /** Skip this binding when false (lets callers gate on state). Default true. */
  enabled?: boolean;
  /**
   * Fire even when focus is in an <input>/<textarea>/contenteditable. Default
   * false — important for future single-key shortcuts. App-level combos that
   * should work while typing (save, toggle sidebar) set this true.
   */
  allowInInput?: boolean;
  /** preventDefault on match. Default true. */
  preventDefault?: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true
  );
}

/** macOS in Electron, or a Mac browser (where `isMac()` is false on web). */
function onMac(): boolean {
  if (isMac()) return true;
  return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform ?? '');
}

function comboMatches(combo: string, e: KeyboardEvent): boolean {
  const parts = combo.toLowerCase().split('+');
  const key = parts[parts.length - 1] ?? '';
  const needCtrl = parts.includes('ctrl');
  const needMod = parts.includes('mod') || needCtrl;
  const needShift = parts.includes('shift');
  const needAlt = parts.includes('alt');
  // `mod` is Cmd on macOS (Ctrl+B/K there are text-editing keys and Monaco
  // chords) and Ctrl elsewhere. `ctrl` is always the literal Control key.
  const hasMod = needCtrl ? e.ctrlKey : onMac() ? e.metaKey : e.ctrlKey || e.metaKey;
  if (needMod !== hasMod) return false;
  // `ctrl` means the literal Control key on every OS (e.g. Ctrl+Tab on macOS,
  // where Cmd+Tab is the app switcher).
  if (needCtrl && !e.ctrlKey) return false;
  // Require shift/alt only when the combo asks for them; don't reject when they
  // happen to be held otherwise. This keeps punctuation combos (e.g. mod+/ ,
  // mod+, ) working on layouts where the key itself requires Shift.
  if (needShift && !e.shiftKey) return false;
  if (needAlt && !e.altKey) return false;
  // Physical-key tokens (keyw, digit1, bracketright) compare KeyboardEvent.code,
  // so Alt/Option combos still match on macOS where Option+W types '∑'.
  if (/^(?:key[a-z]|digit\d|bracket(?:left|right))$/.test(key)) {
    // An unrequested Alt is a different keystroke here: on Windows, AltGr
    // reports as Ctrl+Alt, so Ctrl+Digit8 would otherwise swallow '[' on
    // German/Nordic layouts.
    if (!needAlt && e.altKey) return false;
    return e.code.toLowerCase() === key;
  }
  return e.key.toLowerCase() === key;
}

export function useKeybindings(bindings: Keybinding[]): void {
  // Latest-bindings ref so handlers see current closures without re-binding
  // the listener (the array identity changes every render).
  const ref = useRef(bindings);
  ref.current = bindings;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      for (const b of ref.current) {
        if (b.enabled === false) continue;
        if (!comboMatches(b.combo, e)) continue;
        if (!b.allowInInput && isEditableTarget(e.target)) continue;
        if (b.preventDefault !== false) e.preventDefault();
        b.handler(e);
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

// Exported for unit testing.
export const __test = { comboMatches, isEditableTarget };
