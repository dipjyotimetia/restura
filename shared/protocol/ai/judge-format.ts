// shared/protocol/ai/judge-format.ts
/**
 * How a judge returns its verdict. Providers with strict structured output get
 * the verdict tool's schema as the response schema, so the reply is always a
 * well-formed verdict; the rest call the verdict tool as before. Either way
 * the parsers read the same JSON object.
 */
import type { ChatMessageWire, CompletionResult, Provider, ResponseSchema } from './types';

export type JudgeVerdictFormat = 'tool' | 'schema';

/** Providers whose wire enforces `responseSchema` strictly (see provider-routes). */
const STRICT_SCHEMA_PROVIDERS: ReadonlySet<Provider> = new Set([
  'anthropic',
  'openai',
  'azure-openai',
  'gemini',
]);

/**
 * Schema for providers that enforce it, the tool otherwise. OpenRouter and
 * local runtimes pass the schema on but many of their models ignore it, and
 * Bedrock drops it, so they keep the tool.
 */
export function judgeVerdictFormat(provider: Provider | undefined): JudgeVerdictFormat {
  return provider && STRICT_SCHEMA_PROVIDERS.has(provider) ? 'schema' : 'tool';
}

/** Keywords whose value maps names to subschemas (names are not keywords). */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);

/**
 * Strict form of a tool's input schema: every object closes its properties and
 * requires all of them, which OpenAI strict mode and Anthropic structured
 * output both demand.
 */
export function strictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === 'enum' || key === 'required' || key === 'const') out[key] = value;
    else if (SCHEMA_MAPS.has(key) && value && typeof value === 'object' && !Array.isArray(value)) {
      // Property names are not keywords: a property called "required" is still a schema.
      out[key] = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, sub]) => [
          name,
          strictSchema(sub),
        ])
      );
    } else out[key] = strictSchema(value);
  }
  if (out.type === 'object' && out.properties && typeof out.properties === 'object') {
    out.required = Object.keys(out.properties as Record<string, unknown>);
    out.additionalProperties = false;
  }
  return out;
}

/** Keywords some structured-output providers reject (Anthropic: numeric and length bounds). */
const UNSUPPORTED_BOUNDS = new Set([
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'maxItems',
]);

function dropBounds(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(dropBounds);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_BOUNDS.has(key)) continue;
    if (key === 'minItems' && typeof value === 'number' && value > 1) continue;
    if (key === 'enum' || key === 'const' || key === 'required' || key === 'default') {
      out[key] = value;
    } else if (
      SCHEMA_MAPS.has(key) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      out[key] = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, sub]) => [
          name,
          dropBounds(sub),
        ])
      );
    } else {
      out[key] = dropBounds(value);
    }
  }
  return out;
}

/**
 * A schema every structured-output route accepts: strict (every property
 * required, no extra properties) for OpenAI and Azure, without the bounds
 * Anthropic rejects. Callers check the reply themselves (the agent judge
 * range-checks its score).
 */
export function wireSafeSchema(schema: unknown): unknown {
  return strictSchema(dropBounds(schema));
}

interface VerdictTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

/** The (messages, tools, responseSchema) a judge call sends for a format. */
export function judgeCallArgs(
  format: JudgeVerdictFormat | undefined,
  messages: ChatMessageWire[],
  tool: VerdictTool
): [ChatMessageWire[], unknown[], ResponseSchema?] {
  if (format !== 'schema') return [messages, [tool]];
  const instruction = `call the ${tool.name} tool`;
  const replacement = 'reply with only a JSON object in the required response format';
  return [
    messages.map((m) =>
      m.role === 'system' && typeof m.content === 'string'
        ? { ...m, content: m.content.split(instruction).join(replacement) }
        : m
    ),
    [],
    { name: tool.name, schema: strictSchema(tool.inputSchema) as Record<string, unknown> },
  ];
}

/** A provider refusing the request itself (bad parameter), as opposed to a failed answer. */
const REJECTED_REQUEST = /^Provider (400|422)\b/;

/**
 * Judge calls for one verdict: the schema format where the provider kind
 * supports it, and the tool format for this and every later call once the
 * provider rejects the schema request (an older deployment, a gateway, or a
 * model without structured output).
 */
export function verdictCaller(
  format: JudgeVerdictFormat | undefined,
  tool: VerdictTool,
  complete: (
    messages: ChatMessageWire[],
    tools: unknown[],
    responseSchema?: ResponseSchema
  ) => Promise<CompletionResult>
): (messages: ChatMessageWire[]) => Promise<CompletionResult> {
  let current = format;
  return async (messages) => {
    const result = await complete(...judgeCallArgs(current, messages, tool));
    if (
      current === 'schema' &&
      !result.ok &&
      result.error?.code === 'provider' &&
      REJECTED_REQUEST.test(result.error.message)
    ) {
      current = 'tool';
      return complete(...judgeCallArgs(current, messages, tool));
    }
    return result;
  };
}
