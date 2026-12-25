/**
 * Socket.IO emit with `{{var}}` resolution (#974).
 *
 * The event name and the raw JSON args text are resolved through the shared
 * streaming resolver (same scopes as HTTP) *before* the args are parsed, so a
 * token can sit inside a JSON string. Unresolved tokens are warned about in
 * the event log; secret values are masked in the logged copy. On desktop a
 * desktop-secret (SecretRef) token stays in the name / args strings and
 * Electron main resolves it right before the wire (#890); the log shows the
 * token.
 */

import type { SecretValue } from '@shared/secrets/secret-ref';
import { decodeBinaryArgs, encodeBinaryArgs } from '@shared/socketio-payload';
import { socketioManager } from '@/features/socketio/lib/socketioManager';
import {
  type SocketIOEmitOptions,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';
import { roundedNumberNote } from '@/lib/shared/numberPrecision';
import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
  parsedSecretTokenRefusal,
  pickSecretVariables,
  resolveStreamingText,
  type StreamingVariableScope,
} from '@/lib/shared/streaming/messageVariables';

export type ParsedEmitArgs = { ok: true; args: unknown[] } | { ok: false; error: string };

/** Parse composer text: empty → no args, a JSON array → spread, any other value → one arg. */
export function parseEmitArgs(input: string): ParsedEmitArgs {
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, args: [] };
  try {
    const parsed = JSON.parse(trimmed);
    return { ok: true, args: Array.isArray(parsed) ? parsed : [parsed] };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
}

export interface EmitInput {
  eventName: string;
  args: string;
  ack: boolean;
  /** Per-emit modifiers: volatile, compress, ack timeout (SIO-5). */
  options?: Partial<SocketIOEmitOptions>;
}

type ResolvedArgs =
  | {
      ok: true;
      /** Wire args — `{ $binary }` markers decoded to `Uint8Array`. */
      args: unknown[];
      /** Masked copy for the log, set only when a secret was substituted. */
      displayArgs?: unknown[];
      unresolved: string[];
      /** Set when a whole number is too large for JavaScript and goes out rounded. */
      rounded: string | null;
      usedSecret: boolean;
      /** Secret-handle names left as tokens for main (desktop, #890). */
      secretRefs: string[];
    }
  | { ok: false; error: string };

/** Resolve `{{var}}` in composer JSON text, parse it and decode binary markers. */
function resolveArgsText(
  text: string,
  scope: StreamingVariableScope,
  deferSecrets: boolean
): ResolvedArgs {
  // JSON-aware: a value inside a string literal is escaped, never injected as structure.
  const args = resolveStreamingText(text, scope, { json: true, deferSecrets });
  if (args.refusal) return { ok: false, error: `Not sent: ${args.refusal}` };
  const parsed = parseEmitArgs(args.wire);
  if (!parsed.ok) {
    // V8 quotes the offending input in JSON.parse errors, so a parse error on
    // the resolved text can leak a secret. Report the masked copy's error, or
    // a generic one when only the secret value broke the JSON.
    if (!args.usedSecret) return withSecretHint(parsed, args.secretRefs);
    const shown = parseEmitArgs(args.display);
    return { ok: false, error: shown.ok ? 'Invalid JSON' : shown.error };
  }
  const smuggled =
    args.secretRefs.length > 0
      ? parsedSecretTokenRefusal(parsed.args, args.wire, scope)
      : undefined;
  if (smuggled) return { ok: false, error: `Not sent: ${smuggled}` };
  let wire: unknown[];
  try {
    wire = decodeBinaryArgs(parsed.args);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid binary argument' };
  }
  let displayArgs: unknown[] | undefined;
  if (args.usedSecret) {
    const shown = parseEmitArgs(args.display);
    // A masked secret outside a JSON string makes the display copy invalid
    // JSON — log a placeholder rather than the resolved args.
    displayArgs = shown.ok ? shown.args : ['[args hidden: contains secret values]'];
  }
  return {
    ok: true,
    args: wire,
    ...(displayArgs ? { displayArgs } : {}),
    unresolved: args.unresolved,
    rounded: roundedNumberNote(args.display),
    usedSecret: args.usedSecret,
    secretRefs: args.secretRefs,
  };
}

/** A desktop secret is resolved in main as text, so its token must sit in a JSON string. */
function withSecretHint(
  error: { ok: false; error: string },
  secretRefs: readonly string[]
): { ok: false; error: string } {
  if (secretRefs.length === 0) return error;
  return {
    ok: false,
    error: `${error.error}. A desktop secret variable must sit inside a JSON string ("{{${secretRefs[0]}}}").`,
  };
}

/** The SecretRefs main resolves for `names`, or undefined when there are none. */
function secretVariablesFor(
  scope: StreamingVariableScope,
  names: readonly string[]
): Record<string, SecretValue> | undefined {
  return names.length > 0 ? pickSecretVariables(scope, names) : undefined;
}

/** Log what the sent message differs in from the typed one. */
function warnAbout(connectionId: string, unresolved: string[], rounded: string | null): void {
  const unique = [...new Set(unresolved)];
  const notes = [unique.length > 0 ? formatUnresolvedWarning(unique) : null, rounded];
  for (const note of notes) {
    if (!note) continue;
    useSocketIOStore.getState().addEvent(connectionId, {
      direction: 'system',
      eventName: '<system>',
      args: [note],
    });
  }
}

export function emitWithVariables(
  connectionId: string,
  input: EmitInput,
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): { ok: true } | { ok: false; error: string } {
  const deferSecrets = socketioManager.resolvesSecretsInMain(connectionId);
  const name = resolveStreamingText(input.eventName.trim() || 'message', scope, { deferSecrets });
  if (name.refusal) return { ok: false, error: `Not sent: ${name.refusal}` };
  const args = resolveArgsText(input.args, scope, deferSecrets);
  if (!args.ok) return args;

  warnAbout(connectionId, [...name.unresolved, ...args.unresolved], args.rounded);

  let display: { eventName: string; args: unknown[] } | undefined;
  if (name.usedSecret || args.usedSecret) {
    display = {
      eventName: name.display,
      args: args.displayArgs ?? encodeBinaryArgs(args.args),
    };
  }

  const secretVariables = secretVariablesFor(scope, [
    ...new Set([...name.secretRefs, ...args.secretRefs]),
  ]);
  const options = input.options ?? {};
  socketioManager.emit(
    connectionId,
    name.wire,
    args.args,
    input.ack,
    display,
    secretVariables ? { ...options, secretVariables } : options
  );
  return { ok: true };
}

/**
 * Answer a server-requested acknowledgement (SIO-1) with composer-style JSON
 * args — same `{{var}}` resolution, binary markers and secret masking as emits.
 */
export function replyAckWithVariables(
  connectionId: string,
  serverAckId: string,
  argsText: string,
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): { ok: true } | { ok: false; error: string } {
  const args = resolveArgsText(
    argsText,
    scope,
    socketioManager.resolvesSecretsInMain(connectionId)
  );
  if (!args.ok) return args;
  warnAbout(connectionId, args.unresolved, args.rounded);
  const display = args.displayArgs ? { args: args.displayArgs } : undefined;
  const secretVariables = secretVariablesFor(scope, args.secretRefs);
  if (secretVariables) {
    socketioManager.replyServerAck(connectionId, serverAckId, args.args, display, secretVariables);
  } else {
    socketioManager.replyServerAck(connectionId, serverAckId, args.args, display);
  }
  return { ok: true };
}
