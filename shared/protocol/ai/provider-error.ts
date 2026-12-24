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

/** A quoted string from text that is not valid JSON, so its escapes may not be either. */
function unquote(quoted: string): string {
  try {
    return String(JSON.parse(quoted));
  } catch {
    return quoted.slice(1, -1);
  }
}

/**
 * The sentence a provider wrote for people, out of its JSON error body:
 * `{error:{message}}` (OpenAI, Anthropic, Gemini, also in an array), `{error}`
 * (Ollama) or `{message}` (Bedrock). A router that only says "Provider returned
 * error" keeps the real reason in `error.metadata.raw`, so that follows it. A
 * body that is not one of these comes back unchanged.
 */
export function readableProviderError(body: string, nested = false): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // The preview is cut at a few KB, so a long body can end mid-JSON.
    const cut = /^\s*[[{][\s\S]*?"message"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(body)?.[1];
    return cut ? (text(unquote(cut)) ?? body) : body;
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
  return raw && !nested ? `${message}: ${readableProviderError(raw, true)}` : message;
}

/** Why a reply stopped halfway. A bare "terminated" says nothing to a reader. */
export function lostConnectionMessage(err: unknown): string {
  if (err instanceof ResponseTooLargeError) return err.message;
  return `The connection to the provider was lost before the reply finished (${messageWithRootCause(err)}).`;
}
