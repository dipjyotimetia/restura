import { isConfiguredAuth } from '@shared/auth/inheritance';
import { isRecord, readKey, withKey } from '@shared/object-keys';
import { internalToOC } from '@shared/opencollection/from-internal';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import { blankRequestSecrets } from '@shared/secrets/request-secret-slots';
import type { AuthConfig, Collection, CollectionItem, CollectionRequest } from '@/types';
import { requestContentKey } from './requestContentKey';

export interface StoredRequest {
  /** The request as its file holds it: secrets blank, unsupported settings gone. */
  request: CollectionRequest;
  /** Content keys of that file, without and with inline secrets. */
  keys: string[];
}

function writeAndRead(collection: Collection): CollectionRequest | undefined {
  try {
    return ocToInternal(internalToOC(collection)).items[0]?.request;
  } catch {
    return undefined; // Not writable, so it equals nothing on disk.
  }
}

const contentKey = (request: CollectionRequest) =>
  requestContentKey({ name: '', request: { ...request, name: '' } });

/** What a save and a reload of `item` give back. The folder format does not hold every field. */
export function storedRequest(item: CollectionItem): StoredRequest | undefined {
  const collection: Collection = { id: '', name: '', items: [item] };
  const request = writeAndRead(redactCollectionSecrets(collection));
  if (!request) return undefined;
  const withSecrets = writeAndRead(collection);
  return { request, keys: [request, withSecrets ?? request].map(contentKey) };
}

/** Whether `disk` says what a save of the stored request wrote, apart from the name and the ids. */
export function isUnchangedOnDisk(
  stored: StoredRequest | undefined,
  disk: CollectionRequest
): boolean {
  return stored?.keys.includes(contentKey(disk)) ?? false;
}

/**
 * What an unset auth means comes from disk: an import marks "No Auth" on the
 * item, which disk replaces, so without this the request would inherit.
 */
function withDiskInherit(kept: CollectionRequest, disk: AuthConfig | undefined): CollectionRequest {
  const own = readKey(kept, 'auth') as AuthConfig | undefined;
  if (isConfiguredAuth(own) || own?.inherit === disk?.inherit) return kept;
  const { inherit: _previous, ...rest } = own ?? { type: 'none' as const };
  return withKey(kept, 'auth', {
    ...rest,
    ...(disk?.inherit !== undefined && { inherit: disk.inherit }),
  });
}

/**
 * The request of an untouched file, with what only memory holds (settings, a
 * leftover body). Inline secrets stay only when the file has them: the rest of
 * the collection may have changed, and a new `{{baseUrl}}` sends them elsewhere.
 */
export function keepUntouched(
  previous: CollectionRequest,
  stored: StoredRequest | undefined,
  disk: CollectionRequest
): CollectionRequest {
  const inFile = stored?.keys[1] === contentKey(disk);
  const kept = { ...(inFile ? previous : blankRequestSecrets(previous)), name: disk.name };
  return withDiskInherit(kept, readKey(disk, 'auth') as AuthConfig | undefined);
}

/** A changed request from disk, with the fields of `previous` that its file cannot hold. */
export function keepUnstoredFields(
  previous: CollectionRequest,
  disk: CollectionRequest
): CollectionRequest {
  if (previous.type !== 'http' || disk.type !== 'http') return disk;
  // The new version may go to another host, so secrets do not come along.
  const { httpVersion: _stored, ...unstored } = blankRequestSecrets(previous).settings ?? {};
  const settings = { ...unstored, ...disk.settings };
  const contractRef = disk.contractRef ?? previous.contractRef;
  return {
    ...disk,
    ...(Object.keys(settings).length > 0 && { settings }),
    ...(contractRef && { contractRef }),
  };
}

function mcpTarget(params: unknown): unknown {
  if (typeof params !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(params);
    return isRecord(parsed) ? (parsed.name ?? parsed.uri) : undefined;
  } catch {
    return params;
  }
}

/**
 * What a request calls: its endpoint and the operation there. Requests to one
 * GraphQL, JSON-RPC or MCP address differ only in the operation.
 */
export function requestTarget(request: CollectionRequest | undefined): string | undefined {
  if (!request || !readKey(request, 'url')) return undefined;
  const parts = ['type', 'method', 'url', 'service', 'body', 'defaultMethod'].map((key) => [
    key,
    readKey(request, key),
  ]);
  return requestContentKey({
    name: '',
    request: Object.fromEntries([
      ...parts,
      ['tool', mcpTarget(readKey(request, 'defaultParams'))],
    ]) as CollectionRequest,
  });
}
