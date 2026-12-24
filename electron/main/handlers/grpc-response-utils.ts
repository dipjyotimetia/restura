/** Size estimate and error-message sanitising for gRPC responses (split out of grpc-handler.ts). */

import type { IpcMainEvent } from 'electron';
import { EVENT_PREFIX, eventChannel } from '../../shared/channels';

/** Stream ids must be safe to embed in an IPC channel name (mirrors the schema). */
export const SAFE_GRPC_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * `onInvalid` for grpc:startStream: a schema-rejected start still settles the
 * renderer's stream with `grpc:error:<id>`, but only when the raw (untrusted) id
 * is safe to put in a channel name; otherwise there is nothing to address.
 */
export function reportInvalidStreamStart(
  event: IpcMainEvent,
  rawInput: unknown,
  message: string
): void {
  const rawId =
    rawInput && typeof rawInput === 'object' ? (rawInput as { id?: unknown }).id : undefined;
  if (typeof rawId !== 'string' || !SAFE_GRPC_ID_RE.test(rawId)) return;
  if (event.sender.isDestroyed()) return;
  try {
    event.sender.send(eventChannel(EVENT_PREFIX.grpc.error, rawId), {
      status: 3,
      details: `Invalid stream request: ${sanitizeErrorMessage(message)}`,
    });
  } catch {
    // Sender went away mid-send.
  }
}

// Helper to estimate object size in bytes
export function estimateSize(obj: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(obj), 'utf8');
  } catch {
    return 0;
  }
}

// Sanitize error messages to remove internal details
export function sanitizeErrorMessage(message: string | undefined): string {
  if (!message) return 'Unknown error';

  // Remove file paths
  let sanitized = message.replace(/\/[^\s]+\.(ts|js|proto)/g, '[file]');

  // Remove stack traces
  sanitized = sanitized.replace(/\s+at\s+.+/g, '');

  // Remove internal error codes/references
  sanitized = sanitized.replace(/\[internal:[^\]]+\]/gi, '');

  // Node's advice for its own command line; in the app the CA goes in Settings → Certificates.
  sanitized = sanitized.replace(
    /;? if the root CA is installed locally, try running Node.*?--use-system-ca/i,
    ''
  );

  // Truncate very long messages
  if (sanitized.length > 500) {
    sanitized = `${sanitized.substring(0, 500)}...`;
  }

  return sanitized || 'Unknown error';
}
