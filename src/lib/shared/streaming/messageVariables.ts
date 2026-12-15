/**
 * `{{var}}` resolution for outbound streaming messages (WebSocket frames,
 * Socket.IO emits, MQTT publishes — #927 / #974).
 *
 * Uses the same scope merge as the HTTP send path
 * (`buildActiveRequestVariableResolution`: globals < environment chain <
 * collection < folders) plus the built-in `{{$dynamic}}` helpers, and returns
 * two copies of the text:
 *
 *  - `wire`    — what goes over the socket (every resolvable token substituted).
 *  - `display` — what the transcript shows: identical, except values of
 *                variables marked secret are replaced with `SECRET_MASK`.
 *
 * Desktop secret *handles* never reach the renderer. By default a token that
 * only resolves to a handle stays literal and is reported as unresolved. With
 * `deferSecrets` (a desktop transport whose Electron main resolves handles at
 * the wire edge, ADR-0007) it stays literal in both copies — the transcript
 * shows `{{name}}`, never the value — and is listed in `secretRefs` for main.
 * Unknown names that read as variables are reported too; other unknown tokens
 * (`{{#if a}}`, `{{"k":1}}`) are plain text, sent as written with no warning.
 * Resolution is single-pass over the original text — a substituted value is
 * never itself re-expanded — and nothing here writes back to any store.
 */

import type { SecretValue } from '@shared/secrets/secret-ref';
import {
  encodeForJsonContext,
  newJsonStringState,
  scanJsonString,
} from '@shared/variables/json-string-scan';
import { SecretVariableReferenceError } from '@shared/variables/secret-variable-token';
import { buildActiveRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import { applyDynamicVariables } from '@/lib/shared/dynamicVariables';
import { findVariableTokens, isPlainVariableName } from '@/lib/shared/variableTokens';

export const SECRET_MASK = '••••••';

export interface StreamingVariableScope {
  values: Record<string, string>;
  /** Names whose value must never be shown in a transcript. */
  secretNames: ReadonlySet<string>;
  /** Names that resolve only to a desktop secret handle (no renderer value). */
  handleNames: ReadonlySet<string>;
  /** The opaque SecretRef for each handle name, passed to main on desktop. */
  secretVariables?: Readonly<Record<string, SecretValue>>;
}

export interface ResolvedStreamingText {
  wire: string;
  display: string;
  /** Distinct token names left literal, in order of first appearance. */
  unresolved: string[];
  /** True when at least one secret value was substituted into `wire`. */
  usedSecret: boolean;
  /** `deferSecrets` only: distinct handle names left as tokens for main to resolve. */
  secretRefs: string[];
  /**
   * `deferSecrets` only: set when a substituted value carried a secret-handle
   * token. Main cannot tell where a token came from, so the send is refused.
   */
  refusal?: string;
}

/**
 * Snapshot the variable scope that applies to the active tab right now. The
 * returned `values` are a plain copy (collection, its scoped environments,
 * folders and globals as of this call), so the scope stays pinned to that tab's
 * collection however the active tab changes later. A flow that awaits before
 * resolving (secret writes, a confirm dialog) must take this snapshot first,
 * synchronously, and pass it down instead of relying on a default argument.
 */
export function getActiveStreamingVariableScope(): StreamingVariableScope {
  const { values, secretVariables, secretNames } = buildActiveRequestVariableResolution();
  return {
    values,
    secretNames: new Set(secretNames ?? []),
    handleNames: new Set(Object.keys(secretVariables)),
    secretVariables,
  };
}

export interface ResolveStreamingOptions {
  /**
   * Treat the text as JSON: a token inside a string literal gets a
   * JSON-escaped value, so a value containing `"` or `\` stays one string
   * instead of injecting structure. Tokens outside strings substitute raw
   * (unquoted numbers / objects keep working).
   */
  json?: boolean;
  /**
   * Keep secret-handle tokens for Electron main instead of reporting them
   * unresolved. Only for a send whose transport hands `secretRefs` to main.
   */
  deferSecrets?: boolean;
}

/** The SecretRefs main needs for `names` (unknown names are skipped). */
export function pickSecretVariables(
  scope: StreamingVariableScope,
  names: Iterable<string>
): Record<string, SecretValue> {
  const out: Record<string, SecretValue> = {};
  const refs = scope.secretVariables ?? {};
  for (const name of names) {
    const ref = refs[name];
    if (ref !== undefined && Object.hasOwn(refs, name)) out[name] = ref;
  }
  return out;
}

export function resolveStreamingText(
  text: string,
  scope: StreamingVariableScope,
  options: ResolveStreamingOptions = {}
): ResolvedStreamingText {
  const tokens = findVariableTokens(text);
  if (tokens.length === 0) {
    return { wire: text, display: text, unresolved: [], usedSecret: false, secretRefs: [] };
  }

  let wire = '';
  let display = '';
  let cursor = 0;
  let usedSecret = false;
  const unresolved: string[] = [];
  const written: string[] = [];
  const refs = scope.secretVariables;
  const isHandle = (name: string) => refs !== undefined && Object.hasOwn(refs, name);
  const json = newJsonStringState();
  // A substituted value is encoded for its context, so it leaves the string
  // state alone. A token left literal stays on the wire, and the grammar lets it
  // hold quotes (`{{a"b}}`), so its text advances the state like any other.
  const keepLiteral = (raw: string) => {
    wire += raw;
    display += raw;
    if (options.json) scanJsonString(raw, json);
  };
  const report = (name: string) => {
    const reportable =
      isPlainVariableName(name) || scope.handleNames.has(name) || name.startsWith('handle:');
    if (!reportable) return;
    if (!unresolved.includes(name)) unresolved.push(name);
  };
  const encode = (value: string) => encodeForJsonContext(value, !!options.json && json.inString);

  for (const token of tokens) {
    const raw = text.slice(token.start, token.end);
    const before = text.slice(cursor, token.start);
    wire += before;
    display += before;
    cursor = token.end;
    if (options.json) scanJsonString(before, json);

    const { name } = token;
    if (name.startsWith('$')) {
      const generated = applyDynamicVariables(`{{${name}}}`);
      if (generated === `{{${name}}}`) {
        report(name);
        keepLiteral(raw);
      } else {
        wire += encode(generated);
        display += encode(generated);
      }
      continue;
    }

    if (Object.hasOwn(scope.values, name)) {
      const value = scope.values[name] as string;
      wire += encode(value);
      if (scope.secretNames.has(name)) {
        usedSecret = true;
        display += SECRET_MASK;
      } else {
        display += encode(value);
      }
      continue;
    }

    if (options.deferSecrets && isHandle(name)) {
      written.push(name);
      keepLiteral(raw);
      continue;
    }

    report(name);
    keepLiteral(raw);
  }

  const rest = text.slice(cursor);
  wire += rest;
  const secretRefs = [...new Set(written)];
  const refusal = options.deferSecrets ? smuggledSecret(wire, written, isHandle) : undefined;
  return {
    wire,
    display: display + rest,
    unresolved,
    usedSecret,
    secretRefs,
    ...(refusal ? { refusal } : {}),
  };
}

/**
 * Main substitutes every handle token in the wire text, so the wire must hold
 * exactly the tokens written in the field: one a value brought in (or that a
 * value completed with the text around it) is refused, as on the HTTP path.
 */
function smuggledSecret(
  wire: string,
  written: readonly string[],
  isHandle: (name: string) => boolean
): string | undefined {
  const onWire = findVariableTokens(wire)
    .map((token) => token.name)
    .filter(isHandle);
  if (onWire.length === written.length && onWire.every((name, i) => name === written[i])) {
    return undefined;
  }
  const extra = onWire.find((name, i) => written[i] !== name) ?? written[0] ?? '';
  return new SecretVariableReferenceError('A variable', extra).message;
}

/**
 * `deferSecrets` text that the renderer then parses as JSON (Socket.IO args and
 * auth, #890): a JSON escape such as `\u007b` spells a secret token only once
 * parsed, where main would resolve it. Returns a refusal unless the parsed
 * strings and keys hold exactly the secret tokens written in `wire`.
 */
export function parsedSecretTokenRefusal(
  parsed: unknown,
  wire: string,
  scope: StreamingVariableScope
): string | undefined {
  const refs = scope.secretVariables;
  if (!refs) return undefined;
  const handlesIn = (text: string) =>
    findVariableTokens(text)
      .map((token) => token.name)
      .filter((name) => Object.hasOwn(refs, name));
  const written = handlesIn(wire);
  const found: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (typeof value === 'string') found.push(...handlesIn(value));
    else if (value !== null && typeof value === 'object' && depth < 64) {
      for (const [key, item] of Object.entries(value)) {
        if (!Array.isArray(value)) found.push(...handlesIn(key));
        walk(item, depth + 1);
      }
    }
  };
  walk(parsed, 0);
  // Every written token sits inside a JSON string (one outside would not
  // parse) and survives parsing as is, so any surplus came from an escape.
  if (found.length === written.length) return undefined;
  const extra = found.find((name) => !written.includes(name)) ?? found[0] ?? '';
  return new SecretVariableReferenceError('A variable', extra).message;
}

export function formatUnresolvedWarning(names: readonly string[]): string {
  return `Unresolved variables sent literally: ${names.map((n) => `{{${n}}}`).join(', ')}`;
}
