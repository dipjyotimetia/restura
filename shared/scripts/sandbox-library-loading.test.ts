import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { loadSandboxLibraries } from './sandbox-libraries';
import ScriptExecutor from './script-executor';

const run = (script: string) => new ScriptExecutor({ envVars: {} }).executeScript(script, {});

describe('sandbox libraries load on demand', () => {
  it('evaluates none of them for a script that needs none', async () => {
    const result = await run(
      `pm.environment.set('loaded', Object.keys(globalThis).filter((k) => k.startsWith('__sandboxLib')).join())`
    );
    expect(result).toMatchObject({ success: true, variables: { loaded: '' }, logs: [] });
  });

  it('gives every bundled library to a script that requires only that one', async () => {
    const { sources } = await loadSandboxLibraries();
    for (const name of Object.keys(sources)) {
      const result = await run(`pm.environment.set('type', typeof require('${name}'))`);
      expect(result.errors, name).toEqual([]);
      expect(result.logs, name).toEqual([]);
      expect(result.variables.type, name).toMatch(/^(function|object)$/);
    }
  });

  it('finds a library whose name is built at run time, without charging its load time', async () => {
    const executor = new ScriptExecutor({ envVars: {} });
    executor.__setCeilingsForTest(60, 60);
    const result = await executor.executeScript(
      `const { Url } = require('postman' + '-collection'); pm.environment.set('host', new Url('http://a.test/b').getHost());`,
      {}
    );
    expect(result.errors).toEqual([]);
    expect(result.variables.host).toBe('a.test');
  });

  it('keeps the timeout for the script itself after such a load', async () => {
    const executor = new ScriptExecutor({ envVars: {} });
    executor.__setCeilingsForTest(100, 100);
    const result = await executor.executeScript(`require('lo' + 'dash'); while (true) {}`, {});
    expect(result.errors.join()).toMatch(/timed out/);
  });

  it('stops a script that makes a library load run forever', async () => {
    const result = await run(
      `Object.defineProperty = function () { for (;;) {} };
       try { require('lo' + 'dash'); } catch {}
       pm.environment.set('after', 'ran'); for (;;) {}`
    );
    expect(result.errors.join()).toMatch(/timed out after 5000ms/);
  }, 15_000);

  it('offers pm.expect as chai, also under a computed name, and lets a script replace it', async () => {
    const result = await run(`
      pm.test('chai', () => pm['exp' + 'ect'](1).to.equal(1));
      pm.test('same', () => { if (pm.expect !== require('chai').expect) throw new Error('differs'); });
      pm.expect = () => 'mine';
      pm.environment.set('mine', pm.expect());
    `);
    expect(result.tests?.map((t) => t.passed)).toEqual([true, true]);
    expect(result.variables.mine).toBe('mine');
  });

  it('still says which module does not exist', async () => {
    const result = await run(`require('left-pad')`);
    expect(result.errors.join()).toContain("Cannot find module 'left-pad'");
  });
});

/** Loading without an error is not enough: csv-parse loaded and then failed on every call. */
describe('every bundled library works', () => {
  const calls: Record<string, [script: string, expected: string]> = {
    ajv: [
      `const v = new (require('ajv'))().compile({ type: 'object', required: ['a'] }); [v({}), v({ a: 1 })].join()`,
      'false,true',
    ],
    buffer: [`require('buffer').Buffer === Buffer`, 'true'],
    chai: [
      `require('chai').expect(() => require('chai').expect(1).to.equal(2)).to.throw(); 'threw'`,
      'threw',
    ],
    cheerio: [`require('cheerio').load('<ul><li class="x">é</li></ul>')('li.x').text()`, 'é'],
    'crypto-js': [`require('crypto-js').MD5('a').toString()`, '0cc175b9c0f1b6a831c399e269772661'],
    'csv-parse/sync': [
      `JSON.stringify(require('csv-parse/sync').parse('a,b\\n1,"é,2"\\n', { columns: true }))`,
      '[{"a":"1","b":"é,2"}]',
    ],
    lodash: [`JSON.stringify(require('lodash').chunk([1, 2, 3], 2))`, '[[1,2],[3]]'],
    moment: [
      `require('moment').utc('2024-02-28').add(2, 'days').format('YYYY-MM-DD')`,
      '2024-03-01',
    ],
    'postman-collection': [
      `new (require('postman-collection').Request)({ url: 'http://a.test/b?c=1' }).url.getQueryString()`,
      'c=1',
    ],
    tv4: [`require('tv4').validate(1, { type: 'string' })`, 'false'],
    uuid: [
      `const u = require('uuid'); u.v5('a', u.v5.URL) + u.validate(u.v4())`,
      'e1407479-3136-56c0-9908-bb02fb0339e2true',
    ],
    xml2js: [
      `let out; require('xml2js').parseString('<r a="1"><c>é</c></r>', (_, r) => { out = r; }); JSON.stringify(out)`,
      '{"r":{"$":{"a":"1"},"c":["é"]}}',
    ],
  };

  it('has a call for each of them', async () => {
    const { sources } = await loadSandboxLibraries();
    expect(Object.keys(calls).sort()).toEqual(Object.keys(sources).sort());
  });

  it.each(Object.entries(calls))('%s', async (_name, [script, expected]) => {
    const result = await run(
      `pm.environment.set('out', String((0, eval)(${JSON.stringify(script)})))`
    );
    expect(result.errors).toEqual([]);
    expect(result.variables.out).toBe(expected);
  });
});

describe('Buffer in a script', () => {
  it.each([
    `Buffer.from('a').toString('base64')`,
    `Buffer.from('héllo €').toString('base64')`,
    `Buffer.from('aMOpbGxvIOKCrA==', 'base64').toString()`,
    `Buffer.from('_-8', 'base64url').toString('hex') + Buffer.from('ff_~').toString('base64url')`,
    `Buffer.from([251, 255]).toString('base64url')`,
    `Buffer.from('68c3a9', 'hex').toString('utf8')`,
    `Buffer.from('é', 'latin1').toString('hex')`,
    `Buffer.from([1, 2, 255]).toString('hex')`,
    `Buffer.from(new Uint8Array([1, 2]).buffer).toString('hex')`,
    `Buffer.byteLength('é€')`,
    `Buffer.alloc(3).toString('hex') + Buffer.alloc(3, 'ab').toString()`,
    `Buffer.allocUnsafe(4).length`,
    `Buffer.concat([Buffer.from('a'), Buffer.from('bc')]).toString()`,
    `[Buffer.isBuffer(Buffer.from('a')), Buffer.isBuffer(new Uint8Array(1)), Buffer.from('a') instanceof Uint8Array].join()`,
    `Buffer.from('hello').slice(1, 3).toString() + Buffer.from('hello').subarray(3).toString()`,
    `Buffer.from('hello').toString('utf8', 1, 4)`,
    `Buffer.from('a').equals(Buffer.from('a')) + ',' + Buffer.from('a').equals(Buffer.from('b'))`,
    `JSON.stringify(Buffer.from('hi'))`,
    `const b = Buffer.alloc(4); Buffer.from('xyz').copy(b, 1); b.toString('hex')`,
  ])('gives what Node gives: %s', async (expression) => {
    const result = await run(
      `pm.environment.set('out', String((0, eval)(${JSON.stringify(expression)})))`
    );
    expect(result.errors).toEqual([]);
    expect(result.variables.out).toBe(String(runInNewContext(expression, { Buffer, Uint8Array })));
  });

  it('is only loaded when something uses it, and can be replaced', async () => {
    const result = await run(`
      const loaded = () => String(!Object.getOwnPropertyDescriptor(globalThis, 'Buffer').get);
      pm.environment.set('before', loaded());
      Buffer.from('a');
      pm.environment.set('after', loaded());
      Buffer = 'mine';
      pm.environment.set('mine', Buffer);
    `);
    expect(result.errors).toEqual([]);
    expect(result.variables).toMatchObject({ before: 'false', after: 'true', mine: 'mine' });
  });
});
