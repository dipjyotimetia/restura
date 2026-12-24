import { describe, expect, it, vi } from 'vitest';
import { NO_SCRIPT_HOST, runScriptInProcess } from './run-script';
import { runScriptPhase, type ScriptPhaseHost } from './script-phase';

const run = (script: string, extra: Partial<Parameters<typeof runScriptPhase>[0]> = {}) =>
  runScriptPhase({
    phase: 'prerequest',
    script,
    envVars: {},
    host: NO_SCRIPT_HOST,
    ...extra,
  });

describe('runScriptPhase — host', () => {
  it('a host with no bridges rejects pm.vault and rs.judge with a clear error', async () => {
    const { result } = await run(
      `pm.vault.get('k').catch((e) => rs.variables.set('vault', e.message));
       rs.judge('x', {}).catch((e) => rs.variables.set('judge', e.message));`,
      { phase: 'test' }
    );
    expect(result.variables.vault).toMatch(/no host adapter wired/);
    expect(result.variables.judge).toMatch(/not wired/);
  });

  // Postman's pm.cookies has no set (writes go through pm.cookies.jar()), so only
  // pm.sendRequest needs a host-less binding.
  it('a host with no bridges rejects pm.sendRequest with a clear error', async () => {
    const { result } = await run(
      "pm.sendRequest('https://x.test/a').catch((e) => rs.variables.set('send', e.message));"
    );
    expect(result.errors).toEqual([]);
    expect(result.variables.send).toMatch(/pm\.sendRequest is not available in this host/);
  });

  it('a host with bridges reaches them (rs.sendRequest)', async () => {
    const sendRequest = vi.fn().mockResolvedValue({
      code: 201,
      status: 'Created',
      headers: {},
      body: '{}',
      responseTime: 1,
      responseSize: 2,
    });
    const host: ScriptPhaseHost = { run: runScriptInProcess, bridges: { sendRequest } };
    const { result } = await run(
      "rs.sendRequest('https://x.test/a', (err, res) => rs.variables.set('code', String(res.code)));",
      { host }
    );
    expect(sendRequest).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://x.test/a' }));
    expect(result.variables.code).toBe('201');
  });

  it('starts from the host globals and hands globals writes back to the host', async () => {
    const applyGlobalsMutations = vi.fn();
    const { result } = await run(
      "rs.variables.set('seen', String(pm.globals.get('g'))); pm.globals.set('g', 'two');",
      { host: { run: runScriptInProcess, globals: () => ({ g: 'one' }), applyGlobalsMutations } }
    );
    expect(result.variables.seen).toBe('one');
    expect(applyGlobalsMutations).toHaveBeenCalledWith({ g: 'two' });
  });

  it('a host without globals starts empty and drops globals writes', async () => {
    const { result } = await run(
      "rs.variables.set('seen', String(pm.globals.get('g'))); pm.globals.set('g', 'two');"
    );
    expect(result.variables.seen).toBe('undefined');
  });
});

describe('runScriptPhase — scopes and flow', () => {
  it('seeds pm.collectionVariables, pm.iterationData and pm.info from the input', async () => {
    const { result } = await run(
      `rs.variables.set('s', [
        pm.collectionVariables.get('c'),
        pm.iterationData.get('d'),
        pm.info.iteration,
        pm.info.eventName,
        pm.info.requestName,
      ].join('|'));`,
      {
        phase: 'test',
        collectionVars: { c: 'cv' },
        iterationData: { d: 'row' },
        info: { requestName: 'R', iteration: 2 },
      }
    );
    expect(result.variables.s).toBe('cv|row|2|test|R');
  });

  it('reports skipRequest and setNextRequest as flow control', async () => {
    const skipped = await run('pm.execution.skipRequest();');
    expect(skipped.skipRequested).toBe(true);
    const jumped = await run("pm.execution.setNextRequest('B');");
    expect(jumped.skipRequested).toBe(false);
    expect(jumped.outcome.execution?.nextRequest).toBe('B');
  });

  it('reports assertions and errors in the shape the run fold reads', async () => {
    const { outcome } = await run(
      "pm.test('a', () => {}); pm.test('b', () => { throw new Error('no'); });",
      {
        phase: 'test',
      }
    );
    expect(outcome.assertions).toEqual([
      expect.objectContaining({ name: 'a', passed: true }),
      expect.objectContaining({ name: 'b', passed: false }),
    ]);
  });
});

describe('runScriptPhase — absorb', () => {
  it('folds variables and collection writes into the target', async () => {
    const into: Record<string, string> = { keep: '1', drop: '1' };
    await run(
      "rs.variables.set('added', 'x'); pm.collectionVariables.set('c', 'cv'); pm.collectionVariables.unset('drop');",
      { envVars: into, absorb: { into, variables: 'on-success' } }
    );
    expect(into).toEqual({ keep: '1', added: 'x', c: 'cv' });
  });

  it('keeps a failed script out of the target on-success, but not under always', async () => {
    const script = "rs.variables.set('partial', 'x'); throw new Error('boom');";
    const strict: Record<string, string> = {};
    await run(script, { envVars: strict, absorb: { into: strict, variables: 'on-success' } });
    expect(strict).toEqual({});
    const lenient: Record<string, string> = {};
    await run(script, { envVars: lenient, absorb: { into: lenient, variables: 'always' } });
    expect(lenient).toEqual({ partial: 'x' });
  });

  it('does not touch the caller map without absorb', async () => {
    const envVars: Record<string, string> = {};
    await run("rs.variables.set('x', '1');", { envVars });
    expect(envVars).toEqual({});
  });

  it('abandons the phase when afterRun throws, before anything is applied', async () => {
    const into: Record<string, string> = {};
    const applyGlobalsMutations = vi.fn();
    await expect(
      run("rs.variables.set('x', '1'); pm.globals.set('g', '1');", {
        envVars: into,
        absorb: { into, variables: 'always' },
        host: { run: runScriptInProcess, applyGlobalsMutations },
        afterRun: () => {
          throw new Error('aborted');
        },
      })
    ).rejects.toThrow('aborted');
    expect(into).toEqual({});
    expect(applyGlobalsMutations).not.toHaveBeenCalled();
  });
});

describe('runScriptPhase — environment scope and globals precedence', () => {
  it('pm.environment reads the environment scope only; pm.variables reads every scope', async () => {
    const { result } = await run(
      `rs.variables.set('envG', String(pm.environment.get('g')));
       rs.variables.set('envHasC', String(pm.environment.has('c')));
       rs.variables.set('envE', String(environment.get('e')));
       rs.variables.set('varG', String(pm.variables.get('g')));
       pm.environment.set('fresh', 'v');
       rs.variables.set('envFresh', String(pm.environment.get('fresh')));
       pm.variables.set('local', 'l');
       rs.variables.set('envLocal', String(pm.environment.get('local')));
       pm.environment.unset('e');
       rs.variables.set('envEAfterUnset', String(pm.environment.has('e')));`,
      {
        envVars: { g: 'global', c: 'collection', e: 'env' },
        environmentVars: { e: 'env' },
        collectionVars: { c: 'collection' },
        host: { run: runScriptInProcess, globals: () => ({ g: 'global' }) },
      }
    );
    const v = result.variables;
    expect({
      envG: v.envG,
      envHasC: v.envHasC,
      envE: v.envE,
      varG: v.varG,
      envFresh: v.envFresh,
      envLocal: v.envLocal,
      envEAfterUnset: v.envEAfterUnset,
    }).toMatchInlineSnapshot(`
      {
        "envE": "env",
        "envEAfterUnset": "false",
        "envFresh": "v",
        "envG": "undefined",
        "envHasC": "false",
        "envLocal": "undefined",
        "varG": "global",
      }
    `);
  });

  it('a later phase sees an earlier phase’s pm.environment writes', async () => {
    const envVars: Record<string, string> = {};
    const environmentVars: Record<string, string> = { gone: 'x' };
    await run(`pm.environment.set('token', 't'); pm.environment.unset('gone');`, {
      envVars,
      environmentVars,
      absorb: { into: envVars, variables: 'always' },
    });
    const { result } = await run(
      `rs.variables.set('seen', String(pm.environment.get('token')) + '/' + pm.environment.has('gone'));`,
      { phase: 'test', envVars, environmentVars }
    );
    expect(result.variables.seen).toBe('t/false');
  });

  it('without environmentVars, pm.environment keeps reading the merged map', async () => {
    const { result } = await run(`rs.variables.set('envG', String(pm.environment.get('g')));`, {
      envVars: { g: 'global' },
    });
    expect(result.variables.envG).toBe('global');
  });

  it('a pre-request pm.globals.set reaches the send-time map unless a higher scope defines the key', async () => {
    const into: Record<string, string> = { g: 'old', shadowed: 'env', gone: 'x', mine: 'g0' };
    await run(
      `pm.globals.set('g', 'new');
       pm.globals.set('shadowed', 'global');
       pm.globals.set('added', 'a');
       pm.globals.unset('gone');
       pm.variables.set('mine', 'local');
       pm.globals.set('mine', 'global');`,
      {
        envVars: into,
        environmentVars: { shadowed: 'env' },
        host: {
          run: runScriptInProcess,
          globals: () => ({ g: 'old', shadowed: 'g0', gone: 'x', mine: 'g0' }),
          applyGlobalsMutations: () => {},
        },
        absorb: { into, variables: 'always' },
      }
    );
    expect(into).toMatchInlineSnapshot(`
      {
        "added": "a",
        "g": "new",
        "mine": "local",
        "shadowed": "env",
      }
    `);
  });
});
