import { describe, expect, it, vi } from 'vitest';
import ScriptExecutor from './script-executor';
import type { ScriptExecutorOptions } from './script-executor-types';

const response = {
  status: 201,
  statusText: 'Created',
  headers: { 'content-type': 'application/json', 'x-id': '7' },
  body: '{"a":1}',
  time: 12,
  size: 7,
};

const run = (script: string, options: ScriptExecutorOptions = {}, withResponse = true) =>
  new ScriptExecutor(options).executeScript(script, withResponse ? { response } : {});
const lines = async (script: string) =>
  (await run(script)).logs.map((log) => `${log.type}: ${log.message}`);

describe('console', () => {
  it('shows values JSON has no form for', async () => {
    expect(
      await lines(`console.log(NaN, -0, Infinity, 10n, Symbol('s'), /x/g, null, undefined, true);
        console.log(new Map([[1, 2]]), new Set(['a']), new Date(0), new Date(NaN));
        console.log({ n: NaN, m: new Map([['k', 1]]), u: undefined, f: Promise.resolve(1) });
        console.log([1, [2]], 'text', function named() {});`)
    ).toEqual([
      'log: NaN -0 Infinity 10n Symbol(s) /x/g null undefined true',
      'log: Map(1) [[1,2]] Set(1) ["a"] 1970-01-01T00:00:00.000Z Invalid Date',
      'log: {\n  "n": "NaN",\n  "m": "Map(1) [[\\"k\\",1]]",\n  "u": "undefined",\n  "f": "[object Promise]"\n}',
      'log: [\n  1,\n  [\n    2\n  ]\n] text function named() {}',
    ]);
  });

  it('shows circular objects, errors and objects that refuse', async () => {
    const [circular, error, nested, refusing] = await lines(`const a = { b: { c: 1 }, d: 2 };
      a.b.a = a;
      console.log(a);
      console.log(new TypeError('boom'));
      console.log({ e: new Error('in') });
      console.log({ toJSON() { throw new Error('no'); } });`);
    expect(circular).toBe(
      'log: {\n  "b": {\n    "c": 1,\n    "a": "[Circular]"\n  },\n  "d": 2\n}'
    );
    expect(error).toMatch(/^log: TypeError: boom\n.*user-script\.js:4/);
    expect(nested).toContain('"e": "Error: in"');
    expect(refusing).toBe('log: [object Object]');
  });

  it('has the methods Postman scripts call', async () => {
    const out = await lines(`console.debug('d'); console.dir({ a: 1 }); console.table([1]);
      console.clear(); console.trace('t'); console.group('g'); console.groupEnd();
      console.assert(true, 'no'); console.assert(false, 'wrong'); console.assert(false);
      console.count(); console.count(); console.countReset(); console.count(); console.count('x');
      console.time('t'); console.timeLog('t'); console.timeEnd('t'); console.timeEnd('t');
      console.info('i'); console.warn('w');`);
    expect(out.slice(0, 11)).toEqual([
      'log: d',
      'log: {\n  "a": 1\n}',
      'log: [\n  1\n]',
      'log: t',
      'log: g',
      'warn: Assertion failed: wrong',
      'warn: Assertion failed',
      'log: default: 1',
      'log: default: 2',
      'log: default: 1',
      'log: x: 1',
    ]);
    expect(out.slice(11)).toEqual([
      expect.stringMatching(/^log: t: \d+ ms$/),
      expect.stringMatching(/^log: t: \d+ ms$/),
      'info: i',
      'warn: w',
    ]);
  });
});

describe('timers', () => {
  it('runs callbacks before the script ends, in order, with their arguments', async () => {
    const result = await run(`setTimeout((a, b) => pm.variables.set('late', a + b), 20, 1, 2);
      setTimeout(() => console.log('second'), 5);
      setImmediate(() => console.log('first'));
      pm.test('waits', (done) => { setTimeout(done, 10); });`);
    expect(result.errors).toEqual([]);
    expect(result.variables.late).toBe('3');
    expect(result.tests).toEqual([{ name: 'waits', passed: true }]);
    expect(result.logs.map((log) => log.message)).toEqual(['first', 'second', '✓ waits']);
  });

  it('stops a cleared timer at once and repeats an interval until it is cleared', async () => {
    const started = Date.now();
    const result = await run(`clearTimeout(setTimeout(() => console.log('never'), 60000));
      clearTimeout(undefined);
      let n = 0;
      const id = setInterval(() => { console.log(++n); if (n === 3) clearInterval(id); }, 1);`);
    expect(result.logs.map((log) => log.message)).toEqual(['1', '2', '3']);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('reports what a callback throws, and goes on', async () => {
    const result = await run(`setTimeout(() => { throw new Error('late boom'); }, 1);
      setTimeout(() => console.log('still runs'), 5);
      try { setTimeout('code'); } catch (e) { console.log(e.message); }`);
    expect(result.errors).toEqual(['Timer callback error: Error: late boom (line 1)']);
    expect(result.logs.map((log) => log.message)).toContain('still runs');
    expect(result.logs[0]?.message).toBe('The timer callback must be a function');
  });

  it('ends a script whose timer waits past the time limit', async () => {
    const executor = new ScriptExecutor();
    executor.__setCeilingsForTest(50, 100);
    const result = await executor.executeScript('setTimeout(() => console.log("no"), 60000)', {});
    expect(result.errors).toEqual(['Script execution timed out after 100ms']);
  });
});

describe('Postman calls that were missing', () => {
  it('skips a test with pm.test.skip', async () => {
    const result = await run(`pm.test.skip('later', () => { throw new Error('ran'); });
      pm.test('now', () => {});`);
    expect(result.tests).toEqual([
      { name: 'later', passed: true, skipped: true },
      { name: 'now', passed: true },
    ]);
  });

  it('has the legacy response globals, which a script may still use as its own names', async () => {
    const result = await run(`tests['created'] = responseCode.code === 201;
      tests['name'] = responseCode.name === 'Created' && responseTime === 12;
      tests['body'] = responseBody.has('"a"') && !responseBody.has('zzz');
      tests['header'] = responseHeaders['x-id'] === '7' && postman.getResponseHeader('X-Id') === '7';
      responseTime = 5;
      tests['own value'] = responseTime === 5;`);
    expect(result.errors).toEqual([]);
    expect(result.tests?.map((test) => test.passed)).toEqual([true, true, true, true, true]);
    const own = await run(`const responseCode = 1; var responseBody = 'x'; let responseHeaders = 2;
      console.log(responseCode, responseBody, responseHeaders);`);
    expect(own.logs[0]?.message).toBe('1 x 2');
    const before = await run(
      'console.log(responseCode, postman.getResponseHeader("a"))',
      {},
      false
    );
    expect(before.logs[0]?.message).toBe('undefined undefined');
  });

  it('fills in variables with replaceIn', async () => {
    const result = await run(
      `console.log(pm.variables.replaceIn('{{ host }}/{{env}}/{{gone}}/{{col}}/{{row}}'));
       console.log(pm.environment.replaceIn('{{env}} {{col}}'));
       console.log(pm.collectionVariables.replaceIn('{{env}} {{col}}'));
       console.log(pm.globals.replaceIn('{{glob}} {{col}}'));
       console.log(/^[0-9a-f-]{36}$/.test(pm.variables.replaceIn('{{$guid}}')));
       console.log(pm.variables.replaceIn(5) === 5);`,
      {
        envVars: { host: 'h', env: 'e' },
        environmentVars: { env: 'e' },
        collectionVars: { col: 'c' },
        globalVars: { glob: 'g' },
        iterationData: { row: { id: 1 } },
      }
    );
    expect(result.logs.map((log) => log.message)).toEqual([
      'h/e/{{gone}}/c/{"id":1}',
      'e {{col}}',
      '{{env}} c',
      'g {{col}}',
      'true',
      'true',
    ]);
  });

  it('gives iteration data with the types of the data file', async () => {
    const result = await run(
      `const row = pm.iterationData;
       pm.test('types', () => {
         pm.expect(row.get('id')).to.eql(1);
         pm.expect(row.get('on')).to.equal(true);
         pm.expect(row.get('deep').list[0]).to.equal('x');
         pm.expect(row.get('none')).to.equal(null);
         pm.expect(row.get('missing')).to.equal(undefined);
         pm.expect(row.get('constructor')).to.equal(undefined);
         pm.expect(row.has('id')).to.equal(true);
         pm.expect(row.toObject()).to.eql({ id: 1, on: true, deep: { list: ['x'] }, none: null });
         pm.expect(pm.variables.get('id')).to.equal('1');
       });
       row.set('id', 2); row.unset('on');
       console.log(typeof row.get('id'), row.has('on'));`,
      { iterationData: { id: 1, on: true, deep: { list: ['x'] }, none: null } }
    );
    expect(result.tests).toEqual([{ name: 'types', passed: true }]);
    expect(result.logs.at(-1)?.message).toBe('string false');
  });

  it('clears what pm.visualizer.set left', async () => {
    const result = await run(`pm.visualizer.set('<p/>', {}); pm.visualizer.clear();`);
    expect(result.visualization).toBeUndefined();
  });
});

describe('sandbox limits', () => {
  it('reports endless recursion as an error a script can catch', async () => {
    const result = await run('function r() { return r() + 1; }\nr();');
    expect(result.errors).toEqual([expect.stringMatching(/stack overflow \(line 1\)$/)]);
    const caught = await run(
      'function r() { return r() + 1; } try { r(); } catch (e) { console.log(e.message); }'
    );
    expect(caught.errors).toEqual([]);
    expect(caught.logs[0]?.message).toMatch(/stack overflow/);
  });

  it('says in plain words that the sandbox stopped, and keeps what it had', async () => {
    const executor = new ScriptExecutor();
    vi.spyOn(executor, 'dispose').mockImplementation(() => {
      throw new Error('Aborted(Assertion failed: list_empty(&rt->gc_obj_list))');
    });
    const result = await executor.executeScript("pm.test('ran', () => {});", {});
    expect(result).toMatchObject({ success: false, tests: [{ name: 'ran', passed: true }] });
    expect(result.errors).toEqual([expect.stringContaining('sandbox stopped unexpectedly')]);

    const broken = new ScriptExecutor();
    vi.spyOn(broken, 'initialize').mockRejectedValue('no wasm');
    expect((await broken.executeScript('1', {})).errors).toEqual([
      'Sandbox initialization failed: no wasm',
    ]);
  });
});
