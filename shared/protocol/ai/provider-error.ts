import { messageWithRootCause } from '@shared/protocol/error-chain';
import { ResponseTooLargeError } from './bounded-read';

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * The sentence a provider wrote for people, out of its JSON error body:
 * `{error:{message}}` (OpenAI, Anthropic, Gemini, also in an array), `{error}`
 * (Ollama) or `{message}` (Bedrock). A router that only says "Provider returned
 * error" keeps the real reason in `error.metadata.raw`, so that follows it. A
 * body that is not one of these comes back unchanged.
 */
export function readableProviderError(body: string, depth = 0): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // The preview is cut at a few KB, so a long body can end mid-JSON.
    const cut = /^\s*[[{][\s\S]*?"message"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(body)?.[1];
    return cut ? readableProviderError(`{"message":${cut}}`, depth + 1) : body;
  }
  const root: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  const error = field(root, 'error');
  const message =
    text(field(error, 'message')) ??
    text(error) ??
    text(field(root, 'message')) ??
    text(field(root, 'Message'));
  if (!message) return body;
  const raw = text(field(field(error, 'metadata'), 'raw'));
  return raw && depth === 0 ? `${message}: ${readableProviderError(raw, 1)}` : message;
}

/** Why a reply stopped halfway. A bare "terminated" says nothing to a reader. */
export function lostConnectionMessage(err: unknown): string {
  if (err instanceof ResponseTooLargeError) return err.message;
  return `The connection to the provider was lost before the reply finished (${messageWithRootCause(err)}).`;
}
