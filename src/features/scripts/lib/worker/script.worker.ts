/**
 * Web Worker that runs the script sandbox, so a script can only ever keep this
 * thread busy, never the window. Loaded as a Vite `?worker` chunk (same-origin:
 * allowed by the web, self-host and desktop `worker-src`).
 */
import type { FromWorker, ToWorker } from './protocol';
import { createSandboxHost } from './sandboxHost';

const scope = self as unknown as {
  onmessage: ((event: { data: ToWorker }) => void) | null;
  postMessage(message: FromWorker): void;
};

const handle = createSandboxHost((message) => scope.postMessage(message));
scope.onmessage = (event) => handle(event.data);
scope.postMessage({ type: 'ready' });
