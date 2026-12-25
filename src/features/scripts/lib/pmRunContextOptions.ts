import type { Response as ApiResponse } from '@/types';
import type { PmExecutionLocation, PmRequestInfo } from './scriptExecutor';

/**
 * Collection-runner context threaded through `ctx.protocolOptions` —
 * `pm.collectionVariables` / `pm.iterationData` / `pm.info` /
 * `pm.execution.location`. Shared by every protocol module's
 * `protocolOptions` narrowing so the shape only needs to be validated once;
 * each module spreads the result and layers its own protocol-specific
 * fields (e.g. gRPC's `protoContent`) on top.
 */
export interface PmRunContextOptions {
  collectionVars?: Record<string, string>;
  /** The environment's own values: `pm.environment` reads only these (Postman). */
  environmentVars?: Record<string, string>;
  iterationData?: Record<string, unknown>;
  info?: Pick<PmRequestInfo, 'iteration' | 'iterationCount'>;
  location?: PmExecutionLocation;
  /**
   * The Collection run sets this where the protocol can stop before sending:
   * a pre-request `pm.execution.skipRequest()` then sends nothing and runs no
   * test script. Interactive Send leaves it unset.
   */
  honorSkipRequest?: boolean;
  /**
   * The collection the request is saved in. Its script permissions gate
   * `rs.vault` and the cookie jar beyond the current host; absent = both off.
   */
  collectionId?: string;
}

export function readPmRunContextOptions(
  raw: Record<string, unknown> | undefined
): PmRunContextOptions {
  if (!raw) return {};
  const out: PmRunContextOptions = {};
  if (raw.collectionVars && typeof raw.collectionVars === 'object') {
    out.collectionVars = raw.collectionVars as Record<string, string>;
  }
  if (raw.environmentVars && typeof raw.environmentVars === 'object') {
    out.environmentVars = raw.environmentVars as Record<string, string>;
  }
  if (raw.iterationData && typeof raw.iterationData === 'object') {
    out.iterationData = raw.iterationData as Record<string, unknown>;
  }
  if (raw.info && typeof raw.info === 'object') {
    out.info = raw.info as Pick<PmRequestInfo, 'iteration' | 'iterationCount'>;
  }
  if (raw.location && typeof raw.location === 'object') {
    out.location = raw.location as PmExecutionLocation;
  }
  if (raw.honorSkipRequest === true) out.honorSkipRequest = true;
  if (typeof raw.collectionId === 'string' && raw.collectionId !== '') {
    out.collectionId = raw.collectionId;
  }
  return out;
}

/**
 * Placeholder returned by a protocol that stopped before sending because of
 * `skipRequest()`. The Collection run reads the sentinel from the script
 * result and discards this response.
 */
export function skippedPlaceholderResponse(requestId: string): ApiResponse {
  return {
    id: `skipped-${requestId}`,
    requestId,
    status: 0,
    statusText: 'Skipped',
    headers: {},
    body: '',
    size: 0,
    time: 0,
    timestamp: Date.now(),
  };
}
