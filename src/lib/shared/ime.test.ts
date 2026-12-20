import { describe, expect, it } from 'vitest';
import { isImeComposing, isKeyPress } from './ime';

describe('isImeComposing', () => {
  it('is true while the native event is composing', () => {
    expect(isImeComposing({ isComposing: true, keyCode: 13 })).toBe(true);
  });

  it('catches the Safari confirm keydown that reports keyCode 229 after compositionend', () => {
    expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true);
  });

  it('reads through a React synthetic event to its native event', () => {
    expect(isImeComposing({ nativeEvent: { isComposing: true, keyCode: 229 } })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(false);
  });

  it('is false for a plain Enter', () => {
    expect(isImeComposing({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});

describe('isKeyPress', () => {
  it('matches the key outside a composition', () => {
    expect(isKeyPress({ key: 'Enter', isComposing: false, keyCode: 13 }, 'Enter')).toBe(true);
  });

  it('ignores the key while the IME is composing', () => {
    expect(isKeyPress({ key: 'Enter', isComposing: true, keyCode: 229 }, 'Enter')).toBe(false);
    expect(
      isKeyPress({ key: 'Escape', nativeEvent: { isComposing: false, keyCode: 229 } }, 'Escape')
    ).toBe(false);
  });

  it('is false for a different key', () => {
    expect(isKeyPress({ key: 'Tab', isComposing: false, keyCode: 9 }, 'Enter')).toBe(false);
  });
});
