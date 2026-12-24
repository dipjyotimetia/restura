/**
 * How the app runs scripts: always in a worker. There is no fallback to the
 * window's own thread: a script that never ends would freeze the app there, so
 * when a worker cannot start the script fails with an error that says so.
 */
import type { RunScript } from '@shared/scripts/run-script';
import type { ScriptExecutorOptions, ScriptResult } from '@shared/scripts/script-executor';
import type { EvalContext, SandboxOptions, ScriptCookieView } from './protocol';
import { createScriptWorker } from './workerFactory';
import { type PooledWorker, ScriptWorkerError, ScriptWorkerPool } from './workerPool';

const pool = new ScriptWorkerPool(createScriptWorker);

/** What a script leaves when its sandbox was lost: an error, and no writes. */
function lostScript(error: ScriptWorkerError, options: ScriptExecutorOptions): ScriptResult {
  const { message } = error;
  return {
    success: false,
    logs: [{ type: 'error', message, timestamp: Date.now() }],
    errors: [message],
    variables: { ...options.envVars },
  };
}

/** `cookieView` gives the cookies a script for that URL may see; without it `pm.cookies` is empty. */
export function scriptWorkerRunner(
  cookieView?: (currentUrl: string | undefined) => ScriptCookieView
): RunScript {
  return async ({ options, script, context, signal }) => {
    const { host: bridges, ...sandbox } = options;
    try {
      return await pool.run({
        script,
        context,
        options: sandbox,
        bridges,
        cookieView:
          cookieView && bridges?.cookies ? () => cookieView(context.request?.url) : undefined,
        signal,
      });
    } catch (error) {
      if (error instanceof ScriptWorkerError) return lostScript(error, options);
      throw error;
    }
  };
}

/** For scripts with no host access: scorers. */
export const runScriptInWorker = scriptWorkerRunner();

/**
 * One sandbox kept for many evaluations (message assertions), in a worker of its
 * own: `globalThis` carries over from one message to the next.
 */
export class ScriptWorkerSession {
  private worker: PooledWorker | undefined;
  private options: SandboxOptions | undefined;

  constructor(options: SandboxOptions) {
    this.options = options;
  }

  async initialize(): Promise<void> {
    this.worker ??= pool.take();
  }

  async eval(script: string, context: EvalContext): Promise<ScriptResult> {
    if (!this.worker) throw new Error('ScriptWorkerSession.eval called before initialize()');
    const { options } = this;
    this.options = undefined;
    return this.worker.run({ script, context, keep: true, ...(options ? { options } : {}) });
  }

  /** End a running evaluation at once; it rejects. */
  stop(): void {
    if (this.worker?.active) this.worker.kill(new ScriptWorkerError('Script stopped'));
  }

  dispose(): void {
    const { worker } = this;
    this.worker = undefined;
    if (!worker?.alive) return;
    worker.closeSandbox();
    pool.release(worker);
  }
}
