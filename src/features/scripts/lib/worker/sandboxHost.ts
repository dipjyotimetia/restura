/**
 * The worker's side: runs the shared `ScriptExecutor` and turns its host bridges
 * into messages. Kept apart from the worker entry so tests can drive it.
 */

import type { PmCookieAdapter } from '@shared/scripts/cookie-adapter';
import ScriptExecutor, { type ScriptHostBridges } from '@shared/scripts/script-executor';
import { type CookieItem, cookiesForUrl, putCookie } from '@/features/http/lib/cookieJar';
import { cookieAdapterFor } from '../cookieJarAdapter';
import { scopeCookieAdapter } from '../scriptPermissions';
import {
  applyCookieWrite,
  type CookieWrite,
  errorText,
  type FromWorker,
  type HostCall,
  type ScriptCookieView,
  type ToWorker,
} from './protocol';

/** The script's copy of the jar. A newer copy never loses a write still on its way to the window. */
class CookieCopy {
  private cookies: CookieItem[];
  private readonly limit: ScriptCookieView['limit'];
  private readonly unseen: CookieWrite[] = [];
  private seen = 0;
  private readonly send: (write: CookieWrite) => void;

  constructor(view: ScriptCookieView, send: (write: CookieWrite) => void) {
    this.cookies = view.cookies;
    this.limit = view.limit;
    this.send = send;
  }

  refresh(view: ScriptCookieView, writesApplied: number): void {
    this.cookies = view.cookies;
    this.unseen.splice(0, writesApplied - this.seen);
    this.seen = writesApplied;
    for (const write of this.unseen) applyCookieWrite(this.adapter(undefined), write);
  }

  adapter(currentUrl: string | undefined): PmCookieAdapter {
    const local = cookieAdapterFor(
      {
        getCookiesForUrl: (url) => cookiesForUrl(this.cookies, url, Date.now()),
        addCookie: (cookie) => {
          this.cookies = putCookie(this.cookies, cookie);
        },
        deleteCookie: (id) => {
          this.cookies = this.cookies.filter((c) => c.id !== id);
        },
      },
      currentUrl
    );
    return this.limit
      ? scopeCookieAdapter(local, this.limit.currentUrl, this.limit.inCollection)
      : local;
  }

  /** What the script gets: a write lands here (or throws when it is not allowed), then goes to the window. */
  forScript(currentUrl: string | undefined): PmCookieAdapter {
    const adapter = this.adapter(currentUrl);
    const write = (w: CookieWrite) => {
      applyCookieWrite(adapter, w);
      this.unseen.push(w);
      this.send(w);
    };
    return {
      forCurrentUrl: adapter.forCurrentUrl,
      getForUrl: adapter.getForUrl,
      add: (url, cookie) => write({ op: 'add', url, cookie }),
      unset: (url, name) => write({ op: 'unset', url, name }),
      clear: (url) => write({ op: 'clear', url }),
    };
  }
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export function createSandboxHost(post: (message: FromWorker) => void): (m: ToWorker) => void {
  const calls = new Map<number, PendingCall>();
  let nextCall = 0;
  let cookies: CookieCopy | undefined;
  let kept: ScriptExecutor | undefined;

  const call = <T>(request: HostCall): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextCall;
      post({ type: 'call', id, ...request });
      calls.set(id, { resolve: resolve as PendingCall['resolve'], reject });
    });

  const bridgesFor = (run: ToWorker & { type: 'run' }): ScriptHostBridges => {
    const wired = new Set(run.bridges);
    return {
      ...(wired.has('sendRequest')
        ? { sendRequest: (input) => call({ op: 'sendRequest', args: [input] }) }
        : {}),
      ...(wired.has('judge') ? { judge: (input) => call({ op: 'judge', args: [input] }) } : {}),
      ...(wired.has('vault')
        ? {
            vault: {
              get: (key) => call({ op: 'vault.get', args: [key] }),
              set: (key, value) => call({ op: 'vault.set', args: [key, value] }),
              unset: (key) => call({ op: 'vault.unset', args: [key] }),
            },
          }
        : {}),
      ...(run.cookies ? { cookies: (url) => (cookies as CookieCopy).forScript(url) } : {}),
    };
  };

  const runScript = async (run: ToWorker & { type: 'run' }) => {
    if (run.cookies)
      cookies = new CookieCopy(run.cookies, (write) => post({ type: 'cookie', write }));
    if (!run.options) return (kept as ScriptExecutor).eval(run.script, run.context);
    const executor = new ScriptExecutor({ ...run.options, host: bridgesFor(run) });
    if (!run.keep) return executor.executeScript(run.script, run.context);
    await executor.initialize();
    kept = executor;
    return executor.eval(run.script, run.context);
  };

  return (message) => {
    switch (message.type) {
      case 'ping':
        post({ type: 'pong' });
        return;
      case 'close':
        kept?.dispose();
        kept = undefined;
        return;
      case 'reply': {
        if (message.cookies) cookies?.refresh(message.cookies, message.cookieWrites);
        const pending = calls.get(message.id);
        calls.delete(message.id);
        if (message.error !== undefined) pending?.reject(new Error(message.error));
        else pending?.resolve(message.value);
        return;
      }
      case 'run':
        calls.clear();
        runScript(message)
          .then((result) => post({ type: 'done', result }))
          .catch((error: unknown) => post({ type: 'failed', message: errorText(error) }));
    }
  };
}
