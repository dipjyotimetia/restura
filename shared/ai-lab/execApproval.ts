// Approval gate for the `http-exec` target. The request is written by a model
// (steered by dataset rows or an imported eval file), so it is never sent until
// the user approves its method and origin. Each distinct (method, origin) pair
// is asked once per run; GET/HEAD/OPTIONS to an origin the user already
// approved for any method go through without asking again.
// The approval covers only the origin of the URL shown, so the injected
// executor must not follow redirects (the renderer's `executeExtractedRequest`
// sends with followRedirects:false and returns the 3xx as the response).
import type { RunRequestFn } from './evalCore';

export interface ExecApprovalRequest {
  method: string;
  origin: string;
  /** The first URL seen for this pair, shown so the user knows what is being sent. */
  url: string;
}

export type ExecApprovalDecision = 'approved' | 'denied';

export type AskExecApproval = (
  request: ExecApprovalRequest,
  signal?: AbortSignal
) => Promise<ExecApprovalDecision>;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function originOf(url: string): string {
  try {
    const origin = new URL(url).origin;
    if (origin && origin !== 'null') return origin;
  } catch {
    // fall through
  }
  throw new Error(`request URL is not an absolute http(s) URL: ${url.slice(0, 200)}`);
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

/**
 * Wrap a request executor so every new (method, origin) pair needs the user's
 * approval first. Create one gate per run: decisions (including denials, so a
 * dataset does not re-prompt per row) last for that run only.
 */
export function createExecApprovalGate(
  runRequest: RunRequestFn,
  ask: AskExecApproval
): RunRequestFn {
  const decisions = new Map<string, Promise<ExecApprovalDecision>>();
  const approvedOrigins = new Set<string>();

  return async (req, signal) => {
    const method = req.method.toUpperCase();
    const origin = originOf(req.url);
    const key = `${method} ${origin}`;
    if (!(SAFE_METHODS.has(method) && approvedOrigins.has(origin))) {
      let decision = decisions.get(key);
      if (!decision) {
        decision = ask({ method, origin, url: req.url }, signal).then(
          (result) => {
            if (result === 'approved') approvedOrigins.add(origin);
            return result;
          },
          // A failed or cancelled prompt is a denial, but only for this cell:
          // forget it so a later cell can ask again.
          (error: unknown) => {
            decisions.delete(key);
            throw error;
          }
        );
        decisions.set(key, decision);
      }
      if ((await abortable(decision, signal)) !== 'approved') {
        throw new Error(`not approved: ${method} ${origin}`);
      }
    }
    return runRequest(req, signal);
  };
}
