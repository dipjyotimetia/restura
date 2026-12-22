/**
 * Langfuse's OTLP endpoint and headers, as its own SDK builds them. Its span
 * processor takes no HTTP agent, so the exporter is built here to reach
 * Langfuse through a proxy and to dial only the address that was checked.
 */
export function langfuseOtlp(
  baseUrl: string,
  publicKey: string,
  secretKey: string
): { url: string; headers: Record<string, string> } {
  return {
    url: `${baseUrl.replace(/\/+$/, '')}/api/public/otel/v1/traces`,
    headers: {
      Authorization: `Basic ${btoa(`${publicKey}:${secretKey}`)}`,
      'x-langfuse-public-key': publicKey,
      'x-langfuse-ingestion-version': '4',
    },
  };
}

/**
 * For every agent telemetry target. Langfuse's own exporter drops a batch over 64 MiB. A batch holds at most 512
 * spans of a few short attributes, so capping each value keeps one far below it.
 */
export const AGENT_SPAN_LIMITS = { attributeValueLengthLimit: 4096 };
