/**
 * Messages between the window and a script worker. One worker runs one script at
 * a time, so a reply never needs to say which run it belongs to.
 *
 * `pm.sendRequest`, `pm.vault` and `rs.judge` return promises in the sandbox, so
 * they are calls to the window, where the permission checks, the SSRF-guarded send
 * path and the keychain stay. `pm.cookies` is synchronous, which a message cannot
 * be: the worker answers reads from a copy of the cookies that script may see, and
 * sends every write to the window, which checks and applies it to the real jar.
 */
import type {
  PmCookieAdapter,
  PmCookieRecord,
  ScriptContext,
  ScriptExecutorOptions,
  ScriptHostBridges,
  ScriptResult,
} from '@shared/scripts/script-executor';
import type { PmRequestInfo } from '@shared/scripts/script-executor-types';
import type { CookieItem } from '@/features/http/lib/cookieJar';

export interface ScriptCookieView {
  cookies: CookieItem[];
  /** Set when `pm.cookies.jar()` is limited to one host (see `scopeCookieAdapter`). */
  limit?: { currentUrl: string | undefined; inCollection: boolean };
}

export type CookieWrite =
  | { op: 'add'; url: string; cookie: PmCookieRecord }
  | { op: 'unset'; url: string; name: string }
  | { op: 'clear'; url: string };

export function applyCookieWrite(adapter: PmCookieAdapter, write: CookieWrite): void {
  if (write.op === 'add') adapter.add(write.url, write.cookie);
  else if (write.op === 'unset') adapter.unset(write.url, write.name);
  else adapter.clear(write.url);
}

export type EvalContext = Pick<ScriptContext, 'request' | 'response'> & { info?: PmRequestInfo };

export type SandboxOptions = Omit<ScriptExecutorOptions, 'host'>;

type AsyncBridge = Exclude<keyof ScriptHostBridges, 'cookies'>;

export type HostCall =
  | { op: 'sendRequest'; args: Parameters<NonNullable<ScriptHostBridges['sendRequest']>> }
  | { op: 'judge'; args: Parameters<NonNullable<ScriptHostBridges['judge']>> }
  | { op: 'vault.get'; args: [key: string] }
  | { op: 'vault.set'; args: [key: string, value: string] }
  | { op: 'vault.unset'; args: [key: string] };

export type ToWorker =
  | {
      type: 'run';
      script: string;
      context: EvalContext;
      /** Absent: run in the sandbox that the last `keep` run left. */
      options?: SandboxOptions;
      /** Keep the sandbox for the next run (message assertions). */
      keep: boolean;
      bridges: readonly AsyncBridge[];
      cookies?: ScriptCookieView | undefined;
    }
  | {
      type: 'reply';
      id: number;
      value?: unknown;
      error?: string;
      /** The jar as it is now, after `cookieWrites` of this script's writes. */
      cookies?: ScriptCookieView | undefined;
      cookieWrites: number;
    }
  /** Free the kept sandbox. */
  | { type: 'close' }
  | { type: 'ping' };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'pong' }
  | ({ type: 'call'; id: number } & HostCall)
  | { type: 'cookie'; write: CookieWrite }
  | { type: 'done'; result: ScriptResult }
  /** The sandbox itself broke; the window drops this worker. */
  | { type: 'failed'; message: string };

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
