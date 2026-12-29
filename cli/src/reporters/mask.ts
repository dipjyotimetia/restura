import { secretMasker } from '@shared/secrets/mask-values';
import type { LoadedRequest } from '../runner/collectionLoader.js';
import type { Reporter, RequestRunResult, RunMeta, RunResult } from './types.js';

/** Fields whose keys come from a server or a file. All other keys are the report's own. */
const FREE_KEYS: ReadonlySet<string> = new Set([
  'headers',
  'metadata',
  'responseHeaders',
  'trailers',
]);
/** Fields with a fixed set of values, which reporters branch on. */
const FIXED_VALUES: ReadonlySet<string> = new Set(['effect', 'kind', 'phase', 'status', 'type']);

/** `value` with the secrets out of every string in it. */
function maskReport<T>(value: T, secrets: Iterable<string>): T {
  const mask = secretMasker(secrets);
  const walk = (entry: unknown, field?: string): unknown => {
    if (typeof entry === 'string') return mask(entry);
    if (Array.isArray(entry)) return entry.map((item) => walk(item));
    if (entry === null || typeof entry !== 'object') return entry;
    if (Object.getPrototypeOf(entry) !== Object.prototype) return entry;
    const free = field !== undefined && FREE_KEYS.has(field);
    return Object.fromEntries(
      Object.entries(entry).map(([key, item]) => {
        if (free) return [mask(key), walk(item)];
        return [key, FIXED_VALUES.has(key) && typeof item === 'string' ? item : walk(item, key)];
      })
    );
  };
  return walk(value) as T;
}

/**
 * Hides known values from every reporter, the live ones too. The rules in `redact.ts` know
 * credentials by name or shape; these come from a private environment file or, with
 * `--allow-env`, from the machine. `secrets` may grow during the run.
 */
export class MaskingReporter implements Reporter {
  private readonly inner: Reporter;
  private readonly secrets: ReadonlySet<string>;

  constructor(inner: Reporter, secrets: ReadonlySet<string>) {
    this.inner = inner;
    this.secrets = secrets;
  }

  onStart(meta: RunMeta) {
    return this.inner.onStart?.(maskReport(meta, this.secrets));
  }
  onRequestStart(request: LoadedRequest) {
    return this.inner.onRequestStart?.(maskReport(request, this.secrets));
  }
  onRequestComplete(result: RequestRunResult) {
    return this.inner.onRequestComplete?.(maskReport(result, this.secrets));
  }
  onEnd(result: RunResult) {
    return this.inner.onEnd(maskReport(result, this.secrets));
  }
}
