import { describe, expect, it } from 'vitest';
import { groupScripts } from './script-groups';

describe('groupScripts', () => {
  it('sorts scripts by phase and names the phases Restura has no place for', () => {
    expect(
      groupScripts([
        { type: 'before-request', code: 'a()' },
        { type: 'tests', code: 'b()' },
        { type: 'after-response', code: 'c()' },
        { type: 'hooks', code: 'd()' },
        { type: 'unknown', code: 'e()' },
      ])
    ).toEqual({ preRequest: 'a()', test: 'b()', unrecognized: ['after-response', 'hooks'] });
  });

  it('skips entries without inline code, and anything that is not a list', () => {
    expect(
      groupScripts([null, { type: 'tests' }, { type: 'tests', file: { path: 'x.js' } }])
    ).toEqual({ unrecognized: [] });
    expect(groupScripts(undefined)).toEqual({ unrecognized: [] });
  });
});
