/**
 * Classify a request-time exchange into one of the request-shaped protocols
 * (REST / GraphQL / gRPC-web). Pure and dependency-free so the normalizer has
 * one source of truth for request classification.
 *
 * WebSocket and SSE are intentionally NOT decided here: CDP surfaces WebSockets
 * via a distinct `webSocketCreated` event and SSE is only knowable at response
 * time, so the `CdpNormalizer` owns those promotions directly.
 */
import { CAPTURE_LIMITS } from './schema';
import type { CapturedGraphql, CapturedHeader, CapturedProtocol } from './types';

export interface ClassifyInput {
  url: string;
  requestHeaders: CapturedHeader[];
  requestBodyText?: string;
}

export interface ClassifyResult {
  protocol: CapturedProtocol;
  graphql?: CapturedGraphql;
}

export function headerValue(headers: readonly CapturedHeader[], name: string): string | undefined {
  const lower = name.toLowerCase();
  return headers.find((header) => header.name.toLowerCase() === lower)?.value;
}

/** A GraphQL document, not a search endpoint's `{"query": "shoes"}`. */
const GRAPHQL_DOCUMENT =
  /^(?:[\s,\uFEFF]|#[^\n]*\n)*(?:\{|(?:query|mutation|subscription|fragment)\b[^{]*\{)/;

function parseGraphql(bodyText: string | undefined): CapturedGraphql | undefined {
  if (!bodyText) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return undefined;
  }
  const obj = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!obj || typeof obj !== 'object') return undefined;
  const query = (obj as Record<string, unknown>).query;
  if (typeof query !== 'string' || !GRAPHQL_DOCUMENT.test(query)) return undefined;
  const operationName = (obj as Record<string, unknown>).operationName;
  const match = /\b(query|mutation|subscription)\b/.exec(query);
  return {
    ...(typeof operationName === 'string'
      ? { operationName: operationName.slice(0, CAPTURE_LIMITS.operationName) }
      : {}),
    operationType: (match?.[1] as CapturedGraphql['operationType']) ?? 'query',
  };
}

export function classifyProtocol(input: ClassifyInput): ClassifyResult {
  const contentType = headerValue(input.requestHeaders, 'content-type') ?? '';
  if (contentType.toLowerCase().startsWith('application/grpc-web')) {
    return { protocol: 'grpc-web' };
  }

  const graphql = parseGraphql(input.requestBodyText);
  const looksLikeGraphqlUrl = /\/graphql\/?($|\?)/i.test(input.url);
  if (graphql && (looksLikeGraphqlUrl || contentType.toLowerCase().includes('json'))) {
    return { protocol: 'graphql', graphql };
  }
  // No readable document but a GraphQL endpoint: a persisted query or a GET. A
  // plain page load of the same URL (GraphiQL) is not a GraphQL request.
  if (
    looksLikeGraphqlUrl &&
    (input.requestBodyText || /[?&](?:query|extensions)=/.test(input.url))
  ) {
    return { protocol: 'graphql' };
  }

  return { protocol: 'rest' };
}
