/**
 * `{{var}}` resolution for interactive MCP calls (#890).
 *
 * The interactive builder sends tool arguments, prompt arguments and resource
 * URIs typed by the user. They resolve through the shared streaming resolver
 * (same scopes as HTTP: globals < environment chain < collection < folders,
 * plus `{{$dynamic}}` helpers) at call time, so a saved request keeps its
 * `{{var}}` template and a numeric field typed as `{{n}}` still goes out as a
 * number once resolved.
 *
 * Each resolution yields two copies: `wire` (what the server gets) and
 * `display` (what the call log and console show, with secret values masked).
 * Unresolved tokens stay literal and are reported so the builder can flag them
 * on the log entry, the way the WebSocket transcript does.
 */

import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
  type ResolvedStreamingText,
  type ResolveStreamingOptions,
  resolveStreamingText,
  SECRET_MASK,
  type StreamingVariableScope,
} from '@/lib/shared/streaming/messageVariables';

export type McpTextResolver = (
  text: string,
  options?: ResolveStreamingOptions
) => ResolvedStreamingText;

/** Resolver that leaves every token literal and reports nothing (no scope wired). */
export const passThroughMcpResolver: McpTextResolver = (text) => ({
  wire: text,
  display: text,
  unresolved: [],
  usedSecret: false,
  secretRefs: [],
});

/** Resolver bound to one scope snapshot, so a whole call resolves against the same values. */
export function mcpResolverForScope(scope: StreamingVariableScope): McpTextResolver {
  return (text, options) => resolveStreamingText(text, scope, options);
}

/**
 * Resolver bound to the active tab's scope as of this call: one snapshot per
 * invocation, taken when the user invokes it.
 */
export function getActiveMcpResolver(): McpTextResolver {
  return mcpResolverForScope(getActiveStreamingVariableScope());
}

/** What the builder needs beyond the wire arguments to log a call safely. */
export interface McpResolvedCallMeta<T> {
  /** Copy of the arguments for the call log / console, secrets masked. */
  display: T;
  /** Distinct `{{name}}` tokens sent literally. */
  unresolved: string[];
}

/** Just the log-side fields of a resolved call (drops the wire `args`). */
export function mcpCallMeta<T>({
  display,
  unresolved,
}: McpResolvedCallMeta<T>): McpResolvedCallMeta<T> {
  return { display, unresolved };
}

/** A tool call ready to send: resolved arguments plus what the log needs. */
export interface McpToolCall extends McpResolvedCallMeta<Record<string, unknown>> {
  args: Record<string, unknown>;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export function isArgumentRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Parse the raw-JSON arguments editor; blank means no arguments. */
export function parseRawArguments(raw: string): Parsed<Record<string, unknown>> {
  if (!raw.trim()) return { ok: true, value: {} };
  try {
    const value: unknown = JSON.parse(raw);
    if (!isArgumentRecord(value)) return { ok: false, error: 'Arguments must be a JSON object.' };
    return { ok: true, value };
  } catch {
    return { ok: false, error: 'Enter valid JSON for the arguments.' };
  }
}

/** Error for a value that failed to parse, naming tokens that may be the cause. */
function withUnresolvedHint(error: string, unresolved: readonly string[]): string {
  return unresolved.length > 0 ? `${error} ${formatUnresolvedWarning(unresolved)}.` : error;
}

/**
 * Resolve the raw-JSON arguments text. JSON-aware: a value inside a string
 * literal is escaped, never injected as structure; `{{n}}` outside quotes
 * substitutes raw, so it can be a number.
 */
export function resolveMcpRawArguments(
  rawText: string,
  resolve: McpTextResolver
): { ok: true; call: McpToolCall } | { ok: false; error: string } {
  const resolved = resolve(rawText, { json: true });
  const parsed = parseRawArguments(resolved.wire);
  if (!parsed.ok)
    return { ok: false, error: withUnresolvedHint(parsed.error, resolved.unresolved) };
  let display = parsed.value;
  if (resolved.usedSecret) {
    const shown = parseRawArguments(resolved.display);
    // A secret outside a string literal leaves the masked copy unparsable.
    display = shown.ok ? shown.value : { arguments: SECRET_MASK };
  }
  return { ok: true, call: { args: parsed.value, display, unresolved: resolved.unresolved } };
}

/**
 * Resolve then parse each form field. Typed (non-string) fields resolve
 * JSON-aware, so `{{n}}` in a number field parses as a number. Blank fields
 * are skipped (or required errors); `check` adds per-field checks such as
 * number bounds on the resolved value.
 */
export function resolveMcpFieldArguments<
  F extends { name: string; type: string; required?: boolean },
>(
  fields: readonly F[],
  values: Record<string, string>,
  resolve: McpTextResolver,
  parse: (field: F, raw: string) => Parsed<unknown>,
  check: (field: F, value: unknown) => string | null
): { ok: true; call: McpToolCall } | { ok: false; errors: Record<string, string> } {
  const tracker = new McpResolutionTracker();
  const args: Record<string, unknown> = {};
  const display: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const raw = values[field.name];
    if (raw === undefined || raw === '') {
      if (field.required) errors[field.name] = 'This field is required.';
      continue;
    }
    const resolved = tracker.track(resolve(raw, field.type === 'string' ? {} : { json: true }));
    const parsed = parse(field, resolved.wire);
    if (!parsed.ok) {
      errors[field.name] = withUnresolvedHint(parsed.error, resolved.unresolved);
      continue;
    }
    const problem = check(field, parsed.value);
    if (problem) {
      errors[field.name] = problem;
      continue;
    }
    args[field.name] = parsed.value;
    if (resolved.usedSecret) {
      const shown = parse(field, resolved.display);
      display[field.name] = shown.ok ? shown.value : SECRET_MASK;
    } else {
      display[field.name] = parsed.value;
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, call: { args, display, unresolved: tracker.unresolved } };
}

/**
 * Add the saved arguments the form has no field for: the schema doesn't declare them,
 * but the saved request holds them and Raw JSON mode sends them.
 */
export function withUndeclaredArguments(
  call: McpToolCall,
  saved: Record<string, unknown> | undefined,
  fields: readonly { name: string }[],
  resolve: McpTextResolver
): { ok: true; call: McpToolCall } | { ok: false; error: string } {
  const declared = new Set(fields.map((field) => field.name));
  const rest = Object.entries(saved ?? {}).filter(([name]) => !declared.has(name));
  if (rest.length === 0) return { ok: true, call };
  const extra = resolveMcpRawArguments(JSON.stringify(Object.fromEntries(rest)), resolve);
  if (!extra.ok) return extra;
  return {
    ok: true,
    call: {
      args: { ...extra.call.args, ...call.args },
      display: { ...extra.call.display, ...call.display },
      unresolved: [...new Set([...call.unresolved, ...extra.call.unresolved])],
    },
  };
}

/** Collects the unresolved names and secret use across several resolutions. */
export class McpResolutionTracker {
  private readonly names: string[] = [];
  usedSecret = false;

  track(result: ResolvedStreamingText): ResolvedStreamingText {
    for (const name of result.unresolved) if (!this.names.includes(name)) this.names.push(name);
    if (result.usedSecret) this.usedSecret = true;
    return result;
  }

  get unresolved(): string[] {
    return [...this.names];
  }
}

/** Resolve every value of a prompt's string arguments. */
export function resolveMcpPromptArguments(
  args: Record<string, string>,
  resolve: McpTextResolver
): { args: Record<string, string> } & McpResolvedCallMeta<Record<string, string>> {
  const tracker = new McpResolutionTracker();
  const wire: Record<string, string> = {};
  const display: Record<string, string> = {};
  for (const [name, value] of Object.entries(args)) {
    const resolved = tracker.track(resolve(value));
    wire[name] = resolved.wire;
    display[name] = resolved.display;
  }
  return { args: wire, display, unresolved: tracker.unresolved };
}

/** Log line for an entry that sent some tokens literally, or undefined when none did. */
export function mcpUnresolvedWarning(
  unresolved: readonly string[] | undefined
): string | undefined {
  return unresolved && unresolved.length > 0 ? formatUnresolvedWarning(unresolved) : undefined;
}
