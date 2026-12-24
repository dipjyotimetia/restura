/**
 * Renderer glue for contract validation: find the spec that applies to a saved
 * request (nearest folder override, else the collection's), load it once, and
 * check an HTTP response against it with the shared `checkExchange`.
 *
 * Used by the interactive send (response pane) and the app collection runner;
 * the CLI calls the same shared core with its own spec loader.
 */
import { type ContractCheck, checkExchange } from '@shared/contracts/check';
import type { LoadedContract } from '@shared/contracts/spec';
import type {
  Response as ApiResponse,
  Collection,
  CollectionItem,
  ContractSpecSource,
  HttpRequest,
} from '@/types';
import { loadContractSpec } from './specLoader';

/** URL sources are re-fetched after this long so an edited spec is picked up. */
const CACHE_TTL_MS = 5 * 60_000;
/** A spec that failed to load is tried again after this long. */
const FAILED_TTL_MS = 10_000;

interface CacheEntry {
  expiresAt: number;
  loaded: Promise<LoadedContract | { error: string }>;
}
const cache = new Map<string, CacheEntry>();

/** Drop cached specs (tests, and after the user edits an attached spec). */
export function clearContractCache(): void {
  cache.clear();
}

function findSpecOverride(
  items: readonly CollectionItem[],
  itemId: string
): { found: boolean; spec?: ContractSpecSource } {
  for (const item of items) {
    if (item.id === itemId) return { found: true };
    if (item.items) {
      const inner = findSpecOverride(item.items, itemId);
      if (inner.found) {
        const spec = inner.spec ?? (item.type === 'folder' ? item.contractSpec : undefined);
        return spec ? { found: true, spec } : { found: true };
      }
    }
  }
  return { found: false };
}

/** The spec attached to a request: nearest folder `contractSpec`, else the collection's. */
export function contractSourceFor(
  collection: Collection | undefined,
  itemId: string | undefined
): ContractSpecSource | undefined {
  if (!collection) return undefined;
  const source =
    (itemId ? findSpecOverride(collection.items, itemId).spec : undefined) ??
    collection.contractSpec;
  if (!source || (source.kind !== undefined && source.kind !== 'openapi')) return undefined;
  return source;
}

function loadCached(source: ContractSpecSource): Promise<LoadedContract | { error: string }> {
  const key = JSON.stringify(source);
  const hit = cache.get(key);
  if (hit && Date.now() < hit.expiresAt) return hit.loaded;
  const loaded = loadContractSpec(source).then((r): LoadedContract | { error: string } => {
    if (r.ok) return { spec: r.spec, schemaDialect: r.schemaDialect };
    // The user fixes the spec or its server and sends again; a run of many
    // requests still shares the one failure.
    entry.expiresAt = Date.now() + FAILED_TTL_MS;
    return { error: r.error };
  });
  const entry: CacheEntry = { expiresAt: Date.now() + CACHE_TTL_MS, loaded };
  cache.set(key, entry);
  return loaded;
}

export interface CheckResponseContractArgs {
  collection: Collection | undefined;
  /** The saved request's item id (folder overrides are found from it). */
  itemId: string | undefined;
  request: Pick<HttpRequest, 'method' | 'url' | 'contractRef'>;
  /** The URL as sent, variables substituted. */
  sentUrl: string;
  response: Pick<ApiResponse, 'status' | 'headers' | 'body' | 'bodyEncoding' | 'download'>;
}

/** Validating a larger body would hold the window up for seconds. */
const MAX_CHECKED_CHARS = 10 * 1024 * 1024;

function bodyUnchecked(response: CheckResponseContractArgs['response']): string | undefined {
  if (response.download) return 'The body was saved to a file, so it was not checked.';
  if (response.body.length > MAX_CHECKED_CHARS)
    return 'The body is over 10 MB, too large to check.';
  return undefined;
}

/**
 * Validate `response` against the request's attached spec. Returns `undefined`
 * when no spec is attached (nothing is shown), and a `skipped` check when one is
 * attached but cannot be loaded, so a broken spec never reads as a pass.
 */
export async function checkResponseContract(
  args: CheckResponseContractArgs
): Promise<ContractCheck | undefined> {
  const source = contractSourceFor(args.collection, args.itemId);
  if (!source) return undefined;
  const loaded = await loadCached(source);
  if ('error' in loaded) {
    return {
      status: 'skipped',
      violations: [],
      reason: `Spec could not be loaded: ${loaded.error}`,
    };
  }
  const unread = bodyUnchecked(args.response);
  if (unread) return { status: 'skipped', violations: [], reason: unread };
  try {
    return await checkExchange({
      contract: loaded,
      method: args.request.method,
      url: args.sentUrl,
      operationId: args.request.contractRef?.operationId,
      status: args.response.status,
      headers: args.response.headers,
      body: args.response.body,
      bodyEncoding: args.response.bodyEncoding,
    });
  } catch (err) {
    return {
      status: 'skipped',
      violations: [],
      reason: `Contract check failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
