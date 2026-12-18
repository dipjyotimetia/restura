// shared/protocol/ai/judge-format.ts
/**
 * How a judge returns its verdict. Providers with strict structured output get
 * the verdict tool's schema as the response schema, so the reply is always a
 * well-formed verdict; the rest call the verdict tool as before. Either way
 * the parsers read the same JSON object.
 */
import type { ChatMessageWire, Provider, ResponseSchema } from './types';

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
    out[key] = key === 'enum' || key === 'required' ? value : strictSchema(value);
  }
  if (out.type === 'object' && out.properties && typeof out.properties === 'object') {
    out.required = Object.keys(out.properties as Record<string, unknown>);
    out.additionalProperties = false;
  }
  return out;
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
