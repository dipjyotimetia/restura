/** What an OpenAPI import keeps of itself, for the next import to compare with. */
import { z } from 'zod';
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

const row = z.looseObject({ key: z.string(), value: z.string(), enabled: z.boolean() });
const text = z.string().optional();
const openApiImport = z.looseObject({
  title: z.string(),
  description: text,
  variables: z.array(row),
  operations: z.array(
    z.looseObject({
      itemId: z.string(),
      method: z.string(),
      path: z.string(),
      operationId: text,
      request: z.looseObject({
        name: z.string(),
        method: z.string(),
        url: z.string(),
        headers: z.array(row),
        params: z.array(row),
        body: z.looseObject({ type: z.string(), raw: text, formData: z.array(row).optional() }),
        auth: z.looseObject({ type: z.string() }),
      }),
    })
  ),
});

/**
 * The spec copy of a collection. A damaged one counts as none: the update then
 * keeps everything the user has.
 */
export function readOpenApiImport(collection: Collection): OpenApiImport | undefined {
  return openApiImport.safeParse(collection.openapiImport).success
    ? collection.openapiImport
    : undefined;
}
