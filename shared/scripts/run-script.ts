/**
 * How a host runs one script. The CLI and Node run the sandbox in process; the
 * app hands in a runner that uses a Web Worker, so an endless or heavy script
 * cannot freeze the window (ADR 0015). There is no default on purpose: a host
 * that forgets to choose does not compile.
 */
import ScriptExecutor, {
  type ScriptContext,
  type ScriptExecutorOptions,
  type ScriptResult,
} from './script-executor';
import type { ScriptPhaseHost } from './script-phase';

export interface ScriptRun {
  options: ScriptExecutorOptions;
  script: string;
  context: Pick<ScriptContext, 'request' | 'response'>;
  /** Aborting it rejects the run with the signal's reason. */
  signal?: AbortSignal | undefined;
}

export type RunScript = (run: ScriptRun) => Promise<ScriptResult>;

/** On the calling thread, which stays blocked while the script computes. */
export const runScriptInProcess: RunScript = async ({ options, script, context, signal }) => {
  signal?.throwIfAborted();
  const result = await new ScriptExecutor(options).executeScript(script, context);
  signal?.throwIfAborted();
  return result;
};

/** The CLI's host: no bridges (no cookie jar, keychain or sub-request path) and no globals. */
export const NO_SCRIPT_HOST: ScriptPhaseHost = { run: runScriptInProcess };
