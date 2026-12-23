import { describe, expect, it } from 'vitest';
import { responseVariablesFromOC, responseVariablesToOC } from './response-variables';

const action = (over: Record<string, unknown> = {}) => ({
  type: 'set-variable',
  phase: 'after-response',
  selector: { expression: 'res.body.token', method: 'jsonq' },
  variable: { name: 'token', scope: 'runtime' },
  ...over,
});

describe('OpenCollection set-variable actions', () => {
  it('reads and writes the shape Bruno saves', () => {
    const { rows, unsupported } = responseVariablesFromOC({ actions: [action()] });
    expect(unsupported).toBe(0);
    expect(rows).toMatchObject([
      { name: 'token', expression: 'res.body.token', scope: 'runtime', enabled: true },
    ]);
    expect(responseVariablesToOC(rows)).toEqual([action()]);
  });

  it('counts actions it cannot run instead of running them wrongly', () => {
    const { rows, unsupported } = responseVariablesFromOC({
      actions: [
        action({ phase: 'before-request' }),
        action({ variable: { name: 'x', scope: 'folder' } }),
        action({ selector: { expression: '$.x', method: 'other' } }),
        null,
      ],
    });
    expect(rows).toEqual([]);
    expect(unsupported).toBe(4);
  });

  it('leaves out blank rows, and the key when none are left', () => {
    expect(
      responseVariablesToOC([
        { id: '1', name: ' ', expression: '', scope: 'runtime', enabled: true },
      ])
    ).toBeUndefined();
    expect(responseVariablesToOC(undefined)).toBeUndefined();
  });
});
