// shared/protocol/ai/types.ts
/**
 * Wire types for the AI chat subsystem. Lives in shared/protocol/ to match the
 * other protocol cores (http, grpc, mcp, sse). The Electron handler is the
 * only consumer today; keeping the shape here leaves the door open to a
 * future Worker handler without a refactor.
 */

/**
 * Cloud providers with first-class, hardcoded-safe endpoints and known pricing.
 * The existing AI chat panel only ever talks to these.
 */
export type CloudProvider = 'openai' | 'anthropic' | 'openrouter';

/**
 * HuggingFace Inference Providers (https://router.huggingface.co) — an
 * OpenAI-compatible cloud gateway that routes to many hosted model providers.
 * It has a hardcoded-safe endpoint but NO static price table (billing is per
 * upstream provider and varies by model), so it is intentionally NOT a
 * `CloudProvider` (which implies a known pricing table and is surfaced in the
 * chat panel). AI-Lab-only; cost reads as "unknown" unless a future discovery
 * enrichment surfaces per-model pricing.
 */
export type HfProvider = 'huggingface';

/**
 * Local / self-hosted runtimes that speak the OpenAI wire format at a
 * user-supplied base URL. `ollama` defaults to http://localhost:11434;
 * `openai-compatible` covers LM Studio, vLLM, llama.cpp, Together, Groq, etc.
 * These are Electron-only (the AI Lab) and drive the localhost SSRF carve-out —
 * see electron/main/handlers/ai-lab-handler.ts.
 */
export type LocalProvider = 'ollama' | 'openai-compatible';

/**
 * Enterprise cloud model platforms (AI Lab only): Azure OpenAI, Google Gemini
 * and Amazon Bedrock. Hardcoded or customer-specific cloud endpoints with no
 * static price table (pricing is per deployment/tier/agreement), so like
 * HuggingFace they are not `CloudProvider`s and never get the localhost
 * carve-out.
 */
export type EnterpriseProvider = 'azure-openai' | 'gemini' | 'bedrock';

export type Provider = CloudProvider | LocalProvider | HfProvider | EnterpriseProvider;

/**
 * Providers selectable in the AI assistant chat: the cloud set plus
 * `openai-compatible` (a local/self-hosted OpenAI-format endpoint at a
 * user-supplied base URL). `ollama` stays AI-Lab-only.
 */
export type ChatProvider = CloudProvider | 'openai-compatible';

/** True for providers that may legitimately target localhost / private hosts. */
export function isLocalProvider(provider: Provider): provider is LocalProvider {
  return provider === 'ollama' || provider === 'openai-compatible';
}

/**
 * HuggingFace Inference Providers — a cloud gateway, so it must NEVER get the
 * localhost SSRF carve-out (mirrors the other cloud providers). Surfaced as a
 * distinct predicate so the SSRF policy and pricing default can branch on it
 * without string-matching at every call site.
 */
export function isHuggingFaceProvider(provider: Provider): provider is HfProvider {
  return provider === 'huggingface';
}

/** Cloud providers whose pricing is not in a static table: cost reads as unknown. */
export function hasStaticPricing(provider: Provider): boolean {
  return provider === 'openai' || provider === 'anthropic' || provider === 'openrouter';
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessageWire {
  role: ChatRole;
  content: string;
  toolCallId?: string;
  /** A `tool` message that reports a failed call (Anthropic `is_error`). */
  isError?: boolean;
  toolCalls?: ChatToolCall[];
  /**
   * Provider-signed reasoning blocks from this assistant turn (Anthropic
   * `thinking` / `redacted_thinking`). Replayed unchanged on the next turn of a
   * tool loop: current Claude models always think and expect them back. Other
   * providers ignore the field.
   */
  reasoning?: ReasoningBlock[];
  /** Images and documents sent with a user turn (AI Lab Playground). */
  attachments?: ChatAttachment[];
}

/** Media types a user turn can carry, per kind. */
export const ATTACHMENT_MEDIA_TYPES = {
  image: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
  file: ['application/pdf'],
} as const;

/** An image or PDF sent with a user turn, base64 without a `data:` prefix. */
export interface ChatAttachment {
  kind: 'image' | 'file';
  mediaType: string;
  name: string;
  data: string;
}

/** An opaque, provider-signed reasoning block (Anthropic thinking). Never edited. */
export type ReasoningBlock =
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string };

/**
 * Why the model stopped, normalised across providers. `end` = finished
 * naturally (or on a stop sequence); `max_tokens` = cut at the output cap;
 * `tool_use` = stopped to call tools; `refusal` = the model declined;
 * `content_filter` = a provider safety filter cut the output; `other` = any
 * other provider reason (e.g. Anthropic `pause_turn`).
 */
export type StopReason = 'end' | 'max_tokens' | 'tool_use' | 'refusal' | 'content_filter' | 'other';

/** True when the reply is not a complete answer the user (or a scorer) should trust. */
export function isIncompleteStop(reason: StopReason | undefined): boolean {
  return reason === 'max_tokens' || reason === 'refusal' || reason === 'content_filter';
}

/** Short human label for an incomplete stop, for chips and error text. */
export function stopReasonLabel(reason: StopReason | undefined): string | undefined {
  switch (reason) {
    case 'max_tokens':
      return 'Cut off at the output token limit';
    case 'refusal':
      return 'The model declined to answer';
    case 'content_filter':
      return 'Stopped by the provider content filter';
    default:
      return undefined;
  }
}

/**
 * A tool the model may call. `inputSchema` is a JSON Schema object describing
 * the tool's arguments. The renderer supplies these (see src/features/ai/agent)
 * and executes the call after user confirmation; the wire layer just forwards
 * the definitions to the provider and decodes any resulting tool calls.
 */
export interface AiToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Reasoning effort for models that take one (Claude 5.x, OpenAI reasoning models). */
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/** A JSON Schema the model's whole reply must match (structured output). */
export interface ResponseSchema {
  /** Short identifier, `[a-zA-Z0-9_-]` (OpenAI requires a name). */
  name: string;
  schema: Record<string, unknown>;
}

export interface ChatRequestSpec {
  provider: Provider;
  model: string; // e.g. "claude-sonnet-5-5"
  messages: ChatMessageWire[]; // system first, then alternating user/assistant
  apiKeyHandleId: string; // resolved by secretResolver in the handler
  baseUrlOverride?: string; // user-set self-hosted / regional endpoint
  rawMode: boolean; // toggles the backend paranoia pass
  maxOutputTokens?: number; // default per provider in provider-routes
  tools?: AiToolDef[]; // agentic tool definitions (optional)
  /**
   * Reasoning effort. Sent to Anthropic (`output_config.effort`), OpenAI and
   * Azure (`reasoning_effort`, xhigh/max sent as high) and OpenRouter
   * (`reasoning.effort`); other providers ignore it.
   */
  effort?: ReasoningEffort;
  /**
   * Constrain the reply to this JSON Schema: Anthropic `output_config.format`,
   * OpenAI/Azure/OpenRouter/compatible `response_format: json_schema`, Gemini
   * `responseJsonSchema`. Bedrock ignores it.
   */
  responseSchema?: ResponseSchema;
  /**
   * Sampling temperature, sent only when set. Many reasoning models (current
   * Claude, OpenAI reasoning models) reject it; the provider's error says so.
   */
  temperature?: number;
  signal?: AbortSignal; // wired from the handler's AbortController
}

export interface Usage {
  /** Total prompt size, INCLUDING any cache-read and cache-write tokens below. */
  promptTokens: number;
  completionTokens: number;
  estimatedCostUSD: number;
  /**
   * True when the provider has no price entry for this model, so
   * `estimatedCostUSD` (0) is a placeholder, not a price: an unpriced model is
   * never free. Omitted when the model is priced.
   */
  costUnknown?: boolean;
  /** Prompt tokens served from the provider's cache. Omitted when zero. */
  cacheReadTokens?: number;
  /** Prompt tokens written to the provider's cache. Omitted when zero. */
  cacheWriteTokens?: number;
  /** Answered through a provider batch API: `estimatedCostUSD` already has the batch discount. */
  batched?: true;
}

export type ChatErrorCode = 'provider' | 'network' | 'parse' | 'aborted' | 'guard';

export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  // A complete tool call decoded from the provider stream. `input` is the raw
  // JSON-string of arguments (parsed + validated by the agent layer before use).
  | {
      type: 'tool_call';
      id: string;
      name: string;
      input: string;
      /** Opaque provider reasoning state to replay with this call (Gemini). */
      thoughtSignature?: string;
    }
  | { type: 'usage'; usage: Usage }
  // Why the model stopped. Emitted once, before `done`, when the provider says.
  | { type: 'stop'; reason: StopReason }
  // A complete provider-signed reasoning block, to replay on the next turn.
  | { type: 'reasoning'; block: ReasoningBlock }
  /** `retryAfterMs`: how long the provider asked to wait before another call. */
  | { type: 'error'; code: ChatErrorCode; message: string; retryAfterMs?: number }
  | { type: 'done' };

export interface ChatToolCall {
  id: string;
  name: string;
  /** Raw JSON-string of arguments. */
  input: string;
  /**
   * Gemini's opaque `thoughtSignature` from the functionCall part. Gemini
   * requires it back, unchanged, on the same part when the call is replayed in
   * the next turn of a tool loop; other providers ignore it.
   */
  thoughtSignature?: string;
}

/**
 * Result of draining {@link ChatStreamEvent}s to completion — the shape the
 * eval runner and LLM-as-judge consume. No per-token streaming; one object per
 * model call. See shared/protocol/ai/ai-complete.ts.
 */
export interface CompletionResult {
  ok: boolean;
  text: string;
  usage?: Usage;
  toolCalls: ChatToolCall[];
  error?: { code: ChatErrorCode; message: string; retryAfterMs?: number };
  /** Why the model stopped, when the provider said. */
  stopReason?: StopReason;
  /** Provider-signed reasoning blocks to replay with this turn (Anthropic). */
  reasoning?: ReasoningBlock[];
}
