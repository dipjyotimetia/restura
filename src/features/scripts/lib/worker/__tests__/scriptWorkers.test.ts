import type { ScriptHostBridges } from '@shared/scripts/script-executor';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { makeRendererScriptHost } from '../../scriptPhaseHost.renderer';
import { runScriptInWorker, ScriptWorkerSession, scriptWorkerRunner } from '../scriptWorkers';

// The setup file puts the real sandbox end of the channel behind the pool.

const cookie = (domain: string, key: string, value: string) => ({
  id: `${domain}|${key}`,
  key,
  value,
  domain,
  path: '/',
  secure: false,
  httpOnly: false,
});

const jar = () =>
  useCookieStore
    .getState()
    .cookies.map((c) => `${c.domain} ${c.key}=${c.value}`)
    .sort();

/** Run `script` for a request to a.test, with the app's own cookie bridge. */
function runWithCookies(script: string, bridges: ScriptHostBridges = {}, collectionId?: string) {
  const host = makeRendererScriptHost({ variables: {}, collectionId });
  return host.run({
    options: { host: { ...host.bridges, ...bridges } },
    script,
    context: { request: { url: 'http://a.test/', method: 'GET', headers: {} } },
  });
}

beforeEach(() => useCookieStore.setState({ cookies: [] }));

describe('scripts in a worker', () => {
  it('returns what the script did, with the line number of an error', async () => {
    const result = await runScriptInWorker({
      options: { envVars: { a: '1' } },
      script: "pm.environment.set('b', pm.variables.get('a') + '2');\nconsole.log('x');\nnope();",
      context: {},
    });
    expect(result.variables).toEqual({ a: '1', b: '12' });
    expect(result.logs.map((l) => l.message)).toEqual([
      'x',
      "Script execution error: ReferenceError: 'nope' is not defined (line 3)",
    ]);
    expect(result.success).toBe(false);
  });

  it('calls the window for sub-requests, the vault and the judge', async () => {
    const result = await scriptWorkerRunner()({
      options: {
        host: {
          sendRequest: async ({ url }) => ({
            code: 201,
            status: url,
            headers: {},
            body: '{"n":7}',
            responseTime: 1,
            responseSize: 7,
          }),
          vault: {
            get: async (key) => `secret-${key}`,
            set: async () => undefined,
            unset: async () => Promise.reject(new Error('vault is locked')),
          },
          judge: async ({ output }) => ({ pass: true, score: 1, reasoning: output }),
        },
      },
      script: `
        const res = await pm.sendRequest('http://x/');
        await pm.vault.set('k', 'v');
        const why = await pm.vault.unset('k').catch((e) => e.message);
        const verdict = await rs.judge('fine', { rubric: 'r' });
        pm.environment.set('all', [res.code, res.status, res.json().n, await pm.vault.get('k'), why, verdict.reasoning].join('|'));`,
      context: {},
    });
    expect(result.errors).toEqual([]);
    expect(result.variables?.all).toBe('201|http://x/|7|secret-k|vault is locked|fine');
  });

  it('says a bridge is missing exactly as the in-process sandbox does', async () => {
    const script = `const errors = [];
      for (const call of [() => pm.sendRequest('http://x'), () => pm.vault.get('k'), () => rs.judge('a', {})])
        await call().catch((e) => errors.push(e.message));
      pm.environment.set('e', errors.join('\\n')); pm.environment.set('c', String(pm.cookies.has('x')));`;
    const { runScriptInProcess } = await import('@shared/scripts/run-script');
    const inWorker = await runScriptInWorker({ options: {}, script, context: {} });
    const inProcess = await runScriptInProcess({ options: {}, script, context: {} });
    expect(inWorker.variables).toEqual(inProcess.variables);
    expect(inWorker.variables?.e).toMatch(/not available in this host/);
  });

  it('reads and writes cookies synchronously, and the real jar follows', async () => {
    useCookieStore.setState({
      cookies: [cookie('a.test', 'sid', 'old'), cookie('a.test', 'gone', '1')],
    });
    const result = await runWithCookies(`
      const jar = pm.cookies.jar(); const url = 'http://a.test/';
      const before = pm.cookies.get('sid');
      jar.set(url, 'sid', 'new'); jar.set(url, 'extra', '1'); jar.unset(url, 'gone');
      pm.environment.set('seen', [before, pm.cookies.get('sid'), pm.cookies.has('gone'), jar.getAll(url).length].join());`);
    expect(result.errors).toEqual([]);
    expect(result.variables?.seen).toBe('old,new,false,2');
    expect(jar()).toEqual(['a.test extra=1', 'a.test sid=new']);

    await runWithCookies("pm.cookies.jar().clear('http://a.test/')");
    expect(jar()).toEqual([]);
  });

  it('a script sees the cookies a sub-request stored', async () => {
    const result = await runWithCookies(
      `const jar = pm.cookies.jar(); const url = 'http://a.test/';
       jar.set(url, 'first', '1');
       await pm.sendRequest('http://a.test/login');
       pm.environment.set('names', jar.getAll(url).map((c) => c.name).sort().join());`,
      {
        sendRequest: async () => {
          useCookieStore.getState().addCookie(cookie('a.test', 'session', 's'));
          return { code: 200, status: '', headers: {}, body: '', responseTime: 1, responseSize: 0 };
        },
      }
    );
    expect(result.errors).toEqual([]);
    expect(result.variables?.names).toBe('first,session');
    expect(jar()).toEqual(['a.test first=1', 'a.test session=s']);
  });

  it('a script on an IPv6 host reads its own cookies without any permission', async () => {
    useCookieStore.setState({ cookies: [cookie('::1', 'sid', 'mine')] });
    const host = makeRendererScriptHost({ variables: {}, collectionId: 'c1' });
    const result = await host.run({
      options: { host: host.bridges },
      script: `const jar = pm.cookies.jar(); const url = 'http://[::1]:3000/';
        pm.environment.set('seen', [pm.cookies.get('sid'), jar.getAll(url).length].join());
        jar.set(url, 'sid', 'new');`,
      context: { request: { url: 'http://[::1]:3000/', method: 'GET', headers: {} } },
    });
    expect(result.errors).toEqual([]);
    expect(result.variables?.seen).toBe('mine,1');
    expect(jar()).toEqual(['::1 sid=new']);
  });

  it("another host's cookies stay out of reach, for reads and writes", async () => {
    useCookieStore.setState({ cookies: [cookie('bank.test', 'sid', 'secret')] });
    const messages = vi.spyOn(globalThis, 'structuredClone');
    const result = await runWithCookies(`
      const jar = pm.cookies.jar(); const errors = [];
      for (const op of [() => jar.getAll('http://bank.test/'), () => jar.set('http://bank.test/', 'sid', 'x')])
        try { op(); } catch (e) { errors.push(e.message); }
      pm.environment.set('e', errors.join('\\n'));`);
    expect(
      result.variables?.e?.match(/limited to the current request's host \(a\.test\)/g)
    ).toHaveLength(2);
    expect(jar()).toEqual(['bank.test sid=secret']);
    // Not even the worker is told about them.
    expect(messages).toHaveBeenCalled();
    expect(JSON.stringify(messages.mock.calls)).not.toContain('secret');
    messages.mockRestore();
  });

  it('a collection allowed the whole jar reaches every host', async () => {
    useCookieStore.setState({ cookies: [cookie('bank.test', 'sid', 'theirs')] });
    useCollectionStore.setState({ collections: [{ id: 'c1', name: 'c', items: [] }] });
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionScriptPermissions: { c1: { fullCookieJar: true } } },
    }));
    const result = await runWithCookies(
      `pm.environment.set('v', pm.cookies.jar().get('http://bank.test/', 'sid'));
       pm.cookies.jar().unset('http://bank.test/', 'sid');`,
      {},
      'c1'
    );
    expect(result.variables?.v).toBe('theirs');
    expect(jar()).toEqual([]);
  });

  it('stops when the send is cancelled', async () => {
    const stop = new AbortController();
    const running = scriptWorkerRunner()({
      options: { host: { sendRequest: () => new Promise(() => undefined) } },
      script: "await pm.sendRequest('http://x')",
      context: {},
      signal: stop.signal,
    });
    setTimeout(() => stop.abort(), 20);
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('a lost sandbox is a failed script, not a thrown send', async () => {
    const result = await runScriptInWorker({
      options: { envVars: { a: '1' } },
      script: '1',
      context: { response: { body: () => 1 } as never },
    });
    expect(result).toMatchObject({ success: false, variables: { a: '1' } });
    expect(result.errors[0]).toMatch(/could not be sent/);
    expect(result.logs[0]).toMatchObject({ type: 'error', message: result.errors[0] });
  });
});

describe('ScriptWorkerSession', () => {
  it('keeps one sandbox between evaluations until it is disposed', async () => {
    const session = new ScriptWorkerSession({ envVars: {} });
    await expect(session.eval('1', {})).rejects.toThrow('before initialize');
    await session.initialize();
    await session.initialize();
    const count = 'globalThis.n = (globalThis.n || 0) + 1; pm.test(String(n), () => {}); await 0;';
    expect((await session.eval(count, {})).tests?.[0]?.name).toBe('1');
    expect((await session.eval(count, {})).tests?.[0]?.name).toBe('2');
    session.stop(); // nothing is running
    session.dispose();
    session.dispose();

    const next = new ScriptWorkerSession({ envVars: {} });
    await next.initialize();
    expect((await next.eval(count, {})).tests?.[0]?.name).toBe('1');
    next.dispose();
  });

  it('stop() ends a running evaluation', async () => {
    const session = new ScriptWorkerSession({ envVars: {} });
    await session.initialize();
    const running = session.eval('1', {});
    session.stop();
    await expect(running).rejects.toThrow('Script stopped');
    session.dispose();
  });

  it('stop and dispose do nothing before it started', () => {
    const session = new ScriptWorkerSession({});
    expect(() => {
      session.stop();
      session.dispose();
    }).not.toThrow();
  });
});
