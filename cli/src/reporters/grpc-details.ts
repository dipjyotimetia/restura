import { redactDiagnosticText } from '@shared/collection-run/evidence';
import type { GrpcStatusDetail } from '@shared/protocol/grpc-status-details';
import type { GrpcStreamSummary } from './types.js';

/**
 * gRPC rich error details (google.rpc.Status, #1100) and the server-stream
 * window note (#1099) as every reporter shows them. Details are untrusted
 * server text that may carry tokens (DebugInfo stacks, ErrorInfo metadata), so
 * every rendering goes through the shared `redactDiagnosticText` scrubber and
 * stays bounded: a few details, each on one capped line, in text reports; the
 * structure, with long strings cut, in the JSON / HTML data.
 */

/** Details rendered as text lines; the rest are counted. */
export const MAX_RENDERED_DETAILS = 5;
/** Longest rendered detail line. */
export const MAX_DETAIL_LINE_CHARS = 300;
/** Longest string kept in a structured (JSON) detail. */
export const MAX_DETAIL_STRING_CHARS = 2000;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Decoded byte count of a base64 string. */
function base64Bytes(b64: string): number {
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function oneLine(detail: GrpcStatusDetail): string {
  const body =
    detail.value !== undefined
      ? JSON.stringify(detail.value)
      : detail.debug !== undefined
        ? JSON.stringify(detail.debug)
        : detail.raw !== undefined
          ? `(not decoded, ${base64Bytes(detail.raw)} bytes)`
          : '';
  const line = body ? `${detail.type}: ${body}` : detail.type;
  // JSON escapes control characters; the type URL is server text, so flatten it too.
  return clip(redactDiagnosticText(line.replace(/[\r\n]+/g, ' ')), MAX_DETAIL_LINE_CHARS);
}

/** `google.rpc.BadRequest: {"fieldViolations":[…]}` lines, at most MAX_RENDERED_DETAILS (+ a count). */
export function grpcDetailLines(details: readonly GrpcStatusDetail[] | undefined): string[] {
  if (!details || details.length === 0) return [];
  const lines = details.slice(0, MAX_RENDERED_DETAILS).map(oneLine);
  const more = details.length - MAX_RENDERED_DETAILS;
  if (more > 0) lines.push(`… ${more} more detail(s)`);
  return lines;
}

function redactDeep(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return clip(redactDiagnosticText(value), MAX_DETAIL_STRING_CHARS);
  }
  if (depth > 16 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, depth + 1);
  return out;
}

/** Structured details for the JSON / HTML reports: every string scrubbed and capped. */
export function redactStatusDetails(details: readonly GrpcStatusDetail[]): GrpcStatusDetail[] {
  return details.map((d) => redactDeep(d) as GrpcStatusDetail);
}

/** A note when a server stream's retained window dropped messages; undefined otherwise. */
export function grpcStreamNote(stream: GrpcStreamSummary | undefined): string | undefined {
  if (!stream || stream.dropped === 0) return undefined;
  return `gRPC stream: ${stream.dropped} of ${stream.received} messages dropped past the retention window; the ${stream.retained} most recent are kept (rs.response.messages)`;
}
