import type { S3SyncWireResponse } from '@shared/sync/s3';
import { z } from 'zod';

const workerResponse = z.object({
  status: z.number().int().min(200).max(599),
  etag: z.string().optional(),
  retryAfter: z.string().optional(),
  // The Worker emits unpadded base64url; the decoder expects this wire format.
  body: z
    .string()
    .refine((body) => body.length % 4 !== 1 && !/[^A-Za-z0-9_-]/u.test(body))
    .optional(),
});
const workerError = z.object({ error: z.string().min(1).max(240) });

/** The route's HTTP status and the upstream bucket status are distinct. */
export async function readWorkerSyncResponse(
  response: Response,
  signal?: AbortSignal
): Promise<S3SyncWireResponse> {
  let decoded: unknown;
  try {
    decoded = await response.json();
  } catch {
    signal?.throwIfAborted();
  }
  signal?.throwIfAborted();

  if (!response.ok) {
    // Do not surface arbitrary HTTP error bodies. The route's short, single-line
    // application error is useful for expected configuration and permission failures.
    const error = workerError.safeParse(decoded);
    const message = error.success ? error.data.error : undefined;
    if (message && !/[\r\n]/u.test(message)) throw new Error(message);
    throw new Error('The bucket request failed.');
  }

  const parsed = workerResponse.safeParse(decoded);
  if (!parsed.success) throw new Error('Invalid response from the collection sync server.');
  return parsed.data;
}
