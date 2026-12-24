import type { WebContents } from 'electron';
import { bindRendererCleanup, disposeByOwner } from '../ipc/connection-cleanup';
import type { ValidatedHttpRequestConfig } from '../ipc/ipc-validators';
import type { LogEntry } from '../lifecycle/request-logger';
import { rememberRegressionStatus } from '../storage/regression-observations';
import type { HttpResponse } from './http-response-types';

interface ActiveHttpRequest {
  webContentsId: number;
  abort: AbortController;
}

const activeRequests = new Map<string, ActiveHttpRequest>();

/** Run one renderer request: registered for cancel, tied to its window, logged. */
export async function runRendererRequest(
  config: ValidatedHttpRequestConfig,
  sender: WebContents,
  send: (config: ValidatedHttpRequestConfig & { signal: AbortSignal }) => Promise<HttpResponse>,
  onComplete?: (entry: LogEntry) => void
): Promise<HttpResponse> {
  const activeRequest: ActiveHttpRequest = {
    webContentsId: sender.id,
    abort: new AbortController(),
  };
  if (activeRequests.has(config.requestId)) {
    throw new Error('A request with this request ID is already active.');
  }
  activeRequests.set(config.requestId, activeRequest);
  bindRendererCleanup(activeRequests, sender, (deadId) => {
    disposeByOwner(activeRequests, deadId, (entry) => entry.abort.abort());
  });
  const startTime = Date.now();
  let result: HttpResponse | undefined;
  let thrownError: string | undefined;
  try {
    result = await send({ ...config, signal: activeRequest.abort.signal });
  } catch (err) {
    thrownError = err instanceof Error ? err.message : String(err);
  } finally {
    // Identity check prevents an older completion from deleting a newer
    // request that legitimately reused the ID after owner cleanup.
    if (activeRequests.get(config.requestId) === activeRequest) {
      activeRequests.delete(config.requestId);
    }
  }
  if (onComplete) {
    onComplete({
      ts: startTime,
      method: config.method,
      url: config.url,
      status: result?.status ?? 0,
      durationMs: Date.now() - startTime,
      protocol: 'http',
      error: thrownError,
    });
  }
  if (thrownError !== undefined) throw new Error(thrownError);
  if (
    result &&
    result.status >= 100 &&
    result.status <= 599 &&
    !result.bodyNotice &&
    !result.download &&
    !activeRequest.abort.signal.aborted
  )
    result.regressionToken = rememberRegressionStatus(sender.id, result.status);
  return result as HttpResponse;
}

export function cancelRendererRequest(
  requestId: string,
  webContentsId: number
): { ok: true; alreadyDone?: true } | { ok: false; error: string } {
  const active = activeRequests.get(requestId);
  if (!active) return { ok: true, alreadyDone: true };
  if (active.webContentsId !== webContentsId) {
    return { ok: false, error: 'Request does not belong to this renderer.' };
  }
  // Keep the entry registered until the request handler's finally block.
  // This makes repeated cancel idempotent and prevents same-ID reuse while
  // the cancelled transport is still unwinding.
  active.abort.abort();
  return { ok: true };
}
