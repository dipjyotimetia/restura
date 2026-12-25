import { describe, expect, it } from 'vitest';
import { combineScripts, scriptLine } from './combine-scripts';
import ScriptExecutor from './script-executor';

describe('combineScripts', () => {
  it('returns undefined for no parts and a single part unchanged', () => {
    expect(combineScripts([undefined, '  '])).toBeUndefined();
    expect(combineScripts([undefined, 'const a = 1;'])).toBe('const a = 1;');
  });

  it('scopes each level so the same const at two levels is not a SyntaxError', async () => {
    const script = combineScripts([
      'const token = "collection"; var shared = token;',
      'const token = "request"; pm.environment.set("t", token + ":" + shared);',
    ]);
    const result = await new ScriptExecutor().executeScript(script ?? '', {});
    expect(result.errors).toEqual([]);
    expect(result.variables.t).toBe('request:collection');
  });

  it('says which script of a run an error came from, and on which of its lines', async () => {
    const script =
      combineScripts(['var a = 1;', undefined, 'var b = 2;', 'var c = 3;\nnope();'], {
        levels: true,
      }) ?? '';
    const result = await new ScriptExecutor().executeScript(script, {});
    expect(result.errors).toEqual([
      expect.stringContaining("'nope' is not defined (line 2 of the request script)"),
    ]);
    expect(scriptLine(script, 2)).toBe('line 1 of the collection script');
    expect(scriptLine(script, 5)).toBe('line 1 of the folder script');
    expect(scriptLine('nope();', 1)).toBe('line 1');
    expect(scriptLine('', 9)).toBe('line 9');
  });
});
