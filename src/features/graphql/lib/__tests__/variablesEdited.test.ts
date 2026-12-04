import { describe, expect, it } from 'vitest';
import { areVariablesEdited, markVariablesEdited } from '../variablesEdited';

describe('variablesEdited', () => {
  it('remembers tabs whose variables were hand-edited', () => {
    expect(areVariablesEdited('tab-a')).toBe(false);
    markVariablesEdited('tab-a');
    expect(areVariablesEdited('tab-a')).toBe(true);
    expect(areVariablesEdited('tab-b')).toBe(false);
  });

  it('ignores a missing tab id', () => {
    markVariablesEdited(undefined);
    expect(areVariablesEdited(undefined)).toBe(false);
  });
});
