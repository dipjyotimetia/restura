/**
 * True while an input method editor (IME) is composing text, e.g. a Japanese,
 * Chinese or Korean user converting kana to kanji. The Enter that confirms a
 * conversion must not also submit, commit or send (Chrome modern web guidance,
 * "IME-safe enter-to-submit"). `isComposing` covers Chromium and Firefox;
 * Safari fires the confirming keydown after `compositionend`, so it reports
 * `isComposing === false` there and only `keyCode === 229` gives it away.
 */
export function isImeComposing(
  e:
    | Pick<KeyboardEvent, 'isComposing' | 'keyCode'>
    | { nativeEvent: Pick<KeyboardEvent, 'isComposing' | 'keyCode'> }
): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return native.isComposing === true || native.keyCode === 229;
}

/**
 * True when `key` was pressed outside an IME composition: the check every
 * Enter-to-act (and Escape-to-cancel) handler should use instead of a bare
 * `e.key === 'Enter'`, so it never acts on a keystroke the IME owns.
 */
export function isKeyPress(
  e: { key: string } & Parameters<typeof isImeComposing>[0],
  key: string
): boolean {
  return e.key === key && !isImeComposing(e);
}
