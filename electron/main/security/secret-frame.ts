/**
 * SecretRef-backed `{{vars}}` in an outbound live-connection message (#890).
 *
 * The renderer keeps a desktop-secret token literal in the frame it sends
 * (ADR-0007: it never holds the value) and passes the referenced SecretRefs
 * alongside. Main resolves them here, right before the wire, and returns the
 * plaintext values so the connection's redactor can scrub a server echo before
 * anything reaches the renderer. The renderer has already refused a frame in
 * which a value (not the user) put a secret token, so every token here was
 * written in the composer.
 */
import type { ProtocolSecretValue } from '@shared/protocol/types';
import {
  encodeForJsonContext,
  replaceVariableTokensInJson,
} from '@shared/variables/json-string-scan';
import { resolveSecretVariableValues } from './secret-variable-materializer';

export interface MaterializedSecretText {
  /** The frame with every secret token substituted (plaintext: main only). */
  text: string;
  /** Plaintext as it went on the wire (raw and, in JSON strings, escaped). */
  secrets: string[];
}

/**
 * Substitute secret-variable tokens into `text`. With `json`, a token inside a
 * JSON string literal gets a JSON-escaped value (a quote in a secret stays one
 * string), the same rule the renderer applies to its own variables. Unknown
 * tokens stay as written. Throws (naming the variable, never a value) when a
 * secret is unavailable on this device.
 */
export async function materializeSecretText(
  text: string,
  secretVariables: Record<string, ProtocolSecretValue>,
  options: { json?: boolean; signal?: AbortSignal } = {}
): Promise<MaterializedSecretText> {
  const values = await resolveSecretVariableValues(secretVariables, options.signal);
  options.signal?.throwIfAborted();
  const secrets = new Set<string>();
  const out = replaceVariableTokensInJson(text, (name, raw, inString) => {
    if (!Object.hasOwn(values, name)) return raw;
    const value = encodeForJsonContext(values[name] as string, !!options.json && inString);
    secrets.add(values[name] as string);
    secrets.add(value);
    return value;
  });
  return { text: out, secrets: [...secrets] };
}
