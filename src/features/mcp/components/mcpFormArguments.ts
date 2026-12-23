/** Turns the tool form's field text into the arguments object that is saved or sent. */

import type { McpArgumentField } from '@/features/mcp/components/McpArgumentField';
import { parseMcpArgument } from '@/features/mcp/lib/mcpArgumentValidation';

/** Parse a form value; enum selections map back to the schema's original typed value. */
export function parseFieldArgument(field: McpArgumentField, raw: string) {
  if (field.enumValues && field.enumValueTypes) {
    const index = field.enumValues.indexOf(raw);
    const original = index >= 0 ? field.enumValueTypes[index] : undefined;
    if (original !== undefined) return { ok: true as const, value: original };
  }
  return parseMcpArgument(raw, field.type);
}

/**
 * Persistable view of the raw field strings: parsed where the value is valid
 * for its schema type, the raw string otherwise (so half-typed JSON survives a
 * save/reopen round-trip verbatim).
 */
export function toPersistedArguments(
  fields: McpArgumentField[],
  values: Record<string, string>
): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.name];
    if (raw === undefined || raw === '') continue;
    const parsed = parseFieldArgument(field, raw);
    args[field.name] = parsed.ok ? parsed.value : raw;
  }
  return args;
}

/**
 * Apply only the user-edited fields onto the saved arguments. Keys the current
 * tool schema doesn't declare (`additionalProperties`, CLI/OpenCollection
 * authored, or from an older schema) and untouched values — including saved
 * empty strings — survive verbatim. Clearing an edited field removes it.
 */
export function mergeEditedArguments(
  saved: Record<string, unknown>,
  fields: McpArgumentField[],
  values: Record<string, string>,
  edited: ReadonlySet<string>
): Record<string, unknown> {
  const args: Record<string, unknown> = { ...saved };
  for (const field of fields) {
    if (!edited.has(field.name)) continue;
    const raw = values[field.name];
    if (raw === undefined || raw === '') {
      delete args[field.name];
      continue;
    }
    const parsed = parseFieldArgument(field, raw);
    args[field.name] = parsed.ok ? parsed.value : raw;
  }
  return args;
}
