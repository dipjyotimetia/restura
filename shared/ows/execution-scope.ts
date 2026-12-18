/**
 * Abort and timeout scopes shared by the workflow executors (OWS and Arazzo).
 *
 * A scope is an AbortController linked to a parent signal plus an optional
 * timer. Aborts carry a typed reason so callers can tell a timeout from a stop.
 */
export class ExecutionTimeoutError extends Error {}
export class ExecutionStoppedError extends Error {}

const DEFAULT_STOPPED_MESSAGE = 'Workflow stopped.';

export function signalError(
  signal: AbortSignal,
  stoppedMessage: string = DEFAULT_STOPPED_MESSAGE
): Error {
  if (signal.reason instanceof ExecutionTimeoutError) return signal.reason;
  if (signal.reason instanceof ExecutionStoppedError) return signal.reason;
  return new ExecutionStoppedError(stoppedMessage);
}

export interface ExecutionScope {
  signal: AbortSignal;
  dispose: () => void;
}

export function createExecutionScope(
  parent: AbortSignal | undefined,
  timeout: number | undefined,
  timeoutMessage: string,
  stoppedMessage: string = DEFAULT_STOPPED_MESSAGE
): ExecutionScope {
  const controller = new AbortController();
  const abortFromParent = () =>
    controller.abort(parent ? signalError(parent, stoppedMessage) : undefined);
  if (parent?.aborted) abortFromParent();
  else parent?.addEventListener('abort', abortFromParent, { once: true });

  const timer =
    timeout === undefined
      ? undefined
      : setTimeout(() => controller.abort(new ExecutionTimeoutError(timeoutMessage)), timeout);
  return {
    signal: controller.signal,
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer);
      parent?.removeEventListener('abort', abortFromParent);
    },
  };
}

export async function wait(
  ms: number,
  signal: AbortSignal,
  stoppedMessage: string = DEFAULT_STOPPED_MESSAGE
): Promise<void> {
  if (signal.aborted) throw signalError(signal, stoppedMessage);
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(signalError(signal, stoppedMessage));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Runs `operation` in a child scope; rejects as soon as the scope aborts. */
export async function withinScope<T>(
  parent: AbortSignal,
  timeout: number | undefined,
  timeoutMessage: string,
  operation: (signal: AbortSignal) => Promise<T>,
  stoppedMessage: string = DEFAULT_STOPPED_MESSAGE
): Promise<T> {
  const scope = createExecutionScope(parent, timeout, timeoutMessage, stoppedMessage);
  try {
    if (scope.signal.aborted) throw signalError(scope.signal, stoppedMessage);
    const result = Promise.resolve().then(() => operation(scope.signal));
    return await new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        scope.signal.removeEventListener('abort', onAbort);
        reject(signalError(scope.signal, stoppedMessage));
      };
      scope.signal.addEventListener('abort', onAbort, { once: true });
      result.then(
        (value) => {
          scope.signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          scope.signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });
  } finally {
    scope.dispose();
  }
}
