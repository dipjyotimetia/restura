/** What an OpenAPI import keeps of itself, for the next import to compare with. */
import { isRecord } from '@shared/object-keys';
import type { Collection, HttpRequest, ImportedOperationRequest, OpenApiImport } from '@/types';

export function withoutIds<T extends { id: string }>(rows: readonly T[]): Omit<T, 'id'>[] {
  return rows.map(({ id: _id, ...row }) => row);
}

/** The fields the spec decides. The rest of a request is only ever the user's. */
export function importedRequest(request: HttpRequest): ImportedOperationRequest {
  const { name, method, url, headers, params, body, auth } = request;
  const { formData, ...rest } = body;
  return {
    name,
    method,
    url,
    headers: withoutIds(headers),
    params: withoutIds(params),
    body: { ...rest, ...(formData && { formData: withoutIds(formData) }) },
    auth,
  };
}

const isRows = (value: unknown) =>
  Array.isArray(value) &&
  value.every((row) => isRecord(row) && typeof row.key === 'string' && 'value' in row);

function isImportedOperation(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.request)) return false;
  const { request } = value;
  return (
    [value.itemId, value.method, value.path, request.name, request.method, request.url].every(
      (field) => typeof field === 'string'
    ) &&
    isRows(request.headers) &&
    isRows(request.params) &&
    isRecord(request.body) &&
    isRecord(request.auth)
  );
}

/**
 * The spec copy of a collection. A damaged one counts as none: the update then
 * keeps everything the user has.
 */
export function readOpenApiImport(collection: Collection): OpenApiImport | undefined {
  const saved: unknown = collection.openapiImport;
  const isUsable =
    isRecord(saved) &&
    typeof saved.title === 'string' &&
    isRows(saved.variables) &&
    Array.isArray(saved.operations) &&
    saved.operations.every(isImportedOperation);
  return isUsable ? collection.openapiImport : undefined;
}
