import { describe, expect, it } from 'vitest';
import { canShowWhole } from './largeBody';

const MB = 1024 * 1024;

describe('canShowWhole', () => {
  it('needs lines the editor can lay out and a body it can hold', () => {
    expect(canShowWhole('row\n'.repeat(MB))).toBe(true);
    expect(canShowWhole('x'.repeat(2 * MB))).toBe(false);
    expect(canShowWhole(`${'row\n'.repeat(MB)}${'x'.repeat(2 * MB)}\n${'row\n'.repeat(MB)}`)).toBe(
      false
    );
    expect(canShowWhole(`${'x'.repeat(MB - 1)}\n`.repeat(65))).toBe(false);
  });
});
