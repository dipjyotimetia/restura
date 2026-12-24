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
