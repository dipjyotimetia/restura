import { z } from 'zod';

// Split from store-validators.ts (architecture size cap); re-exported there.
// ===========================
// AI Chat Store Schema
// ===========================

const SecretHandleRefSchema = z.object({
  kind: z.literal('handle'),
  id: z.uuid(),
  label: z.string().optional(),
});

// Chat allows the cloud set plus a local OpenAI-compatible provider (base-URL + no API key).
const ChatProviderEnumSchema = z.enum(['openai', 'anthropic', 'openrouter', 'openai-compatible']);

const ProviderConfigSchema = z.object({
  provider: ChatProviderEnumSchema,
  defaultModel: z.string().min(1),
  // Optional: local (openai-compatible) providers need no API key/handle.
  apiKeyRef: SecretHandleRefSchema.optional(),
  baseUrlOverride: z.url().optional(),
});

/** An AI Lab provider the assistant uses instead of its own (one shared setup). */
const SharedProviderSchema = z.object({
  labConfigId: z.string().min(1),
  label: z.string(),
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
  model: z.string().min(1).max(200),
  apiKeyHandleId: z.uuid().optional(),
  baseUrlOverride: z.url().optional(),
});

const ContextRefSchema = z.object({
  kind: z.enum(['request', 'response', 'history-entry', 'none']),
  tabId: z.string().optional(),
  historyId: z.string().optional(),
  capturedAt: z.number(),
});

const UsageSchema = z.object({
  promptTokens: z.number(),
  completionTokens: z.number(),
  estimatedCostUSD: z.number(),
  costUnknown: z.boolean().optional(),
  cacheReadTokens: z.number().optional(),
});

export const StopReasonSchema = z.enum([
  'end',
  'max_tokens',
  'tool_use',
  'refusal',
  'content_filter',
  'other',
]);

const ChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['system', 'user', 'assistant']),
  text: z.string(),
  status: z.enum(['streaming', 'done', 'error']),
  errorMessage: z.string().optional(),
  usage: UsageSchema.optional(),
  stopReason: StopReasonSchema.optional(),
  stopped: z.boolean().optional(),
  contextDigest: z.string().max(600).optional(),
  contextRef: ContextRefSchema.optional(),
  rawMode: z.boolean().optional(),
  createdAt: z.number(),
});

export const ConversationSchema = z.object({
  id: z.string(),
  title: z.string(),
  messages: z.array(ChatMessageSchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const AiChatStateSchema = z.object({
  conversations: z.record(z.string(), ConversationSchema),
  activeConversationId: z.string().nullable(),
  panelOpen: z.boolean(),
  panelWidth: z.number().min(280).max(800),
  providerConfigs: z.object({
    openai: ProviderConfigSchema.nullable(),
    anthropic: ProviderConfigSchema.nullable(),
    openrouter: ProviderConfigSchema.nullable(),
    'openai-compatible': ProviderConfigSchema.nullable(),
  }),
  activeProvider: ChatProviderEnumSchema,
  redactionMode: z.enum(['default', 'raw']),
  // When false, the chat does NOT advertise agent tools to the model, so it
  // won't propose actions. Optional + default so older persisted state upgrades
  // cleanly to the enabled-by-default behaviour.
  agentToolsEnabled: z.boolean().optional().default(true),
  sharedProvider: SharedProviderSchema.nullable().optional().default(null),
});

export type PersistedAiChatState = z.infer<typeof AiChatStateSchema>;
