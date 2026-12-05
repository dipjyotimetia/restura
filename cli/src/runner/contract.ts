import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { type ContractCheck, checkExchange } from '@shared/contracts/check';
import { type LoadedContract, loadContractFromText } from '@shared/contracts/spec';
import type { ContractSpecSource, HttpRequest } from '@shared/types';
import type { LoadedRequest } from './collectionLoader.js';
import type { ExecuteOutcome } from './executors/types.js';

/** Largest spec file the CLI reads (a spec is configuration, not data). */
const MAX_SPEC_BYTES = 20 * 1024 * 1024;

export interface CliContract {
  contract: LoadedContract;
  /** Where the spec came from, for messages. */
  label: string;
}

function isInside(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel === '' ? false : !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Load the OpenAPI spec a collection attaches (`x-restura-contract`):
 *  - `inline`: the embedded YAML/JSON text;
 *  - `file`: read from disk, a relative path resolved against the collection
 *    (its directory, or the directory holding a bundled `.yaml` file).
 *
 * `url` sources are not fetched by the CLI (no SSRF-guarded spec fetch here):
 * the run says so on stderr and validates nothing, rather than silently passing.
 * A spec that is attached but unreadable or invalid throws, so CI fails loudly
 * instead of running with no contract.
 */
export async function loadCliContract(
  source: ContractSpecSource | undefined,
  collectionPath: string,
  warn: (message: string) => void
): Promise<CliContract | undefined> {
  if (!source) return undefined;
  if (source.kind !== undefined && source.kind !== 'openapi') return undefined;
  let text: string;
  let label: string;
  if (source.source === 'inline') {
    if (!source.inline) throw new Error('contract spec: the embedded spec is empty');
    text = source.inline;
    label = 'embedded spec';
  } else if (source.source === 'file') {
    if (!source.filePath) throw new Error('contract spec: file source has no path');
    const info = await stat(collectionPath).catch(() => undefined);
    const base = info?.isFile() ? dirname(collectionPath) : collectionPath;
    // The path comes from the collection (imported, pulled or PR content), so it
    // must stay inside the collection's directory: no absolute paths, no `..`
    // escape, including through a symlink.
    if (isAbsolute(source.filePath)) {
      throw new Error('contract spec: the spec path must be relative to the collection');
    }
    const realBase = await realpath(base).catch(() => base);
    const path = await realpath(resolve(base, source.filePath)).catch(() =>
      resolve(base, source.filePath as string)
    );
    if (!isInside(realBase, path)) {
      throw new Error("contract spec: the spec path must stay inside the collection's directory");
    }
    const size = (await stat(path).catch(() => undefined))?.size;
    if (size === undefined) throw new Error(`contract spec: cannot read ${path}`);
    if (size > MAX_SPEC_BYTES) throw new Error(`contract spec: ${path} is larger than 20 MB`);
    text = await readFile(path, 'utf-8');
    label = path;
  } else {
    warn(
      '[restura] WARNING: the collection attaches an OpenAPI spec by URL, which the CLI does not ' +
        'fetch; contract validation is off for this run. Embed the spec or reference a file.\n'
    );
    return undefined;
  }
  try {
    return { contract: loadContractFromText(text), label };
  } catch (err) {
    throw new Error(
      `contract spec (${label}): ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Validate one HTTP result against the spec. `undefined` for a non-HTTP request
 * (nothing to check); a transport failure is `skipped` inside the shared check.
 */
export async function checkOutcomeContract(
  loaded: CliContract,
  item: LoadedRequest,
  outcome: ExecuteOutcome
): Promise<ContractCheck | undefined> {
  if (item.type !== 'http') return undefined;
  const req = item.request as HttpRequest;
  // A GraphQL request is HTTP-shaped but is not validated (the app's runner skips it too).
  if (req.body?.type === 'graphql') return undefined;
  if (outcome.errorMessage !== undefined && outcome.status === 0) {
    return { status: 'skipped', violations: [], reason: 'No response was received' };
  }
  return checkExchange({
    contract: loaded.contract,
    method: req.method,
    url: outcome.sentUrl ?? req.url,
    operationId: req.contractRef?.operationId,
    status: outcome.status,
    headers: outcome.responseHeaders ?? {},
    body: outcome.responseBody ?? '',
    bodyEncoding: outcome.responseBodyEncoding,
  });
}
