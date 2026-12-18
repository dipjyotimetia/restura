import { AgentTelemetryConfigSchema } from '@shared/agent-lab/telemetry-config';
import {
  MAX_AGENT_TOOL_DESCRIPTION_LENGTH,
  MAX_AGENT_TOOLS_PER_CALL,
  MAX_PER_CALL_OUTPUT_TOKENS,
} from '@shared/agent-lab/tools';
import { BATCH_PROVIDERS, MAX_BATCH_REQUESTS } from '@shared/protocol/ai/batch';
import { ATTACHMENT_MEDIA_TYPES, isLocalProvider, type Provider } from '@shared/protocol/ai/types';
import { z } from 'zod';

// AI Chat Schemas

/** Assistant chat output ceiling: room for reasoning plus a long reply. */
export const MAX_CHAT_OUTPUT_TOKENS = 64_000;

const AiChatToolCallSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  input: z.string().max(200_000),
  // Gemini's opaque reasoning state; must survive the IPC hop to be replayed.
  thoughtSignature: z.string().max(100_000).optional(),
});

// Provider-signed reasoning replayed unchanged on the next turn (Anthropic
// thinking). Bounded like content; never edited or shown.
const AiReasoningBlockSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('thinking'),
    thinking: z.string().max(400_000),
    signature: z.string().min(1).max(100_000),
  }),
  z.object({ type: z.literal('redacted_thinking'), data: z.string().min(1).max(400_000) }),
]);

export const AiChatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string().max(200_000), // ~50k tokens; over this is almost certainly a bug
  toolCallId: z.string().min(1).max(200).optional(),
  isError: z.boolean().optional(),
  toolCalls: z.array(AiChatToolCallSchema).max(64).optional(),
  reasoning: z.array(AiReasoningBlockSchema).max(64).optional(),
});

/** ~6 MB of file per attachment once decoded; four per turn. */
export const MAX_ATTACHMENT_BASE64_CHARS = 8_000_000;
export const MAX_ATTACHMENTS_PER_MESSAGE = 4;
const ATTACHMENT_TYPES: Record<'image' | 'file', readonly string[]> = ATTACHMENT_MEDIA_TYPES;

const AiLabAttachmentSchema = z
  .object({
    kind: z.enum(['image', 'file']),
    mediaType: z.string().max(100),
    name: z.string().min(1).max(200),
    data: z
      .string()
      .min(1)
      .max(MAX_ATTACHMENT_BASE64_CHARS)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'attachment data must be base64'),
  })
  .refine((file) => ATTACHMENT_TYPES[file.kind].includes(file.mediaType), {
    message: 'unsupported attachment type',
    path: ['mediaType'],
  });

/** AI Lab turns may also carry images and PDFs (Playground); the assistant's may not. */
const AiLabMessageSchema = AiChatMessageSchema.extend({
  attachments: z.array(AiLabAttachmentSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
});

export const AiChatToolSchema = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(MAX_AGENT_TOOL_DESCRIPTION_LENGTH),
  inputSchema: z.record(z.string(), z.unknown()),
});

/**
 * Inference (complete/stream): cloud providers require an API key handle.
 * Local runtimes (ollama, openai-compatible) may legitimately run keyless. The
 * provider enum values are all valid `Provider` union members, so the cast is
 * safe. Without this guard a keyless cloud call would send an empty `Bearer`
 * header and 401 at the provider wire — a confusing error vs. a clear
 * validation message. Defense-in-depth alongside the SSRF/host checks.
 */
const requireInferenceKey = (v: { provider: string; apiKeyHandleId?: string }) =>
  isLocalProvider(v.provider as Provider) || !!v.apiKeyHandleId;

export const AiChatRequestSchema = z
  .object({
    streamId: z.uuid(),
    // Every AI Lab provider kind: the assistant can use a provider set up in
    // AI Lab (one shared setup), as well as its own four.
    provider: z.enum([
      'openai',
      'anthropic',
      'openrouter',
      'ollama',
      'huggingface',
      'openai-compatible',
      'azure-openai',
      'gemini',
      'bedrock',
    ]),
    // Same ceiling as AI Lab model ids: the assistant can chat with any AI Lab model.
    model: z.string().min(1).max(200),
    messages: z.array(AiChatMessageSchema).min(1).max(200),
    // Optional: a local openai-compatible provider needs no API key handle.
    apiKeyHandleId: z.uuid().optional(),
    baseUrlOverride: z.url().optional(),
    rawMode: z.boolean(),
    maxOutputTokens: z.number().int().positive().max(MAX_CHAT_OUTPUT_TOKENS).optional(),
    tools: z.array(AiChatToolSchema).max(MAX_AGENT_TOOLS_PER_CALL).optional(),
  })
  // openai-compatible and Azure have no default endpoint: they must carry a base URL.
  .refine(
    (v) =>
      (v.provider !== 'openai-compatible' && v.provider !== 'azure-openai') || !!v.baseUrlOverride,
    {
      message: 'This provider requires a base URL.',
      path: ['baseUrlOverride'],
    }
  )
  // Cloud providers (openai / anthropic / openrouter) REQUIRE an API key handle —
  // without it the call would send an empty `Bearer` header and 401 at the wire.
  // Local runtimes (openai-compatible) may legitimately run keyless.
  .refine(requireInferenceKey, {
    message: 'This provider requires an API key. Add one in AI settings first.',
    path: ['apiKeyHandleId'],
  });

export const AiChatCancelSchema = z.object({
  streamId: z.uuid(),
});

// ---------------------------------------------------------------------------
// AI Lab (Electron-only). Superset of the chat providers — adds local runtimes
// (Ollama, generic OpenAI-compatible). The API-key handle is OPTIONAL because a
// bare local Ollama needs no key. `openai-compatible` always needs a base URL
// (it has no sensible default); the handler/refine enforces that.
// ---------------------------------------------------------------------------
const AiLabProviderSchema = z.enum([
  'openai',
  'anthropic',
  'openrouter',
  'ollama',
  'huggingface',
  'openai-compatible',
  'azure-openai',
  'gemini',
  'bedrock',
]);

const AiLabCompleteBase = z.object({
  provider: AiLabProviderSchema,
  model: z.string().min(1).max(200),
  messages: z.array(AiLabMessageSchema).min(1).max(200),
  apiKeyHandleId: z.uuid().optional(),
  baseUrlOverride: z.url().optional(),
  rawMode: z.boolean(),
  maxOutputTokens: z.number().int().positive().max(MAX_PER_CALL_OUTPUT_TOKENS).optional(),
  tools: z.array(AiChatToolSchema).max(MAX_AGENT_TOOLS_PER_CALL).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  temperature: z.number().min(0).max(2).optional(),
  responseSchema: z
    .object({
      name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
      schema: z.record(z.string(), z.unknown()),
    })
    .refine((value) => JSON.stringify(value.schema).length <= 64_000, {
      message: 'response schema is too large',
    })
    .optional(),
});

/** Providers with no usable default endpoint: the user's resource URL is required. */
const requireBaseForCompat = (v: { provider: string; baseUrlOverride?: string }) =>
  (v.provider !== 'openai-compatible' && v.provider !== 'azure-openai') || !!v.baseUrlOverride;

/**
 * Discovery: OpenAI / Anthropic / HuggingFace require a key (the stored handle
 * OR the pre-add plaintext key). OpenRouter's model catalog is public
 * (keyless by design — the AI Lab fetches it anonymously); local runtimes
 * (ollama / openai-compatible) need none. Mirrors the UI gate in
 * ProviderManager.canFetchForCurrentSelection so a compromised renderer can't
 * probe a keyless cloud discovery endpoint either.
 */
const requireDiscoveryKey = (v: { provider: string; apiKeyHandleId?: string; apiKey?: string }) => {
  const p = v.provider as Provider;
  if (p === 'openrouter' || isLocalProvider(p)) return true;
  return !!v.apiKeyHandleId || !!v.apiKey;
};

export const AiLabCompleteSchema = AiLabCompleteBase.extend({
  operationId: z.uuid(),
})
  .refine(requireBaseForCompat, {
    message: 'This provider requires a base URL.',
    path: ['baseUrlOverride'],
  })
  .refine(requireInferenceKey, {
    message: 'This provider requires an API key. Add one in the provider settings.',
    path: ['apiKeyHandleId'],
  });

export const AiLabCompleteCancelSchema = z
  .object({
    operationId: z.uuid(),
  })
  .strict();

export const AiLabStreamSchema = AiLabCompleteBase.extend({
  streamId: z.uuid(),
})
  .refine(requireBaseForCompat, {
    message: 'This provider requires a base URL.',
    path: ['baseUrlOverride'],
  })
  .refine(requireInferenceKey, {
    message: 'This provider requires an API key. Add one in the provider settings.',
    path: ['apiKeyHandleId'],
  });

export const AiLabStreamCancelSchema = z.object({ streamId: z.uuid() });

export const AiLabDiscoverSchema = z
  .object({
    provider: AiLabProviderSchema,
    baseUrl: z.url(),
    // A key already stored as a SecretRef handle (the typical path for an
    // already-added provider).
    apiKeyHandleId: z.uuid().optional(),
    // Plaintext key for the PRE-ADD discovery path: the user just typed a key in
    // the add-provider form and clicked "Fetch catalog" before committing. The
    // key has no handle yet (one is minted only on "Add provider"), so discovery
    // would otherwise run unauthenticated and 401 for key-required providers.
    // This is renderer→main IPC within the same Electron trust boundary; the key
    // is the user's own just-typed value, never a stored secret round-tripped
    // through the renderer. The handler prefers `apiKeyHandleId` when both are set.
    apiKey: z.string().max(4096).optional(),
  })
  .refine(requireDiscoveryKey, {
    message: 'This provider requires an API key to discover models.',
    path: ['apiKey'],
  });

const TelemetryTraceEventSchema = z.discriminatedUnion('type', [
  z
    .object({
      id: z.string().min(1).max(200),
      type: z.literal('model.completed'),
      timestamp: z.number().nonnegative(),
      providerId: z.string().min(1).max(200),
      model: z.string().min(1).max(500),
      durationMs: z.number().nonnegative(),
      usage: z
        .object({ inputTokens: z.number().nonnegative(), outputTokens: z.number().nonnegative() })
        .optional(),
      costUSD: z.number().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1).max(200),
      type: z.literal('model.failed'),
      timestamp: z.number().nonnegative(),
      providerId: z.string().min(1).max(200),
      model: z.string().min(1).max(500),
      durationMs: z.number().nonnegative(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1).max(200),
      type: z.enum(['tool.completed', 'tool.failed']),
      timestamp: z.number().nonnegative(),
      toolName: z.string().min(1).max(500),
      durationMs: z.number().nonnegative(),
    })
    .strict(),
  z
    .object({
      id: z.string().min(1).max(200),
      type: z.literal('run.completed'),
      timestamp: z.number().nonnegative(),
      status: z.string().max(30),
    })
    .strict(),
]);

export const AiLabTelemetryExportSchema = z
  .object({
    config: AgentTelemetryConfigSchema,
    trace: z
      .object({
        id: z.string().min(1).max(200),
        suiteId: z.string().min(1).max(200),
        taskId: z.string().min(1).max(200),
        trial: z.number().int().positive(),
        agentId: z.string().min(1).max(200),
        startedAt: z.number().nonnegative(),
        finishedAt: z.number().nonnegative().optional(),
        events: z.array(TelemetryTraceEventSchema).max(1000),
      })
      .strict(),
  })
  .strict();

// ---------------------------------------------------------------------------
// AI Lab batch calls (shared/protocol/ai/batch.ts). Only providers with a batch
// API; the key is always a stored handle (both are cloud providers).
// ---------------------------------------------------------------------------

const AiLabBatchTarget = z.object({
  provider: z.enum(BATCH_PROVIDERS),
  apiKeyHandleId: z.uuid(),
  baseUrlOverride: z.url().optional(),
});

const BatchIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const AiLabBatchSubmitSchema = AiLabBatchTarget.extend({
  model: z.string().min(1).max(200),
  rawMode: z.boolean(),
  maxOutputTokens: z.number().int().positive().max(MAX_PER_CALL_OUTPUT_TOKENS).optional(),
  tools: z.array(AiChatToolSchema).max(MAX_AGENT_TOOLS_PER_CALL).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  requests: z
    .array(
      z.object({
        customId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        messages: z.array(AiLabMessageSchema).min(1).max(200),
      })
    )
    .min(1)
    .max(MAX_BATCH_REQUESTS),
}).strict();

export const AiLabBatchStatusSchema = AiLabBatchTarget.extend({ batchId: BatchIdSchema }).strict();
export const AiLabBatchCancelSchema = AiLabBatchStatusSchema;
export const AiLabBatchResultsSchema = AiLabBatchTarget.extend({
  batchId: BatchIdSchema,
  model: z.string().min(1).max(200),
}).strict();
