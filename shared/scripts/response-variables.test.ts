import { describe, expect, it, vi } from 'vitest';
import { APP_SCOPE_POLICY, CLI_SCOPE_POLICY, RunScope } from '../collection-run/scope';
import type { ResponseVariable, ResponseVariableScope } from '../types/scripts';
import { evaluateResponseVariables } from './response-variables';
import { runScriptInProcess } from './run-script';
import { runScriptPhase } from './script-phase';

const row = (
  name: string,
  expression: string,
  scope: ResponseVariableScope = 'runtime',
  enabled = true
): ResponseVariable => ({ id: name, name, expression, scope, enabled });

const response = (body: unknown, status = 200) => ({
  status,
  statusText: 'OK',
  headers: { 'X-Request-Id': 'req-1' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
  time: 12,
  size: 1,
});

const BODY = {
  token: 't-1',
  count: 0,
  ok: false,
  empty: '',
  nothing: null,
  user: { id: 7, tags: ['a', 'b'] },
  items: [{ id: 1, name: 'one' }, { id: 2 }],
};

async function evaluate(expression: string, body: unknown = BODY) {
  const writes = await evaluateResponseVariables(
    [row('v', expression)],
    response(body),
    runScriptInProcess
  );
  return writes?.all.v ?? `error: ${writes?.outcomes[0]?.error}`;
}

describe('response variable expressions', () => {
  it.each([
    ['res.body.token', 't-1'],
    ['res.body.user.id', '7'],
    ['res.body.count', '0'],
    ['res.body.ok', 'false'],
    ['res.body.empty', ''],
    ['res.body.user', '{"id":7,"tags":["a","b"]}'],
    ['res.body.items.map((i) => i.id).join(",")', '1,2'],
    ["'Bearer ' + res.body.token", 'Bearer t-1'],
    ['res.body.token;', 't-1'],
    ["JSON.parse(atob('eyJzdWIiOiJ1LTEifQ==')).sub", 'u-1'],
    ["res('user.id')", '7'],
    ["res('items[0].name')", 'one'],
    ["res('items.id')", '[1,2]'],
    ["res('..id')", '[7,1,2]'],
    ['res.status', '200'],
    ["res.headers['x-request-id']", 'req-1'],
    ["res.getHeader('X-REQUEST-ID')", 'req-1'],
    ['res.body.token // the token', 't-1'],
  ])('%s', async (expression, expected) => {
    expect(await evaluate(expression)).toBe(expected);
  });

  it('reads a body that is not JSON as text', async () => {
    expect(await evaluate('res.body', 'plain')).toBe('plain');
  });

  it.each([
    ['res.body.missing', /found no value/],
    ['res.body.nothing', /found no value/],
    ['res.body.missing.deeper', /undefined/],
    ['res.body.(', /./],
    ['() => 1', /plain value/],
    ['Promise.resolve(1)', /plain value/],
    ["res('items[?].id')", /unsupported query/],
    // Nothing but the response is reachable: no variables, no network.
    ["rs.variables.get('secret')", /found no value/],
  ])('reports %s as not set', async (expression, error) => {
    expect(await evaluate(expression)).toMatch(error);
  });

  it('a broken row does not stop the others, and no value is logged', async () => {
    const writes = await evaluateResponseVariables(
      [row('bad', 'res.body.('), row('token', 'res.body.token'), row('off', '1', 'runtime', false)],
      response(BODY),
      runScriptInProcess
    );
    expect(writes?.runtime).toEqual({ token: 't-1' });
    expect(writes?.outcomes.map((o) => [o.name, o.set])).toEqual([
      ['bad', false],
      ['token', true],
    ]);
    expect(writes?.logs).toHaveLength(1);
    expect(JSON.stringify([writes?.logs, writes?.outcomes])).not.toContain('t-1');
  });

  it('does nothing when there was no answer', async () => {
    expect(
      await evaluateResponseVariables(
        [row('v', 'res.body')],
        response('boom', 0),
        runScriptInProcess
      )
    ).toBe(undefined);
  });
});

describe('runScriptPhase — response variables', () => {
  const run = (script: string, responseVariables: ResponseVariable[], envVars = {}) =>
    runScriptPhase({
      phase: 'test',
      script,
      responseVariables,
      response: response(BODY),
      envVars,
      environmentVars: {},
      collectionVars: {},
      host: { run: runScriptInProcess, applyGlobalsMutations: vi.fn() },
    });

  it('writes each scope where a script would, with no script at all', async () => {
    const { result, outcome } = await run('', [
      row('a', 'res.body.token'),
      row('b', 'res.body.user.id', 'environment'),
      row('c', 'res.status', 'collection'),
    ]);
    expect(result.success).toBe(true);
    expect(outcome.assertions).toEqual([]);
    expect(result.runtimeWrites).toEqual({ a: 't-1' });
    expect(result.environmentMutations).toEqual({ b: '7' });
    expect(result.collectionMutations).toEqual({ c: '200' });
    // A collection value lives in the collection layer, not as a variable write.
    expect(result.variables).toEqual({ a: 't-1', b: '7' });
  });

  it('the test script reads the values and its own writes win', async () => {
    const { result } = await run(
      `rs.test('sees them', () => {
         rs.expect(rs.variables.get('a')).to.equal('t-1');
         rs.expect(rs.environment.get('b')).to.equal('7');
         rs.expect(rs.collectionVariables.get('c')).to.equal('200');
       });
       rs.environment.set('b', 'script');`,
      [
        row('a', 'res.body.token'),
        row('b', 'res.body.user.id', 'environment'),
        row('c', 'res.status', 'collection'),
      ]
    );
    expect(result.tests).toEqual([{ name: 'sees them', passed: true }]);
    expect(result.environmentMutations).toEqual({ b: 'script' });
  });

  it('keeps the values when the test script throws', async () => {
    const { result } = await run("throw new Error('boom')", [row('a', 'res.body.token')]);
    expect(result.success).toBe(false);
    expect(result.runtimeWrites).toEqual({ a: 't-1' });
  });

  it('a request-scoped value ends with the test script', async () => {
    const rows = [row('once', 'res.body.token', 'request'), row('had', 'res.status', 'request')];
    const { result } = await run(
      "rs.test('t', () => rs.expect(rs.variables.get('once')).to.equal('t-1'));",
      rows,
      { had: 'before' }
    );
    expect(result.tests?.[0]?.passed).toBe(true);
    expect(result.variables).toEqual({ had: 'before' });
    expect(result.runtimeWrites).toBeUndefined();
  });

  it('keeps for the session what the script left', async () => {
    const rows = [row('a', 'res.body.token'), row('b', 'res.status'), row('c', 'res.status')];
    const { result } = await run(
      `rs.variables.set('a', 'Bearer ' + rs.variables.get('a'));
       rs.variables.unset('b');
       rs.collectionVariables.set('c', 'moved');`,
      rows
    );
    expect(result.runtimeWrites).toEqual({ a: 'Bearer t-1' });
    expect(result.collectionMutations).toEqual({ c: 'moved' });
  });

  it('two rows of one name: a request value gives way to the session one', async () => {
    const { result } = await run('', [
      row('a', 'res.body.token'),
      row('a', 'res.status', 'request'),
    ]);
    expect(result.variables).toEqual({ a: 't-1' });
    expect(result.runtimeWrites).toEqual({ a: 't-1' });
  });

  describe.each([
    ['app', APP_SCOPE_POLICY],
    ['CLI', CLI_SCOPE_POLICY],
  ])('what a later request of a run sees (%s)', (_name, policy) => {
    const chain = async (...sends: Array<[string, ResponseVariable[]]>) => {
      const scope = new RunScope({ policy, collection: {} });
      const iteration = scope.beginIteration({});
      for (const [script, rows] of sends) {
        const before = iteration.requestVars();
        const { result } = await run(script, rows, before);
        iteration.absorb([
          {
            before,
            after: result.variables ?? {},
            collectionMutations: result.collectionMutations,
            responseVariables: result.responseVariables,
          },
        ]);
      }
      return iteration.requestVars().c;
    };
    const session = row('c', 'res.status');
    const collection = row('c', 'res.body.token', 'collection');
    const move = "rs.collectionVariables.set('c', 'moved');";

    it.each([
      ['a script overwrites a collection value', [[move, [collection]]], 'moved'],
      ['a script moves a session value to the collection', [[move, [session]]], 'moved'],
      [
        'a later request keeps the name in the collection',
        [
          ['', [session]],
          ['', [collection]],
        ],
        't-1',
      ],
      ['a later row keeps the name in the collection', [['', [session, collection]]], 't-1'],
      ['a later row keeps the name for the session', [['', [collection, session]]], '200'],
    ] as Array<[string, Array<[string, ResponseVariable[]]>, string]>)(
      '%s',
      async (_n, sends, seen) => {
        expect(await chain(...sends)).toBe(seen);
      }
    );
  });
});
