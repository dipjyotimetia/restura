import ScriptWorker from './script.worker?worker';
import type { ScriptWorkerLike } from './workerPool';

/** Split out so tests can replace the `?worker` import. */
export function createScriptWorker(): ScriptWorkerLike {
  return new ScriptWorker({ name: 'restura-scripts' }) as unknown as ScriptWorkerLike;
}
