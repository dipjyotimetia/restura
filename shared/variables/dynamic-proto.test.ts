import { describe, expect, it } from 'vitest';
import { applyDynamicVariables } from './dynamic';

describe('applyDynamicVariables inherited property names (H-12)', () => {
  it.each(['valueOf', 'constructor', 'toString', 'hasOwnProperty'])(
    'leaves {{$%s}} untouched',
    (name) => {
      const input = `{{$${name}}}`;
      expect(applyDynamicVariables(input)).toBe(input);
    }
  );
});
