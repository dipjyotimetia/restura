import { describe, expect, it } from 'vitest';
import {
  owsCallFailure,
  owsCallOutput,
  owsRequestVariables,
  owsScriptFailure,
} from '../call-output';
import type { OwsExecutionStep } from '../executor';
import { resolveOwsValue } from '../runtime-expression';
import { owsFailedStep, owsFailureSummary, summarizeOwsSteps } from '../step-summary';

const body = (text: string, headers: Record<string, string> = {}, bodyEncoding?: 'base64') =>
  owsCallOutput({ status: 200, text, headers, bodyEncoding }).body;

describe('workflow call output', () => {
  it('parses JSON bodies and leaves everything else as text', () => {
    expect(body('{"a":1}', { 'Content-Type': 'application/problem+json' })).toEqual({ a: 1 });
    expect(body('[1]', { 'content-type': 'text/plain' })).toEqual([1]);
    expect(body('7', { 'content-type': 'application/json' })).toBe(7);
    expect(body('7')).toBe('7');
    expect(body('{broken', { 'content-type': 'application/json' })).toBe('{broken');
    expect(body('eyJhIjoxfQ==', { 'content-type': 'application/json' }, 'base64')).toBe(
      'eyJhIjoxfQ=='
    );
  });

  it('gives a call without a body empty text', () => {
    expect(owsCallOutput({ status: 204, text: undefined, headers: undefined })).toEqual({
      status: 204,
      headers: {},
      body: '',
      responseBody: '',
    });
  });

  it('hands a body to a request as JSON, never a whole response', () => {
    const login = owsCallOutput({ status: 200, text: '{"id":1}', headers: undefined });
    const state = { login, payload: login.body, ids: [1, 2], n: 3, none: null };
    expect(owsRequestVariables(state)).toEqual({ payload: '{"id":1}', ids: '[1,2]', n: '3' });
    expect(resolveOwsValue('got ${.login.body}', state)).toBe('got {"id":1}');
  });

  it('fails on no response and on any status outside 2xx', () => {
    const call = { resourceId: 'Users/Get%20user' };
    expect(owsCallFailure({ ...call, status: 204 })).toBeUndefined();
    expect(owsCallFailure({ ...call, status: 302 })).toBe(
      'Saved request "Users/Get user" returned 302.'
    );
    expect(owsCallFailure({ ...call, status: 200, transportError: 'refused' })).toBe('refused');
    expect(owsCallFailure({ ...call, status: 0, transportError: '' })).toBe('The request failed.');
  });

  it('fails on a crashed script and on a failed test, by name', () => {
    const reason = (fold: Parameters<typeof owsScriptFailure>[1]) =>
      owsScriptFailure('Users/Get%20user', fold);
    const passed = { name: 'fine', passed: true };
    const skipped = { name: 'later', passed: false, skipped: true };
    expect(reason({ assertions: [passed, skipped], errorText: undefined })).toBeUndefined();
    expect(
      reason({
        assertions: [passed, { name: 'must be 2', passed: false, error: 'expected 1' }],
        errorText: undefined,
      })
    ).toBe('Saved request "Users/Get user": 1 test failed: must be 2 (expected 1)');
    expect(
      reason({
        assertions: [
          { name: 'a', passed: false },
          { name: 'b', passed: false },
        ],
        errorText: 'x is not defined',
      })
    ).toBe(
      'Saved request "Users/Get user": its script failed: x is not defined. 2 tests failed: a; b'
    );
  });
});

describe('workflow step summary', () => {
  const step = (taskPath: string, extra: Partial<OwsExecutionStep> = {}): OwsExecutionStep => ({
    taskPath,
    name: taskPath.split('/').pop() ?? '',
    kind: 'call',
    status: 'success',
    startedAt: 0,
    completedAt: 0,
    ...extra,
  });

  it('a loop row shows the failed run, not the first one', () => {
    const failed = { status: 'failed', error: 'returned 500' } as const;
    const steps = [
      step('/do/0/each/do/0/get', { iteration: 0 }),
      step('/do/0/each/do/0/get', { iteration: 1, ...failed }),
      step('/do/0/each', { kind: 'for', ...failed }),
    ];
    const summary = summarizeOwsSteps(steps);
    expect(summary.get('/do/0/each/do/0/get')).toEqual({
      status: 'failed',
      runs: 2,
      skips: 0,
      failures: 1,
      error: 'Iteration 2: returned 500',
    });
    // The block around it failed for the same reason: say it once.
    expect(summary.get('/do/0/each')).toEqual({ status: 'failed', runs: 1, skips: 0, failures: 1 });
    expect(owsFailureSummary({ status: 'failed', steps })).toBe('get (iteration 2): returned 500');
  });

  it('names the step that ended the run, not one that was recovered from', () => {
    const steps = [
      step('/do/0/a', { status: 'failed', error: 'recovered' }),
      step('/do/1/b'),
      step('/do/2/c', { status: 'failed', error: 'final' }),
    ];
    expect(owsFailureSummary({ status: 'failed', steps })).toBe('c: final');
    expect(owsFailureSummary({ status: 'failed', steps: [], error: 'too long' })).toBe('too long');
  });

  it('names no step for a run that succeeded or failed before any step', () => {
    expect(owsFailedStep({ status: 'success', steps: [step('/do/0/a')] })).toBeUndefined();
    expect(owsFailureSummary({ status: 'failed', steps: [] })).toBe('Unknown workflow error.');
    expect(owsFailureSummary({ status: 'failed', steps: [], error: 'bad' })).toBe('bad');
  });

  it('counts skipped runs apart from the ones that ran', () => {
    const steps = [step('/do/0/a'), step('/do/0/a', { status: 'skipped' }), step('/do/0/a')];
    expect(summarizeOwsSteps(steps).get('/do/0/a')).toEqual({
      status: 'success',
      runs: 3,
      skips: 1,
      failures: 0,
    });
  });

  it('keeps the worst outcome and the first reason of a task that ran twice', () => {
    const steps = [
      step('/do/0/a', { status: 'failed', error: 'first' }),
      step('/do/0/a', { status: 'success' }),
      step('/do/0/a', { status: 'failed', error: 'second' }),
    ];
    expect(summarizeOwsSteps(steps).get('/do/0/a')).toEqual({
      status: 'failed',
      runs: 3,
      skips: 0,
      failures: 2,
      error: 'first',
    });
  });
});
