import { isElectron, isMac } from './platform';

/**
 * Single source of truth for app keyboard shortcuts: the handlers in the route
 * register these combos, and the Settings shortcut sheet and command-palette
 * hints render them, so labels can't drift from bindings again.
 *
 * Combos use the `useKeybindings` grammar ('mod+k', 'alt+shift+keyt', …).
 * Physical-key tokens (keyw, digit1, bracketright) match `KeyboardEvent.code`
 * so Option/Alt combos work on macOS, where Option+W types '∑'.
 *
 * Desktop and web differ on purpose: the browser keeps ⌘W/⌘T/⌘N/Ctrl+Tab/⌘1–9
 * for itself, so the web build uses Alt-based equivalents. A null combo means
 * the shortcut isn't offered on that platform.
 */

export type ShortcutGroup = 'General' | 'Request' | 'Tabs';

export interface ShortcutDef {
  id: string;
  label: string;
  group: ShortcutGroup;
  desktop: string | null;
  web: string | null;
  /** Display-only suffix for a family of combos, e.g. '1–9' for digit1…digit9. */
  range?: string;
}

export const SHORTCUTS: readonly ShortcutDef[] = [
  {
    id: 'palette',
    label: 'Open command palette',
    group: 'General',
    desktop: 'mod+k',
    web: 'mod+k',
  },
  {
    id: 'shortcuts',
    label: 'Show keyboard shortcuts',
    group: 'General',
    desktop: 'mod+/',
    web: 'mod+/',
  },
  { id: 'settings', label: 'Open settings', group: 'General', desktop: 'mod+,', web: 'mod+,' },
  {
    id: 'toggle-sidebar',
    label: 'Toggle sidebar',
    group: 'General',
    desktop: 'mod+b',
    web: 'mod+b',
  },
  {
    id: 'toggle-console',
    label: 'Toggle console',
    group: 'General',
    desktop: 'mod+shift+c',
    // Ctrl/Cmd+Shift+C is the browser's DevTools element picker.
    web: 'alt+shift+keyc',
  },
  {
    id: 'import',
    label: 'Import collection',
    group: 'General',
    desktop: 'mod+i',
    web: null,
  },
  {
    id: 'send',
    label: 'Send or cancel request',
    group: 'Request',
    desktop: 'mod+enter',
    web: 'mod+enter',
  },
  {
    id: 'save',
    label: 'Save request to collection',
    group: 'Request',
    desktop: 'mod+s',
    web: 'mod+s',
  },
  {
    id: 'sub-tab',
    label: 'Switch request section',
    group: 'Request',
    desktop: 'alt+digit1',
    web: 'alt+digit1',
    range: '1–6',
  },
  { id: 'new-tab', label: 'New request', group: 'Tabs', desktop: 'mod+n', web: 'alt+keyn' },
  { id: 'close-tab', label: 'Close tab', group: 'Tabs', desktop: 'mod+keyw', web: 'alt+keyw' },
  {
    id: 'reopen-tab',
    label: 'Reopen closed tab',
    group: 'Tabs',
    desktop: 'mod+shift+keyt',
    web: 'alt+shift+keyt',
  },
  {
    id: 'next-tab',
    label: 'Next tab',
    group: 'Tabs',
    desktop: 'ctrl+tab',
    web: 'alt+bracketright',
  },
  {
    id: 'prev-tab',
    label: 'Previous tab',
    group: 'Tabs',
    desktop: 'ctrl+shift+tab',
    web: 'alt+bracketleft',
  },
  {
    id: 'move-tab-left',
    label: 'Move tab left',
    group: 'Tabs',
    desktop: 'mod+shift+pageup',
    // Ctrl+Shift+PageUp is the browser's own "move tab" — use Alt on web.
    web: 'alt+shift+pageup',
  },
  {
    id: 'move-tab-right',
    label: 'Move tab right',
    group: 'Tabs',
    desktop: 'mod+shift+pagedown',
    web: 'alt+shift+pagedown',
  },
  {
    id: 'jump-tab',
    label: 'Go to tab',
    group: 'Tabs',
    desktop: 'mod+digit1',
    web: null,
    range: '1–9',
  },
];

export function shortcutCombo(id: string, electron: boolean): string | null {
  const def = SHORTCUTS.find((s) => s.id === id);
  if (!def) return null;
  return electron ? def.desktop : def.web;
}

const NAMED_KEYS: Record<string, string> = {
  enter: '↵',
  tab: 'Tab',
  bracketright: ']',
  bracketleft: '[',
  pageup: 'PgUp',
  pagedown: 'PgDn',
};

/** Render a combo as key caps, e.g. ['⌘', '⇧', 'T'] on macOS or ['Ctrl', 'Shift', 'T']. */
export function formatCombo(combo: string, mac: boolean, range?: string): string[] {
  const parts = combo.toLowerCase().split('+');
  const keys = parts.map((part) => {
    if (part === 'mod') return mac ? '⌘' : 'Ctrl';
    if (part === 'ctrl') return mac ? '⌃' : 'Ctrl';
    if (part === 'shift') return mac ? '⇧' : 'Shift';
    if (part === 'alt') return mac ? '⌥' : 'Alt';
    if (part in NAMED_KEYS) return NAMED_KEYS[part] as string;
    const physical = /^(?:key([a-z])|digit(\d))$/.exec(part);
    if (physical) return (physical[1] ?? physical[2] ?? '').toUpperCase();
    return part.length === 1 ? part.toUpperCase() : part;
  });
  if (range) keys[keys.length - 1] = range;
  return keys;
}

/**
 * Shortcut-sheet rows for the current platform, grouped, skipping unavailable
 * ones and the one that opens the sheet itself.
 */
export function shortcutSheet(
  electron: boolean,
  mac: boolean
): Array<{ title: ShortcutGroup; shortcuts: Array<{ keys: string[]; description: string }> }> {
  const groups: ShortcutGroup[] = ['General', 'Request', 'Tabs'];
  return groups.map((title) => ({
    title,
    shortcuts: SHORTCUTS.filter((s) => s.group === title && s.id !== 'shortcuts').flatMap((s) => {
      const combo = electron ? s.desktop : s.web;
      return combo ? [{ keys: formatCombo(combo, mac, s.range), description: s.label }] : [];
    }),
  }));
}

/** Inline label for a Cmd/Ctrl combo: '⌘K' on macOS, 'Ctrl+K' elsewhere. */
export function modLabel(key: string, mac: boolean = isMac()): string {
  return mac ? `⌘${key}` : `Ctrl+${key}`;
}

/** Key caps for a registry shortcut on the current platform, for `Kbd` chips. */
export function shortcutKeys(id: string): string[] | undefined {
  const combo = shortcutCombo(id, isElectron());
  return combo ? formatCombo(combo, isMac()) : undefined;
}

/** Display label for a registry shortcut on the current platform (e.g. "⌘⇧C", "Alt+Shift+C"). */
export function shortcutHint(id: string): string | undefined {
  const combo = shortcutCombo(id, isElectron());
  return combo ? formatCombo(combo, isMac()).join(isMac() ? '' : '+') : undefined;
}
