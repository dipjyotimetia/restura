import type { FromWorker } from '@/features/scripts/lib/worker/protocol';
import { createSandboxHost } from '@/features/scripts/lib/worker/sandboxHost';
import type { ScriptWorkerLike } from '@/features/scripts/lib/worker/workerPool';

/** A script worker on this thread: the real sandbox end, over cloned, ordered, async messages. */
export function createInThreadScriptWorker(): ScriptWorkerLike {
  let alive = true;
  const worker: ScriptWorkerLike = {
    onmessage: null,
    onerror: null,
    terminate: () => {
      alive = false;
    },
    postMessage: (message) => {
      const data = structuredClone(message);
      queueMicrotask(() => {
        if (alive) handle(data);
      });
    },
  };
  const post = (message: FromWorker) => {
    const data = structuredClone(message);
    queueMicrotask(() => {
      if (alive) worker.onmessage?.({ data });
    });
  };
  const handle = createSandboxHost(post);
  post({ type: 'ready' });
  return worker;
}
