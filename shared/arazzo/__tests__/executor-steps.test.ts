import { describe, expect, it } from 'vitest';
import type { ArazzoWorkflow } from '../document';
import { actionTarget, evaluateOutputs, resolveAddress, stepKind } from '../executor-steps';
import type { ArazzoRuntimeContext } from '../expression';
import type { ArazzoMessageTarget } from '../sources';

function ctx(inputs: Record<string, unknown> = {}): ArazzoRuntimeContext {
  return { inputs, outputs: {}, steps: {}, workflows: {}, sourceDescriptions: {} };
}

const workflow: ArazzoWorkflow = {
  workflowId: 'w',
  steps: [{ stepId: 'a' }, { stepId: 'b' }],
};

const receive: ArazzoMessageTarget = {
  kind: 'message',
  source: 's',
  action: 'receive',
  protocol: 'kafka',
  serverUrl: 'kafka://localhost:9092',
  address: 'topic',
  requiresAuth: false,
};

describe('stepKind', () => {
  it('classifies workflow, message and http steps', () => {
    expect(stepKind({ stepId: 'x', workflowId: 'other' }, undefined)).toBe('workflow');
    expect(stepKind({ stepId: 'x' }, receive)).toBe('receive');
    expect(stepKind({ stepId: 'x' }, { ...receive, action: 'send' })).toBe('send');
    expect(stepKind({ stepId: 'x' }, undefined)).toBe('http');
  });
});

describe('evaluateOutputs', () => {
  it('drops outputs that resolve to undefined and accepts no outputs at all', () => {
    expect(evaluateOutputs({ a: '$inputs.a', b: '$inputs.missing' }, ctx({ a: 1 }))).toEqual({
      a: 1,
    });
    expect(evaluateOutputs(undefined, ctx())).toEqual({});
  });
});

describe('actionTarget', () => {
  it('moves to the next step or ends failed when no action matched', () => {
    expect(actionTarget(undefined, workflow, 0, 'end-success')).toBe(1);
    expect(actionTarget(undefined, workflow, 0, 'end-failed')).toBe('end-failed');
  });

  it('returns the end state for an end action and the index for a goto', () => {
    expect(actionTarget({ name: 'e', type: 'end' }, workflow, 0, 'end-success')).toBe(
      'end-success'
    );
    expect(actionTarget({ name: 'g', type: 'goto', stepId: 'b' }, workflow, 0, 'end-failed')).toBe(
      1
    );
  });

  it('throws for a goto to an unknown step, a goto without a stepId and other types', () => {
    expect(() =>
      actionTarget({ name: 'g', type: 'goto', stepId: 'nope' }, workflow, 0, 'end-success')
    ).toThrow("Action 'g' cannot be executed.");
    expect(() =>
      actionTarget({ name: 'w', type: 'goto', workflowId: 'other' }, workflow, 0, 'end-success')
    ).toThrow("Action 'w' cannot be executed.");
    expect(() => actionTarget({ name: 'r', type: 'retry' }, workflow, 0, 'end-success')).toThrow(
      "Action 'r' cannot be executed."
    );
  });
});

describe('resolveAddress', () => {
  it('substitutes path parameters and leaves unknown or unresolved names alone', () => {
    expect(
      resolveAddress(
        'orders/{region}/{id}/{other}/{gone}',
        [
          { name: 'region', in: 'path', value: '$inputs.region' },
          { name: 'id', in: 'path', value: 7 },
          { name: 'other', in: 'header', value: 'h' },
          { name: 'gone', in: 'path', value: '$inputs.missing' },
        ],
        ctx({ region: 'eu' })
      )
    ).toBe('orders/eu/7/{other}/{gone}');
  });
});
