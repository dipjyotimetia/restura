import {
  REASONING_EFFORTS,
  type ReasoningEffort,
  type ResponseSchema,
} from '@shared/protocol/ai/types';

/** '' means "provider default" (no effort sent). */
export type EffortChoice = '' | ReasoningEffort;

export function isEffortChoice(value: string): value is EffortChoice {
  return value === '' || (REASONING_EFFORTS as readonly string[]).includes(value);
}

/**
 * Parse the optional "reply must match this JSON Schema" box. Empty text means
 * no schema. A schema must be a JSON object; anything else is an error the
 * user sees before a run, not a provider 400.
 */
export function parseResponseSchema(text: string): {
  schema?: ResponseSchema;
  error: string | null;
} {
  if (!text.trim()) return { error: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: 'The schema must be a JSON object, e.g. {"type":"object", …}.' };
  }
  if (JSON.stringify(parsed).length > 64_000) {
    return { error: 'The schema is too large (64,000 characters at most).' };
  }
  return { schema: { name: 'response', schema: parsed as Record<string, unknown> }, error: null };
}
