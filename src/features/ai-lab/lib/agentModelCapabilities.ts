import type { Modality, ModelCapabilities } from '@shared/agent-lab';
import { judgeVerdictFormat } from '@shared/protocol/ai/judge-format';
import type { Provider, Usage } from '@shared/protocol/ai/types';
import type { AiLabModelDetail, AiLabProviderConfig } from '../types';

export const CONSERVATIVE_DESKTOP_CAPABILITIES: ModelCapabilities = {
  inputModalities: ['text'],
  outputModalities: ['text'],
  structuredOutput: false,
  toolCalling: false,
  parallelToolCalls: false,
  reasoning: false,
  continuation: false,
  serverTools: [],
};

export type DesktopCapabilityProvenance =
  | { source: 'user-override' }
  | { source: 'discovered'; adapterId: 'openrouter.models'; adapterVersion: 1 }
  | {
      source: 'conservative-default';
      reason: 'model-not-in-provider-catalog' | 'no-trusted-capability-data';
    };

export interface ResolvedDesktopCapabilities {
  capabilities: ModelCapabilities;
  assertedByUser: boolean;
  provenance: DesktopCapabilityProvenance;
}

const ALLOWED_MODALITIES = new Set<Modality>(['text', 'image', 'audio', 'document']);
const MAX_TOKEN_LIMIT = 100_000_000;

function normalizedModalities(value: unknown, fallback: readonly Modality[]): Modality[] {
  if (!Array.isArray(value) || value.length === 0) return [...fallback];
  if (value.some((candidate) => !ALLOWED_MODALITIES.has(candidate as Modality))) {
    return [...fallback];
  }
  const normalized = [...new Set(value as Modality[])];
  return normalized.length > 0 ? normalized : [...fallback];
}

export function normalizeDesktopCapabilities(
  value:
    | {
        inputModalities?: unknown;
        outputModalities?: unknown;
        structuredOutput?: unknown;
        toolCalling?: unknown;
        parallelToolCalls?: unknown;
        reasoning?: unknown;
        continuation?: unknown;
        serverTools?: unknown;
        maxContextTokens?: unknown;
        maxOutputTokens?: unknown;
      }
    | undefined
): ModelCapabilities {
  const toolCalling = value?.toolCalling === true;
  const maxContextTokens = value?.maxContextTokens;
  const maxOutputTokens = value?.maxOutputTokens;
  const advertisedInput = normalizedModalities(
    value?.inputModalities,
    CONSERVATIVE_DESKTOP_CAPABILITIES.inputModalities
  );
  const advertisedOutput = normalizedModalities(
    value?.outputModalities,
    CONSERVATIVE_DESKTOP_CAPABILITIES.outputModalities
  );
  return {
    inputModalities: advertisedInput.filter((modality) => modality === 'text'),
    outputModalities: advertisedOutput.filter((modality) => modality === 'text'),
    structuredOutput: false,
    toolCalling,
    parallelToolCalls: toolCalling && value?.parallelToolCalls === true,
    reasoning: false,
    continuation: false,
    serverTools: [],
    ...(typeof maxContextTokens === 'number' &&
    Number.isInteger(maxContextTokens) &&
    maxContextTokens > 0 &&
    maxContextTokens <= MAX_TOKEN_LIMIT
      ? { maxContextTokens }
      : {}),
    ...(typeof maxOutputTokens === 'number' &&
    Number.isInteger(maxOutputTokens) &&
    maxOutputTokens > 0 &&
    maxOutputTokens <= MAX_TOKEN_LIMIT
      ? { maxOutputTokens }
      : {}),
  };
}

/** Providers whose wire sends reasoning effort (see ChatRequestSpec.effort). */
const EFFORT_PROVIDERS: ReadonlySet<Provider> = new Set([
  'anthropic',
  'openai',
  'azure-openai',
  'openrouter',
]);

/**
 * Controls the desktop wire itself implements for a provider, whatever the
 * model data says: effort where the route sends it, and a structured-output
 * schema where the provider enforces it strictly.
 */
function withWireControls(
  provider: Provider,
  capabilities: ModelCapabilities,
  userStructuredOutput?: boolean
): ModelCapabilities {
  return {
    ...capabilities,
    // A user override can turn structured output off, never on past what the wire enforces.
    structuredOutput:
      userStructuredOutput !== false &&
      (capabilities.structuredOutput || judgeVerdictFormat(provider) === 'schema'),
    reasoning: capabilities.reasoning || EFFORT_PROVIDERS.has(provider),
  };
}

export function hasTrustedCapabilityProvenance(detail: AiLabModelDetail): boolean {
  const provenance = detail?.agentCapabilityProvenance;
  return (
    provenance?.source === 'discovered' &&
    provenance.adapterId === 'openrouter.models' &&
    provenance.adapterVersion === 1
  );
}

export function capabilitiesForDesktopModel(
  config: AiLabProviderConfig,
  model: string
): ResolvedDesktopCapabilities {
  if (!config.models.includes(model)) {
    return {
      capabilities: CONSERVATIVE_DESKTOP_CAPABILITIES,
      assertedByUser: false,
      provenance: { source: 'conservative-default', reason: 'model-not-in-provider-catalog' },
    };
  }
  const override = config.capabilityOverrides?.[model];
  if (override) {
    return {
      capabilities: withWireControls(
        config.provider,
        normalizeDesktopCapabilities(override),
        typeof override.structuredOutput === 'boolean' ? override.structuredOutput : undefined
      ),
      assertedByUser: true,
      provenance: { source: 'user-override' },
    };
  }

  const detail = config.modelDetails?.[model];
  const discovered =
    config.provider === 'openrouter' && detail && hasTrustedCapabilityProvenance(detail)
      ? detail.agentCapabilities
      : undefined;
  const capabilities = normalizeDesktopCapabilities(discovered);
  // A discovered output cap (e.g. Anthropic's model list) bounds each call even
  // when the rest of the capability data is not trusted.
  const discoveredCap = detail?.maxOutputTokens;
  if (
    capabilities.maxOutputTokens === undefined &&
    typeof discoveredCap === 'number' &&
    Number.isInteger(discoveredCap) &&
    discoveredCap > 0 &&
    discoveredCap <= MAX_TOKEN_LIMIT
  ) {
    capabilities.maxOutputTokens = discoveredCap;
  }
  return {
    capabilities: withWireControls(config.provider, capabilities),
    assertedByUser: false,
    provenance: discovered
      ? {
          source: 'discovered',
          adapterId: 'openrouter.models',
          adapterVersion: 1,
        }
      : { source: 'conservative-default', reason: 'no-trusted-capability-data' },
  };
}

/**
 * Reports cost only when it can be derived from exact model metadata or an
 * explicit user assertion that the configured endpoint is local and free.
 *
 * `promptTokens` includes any cached tokens, so those are split out and priced
 * at their own rates. If tokens were cached but the matching cache price is not
 * known, the cost cannot be derived exactly and is reported as unknown rather
 * than mispriced at the plain input rate.
 */
export function knownCostForCompletion(
  config: AiLabProviderConfig,
  model: string,
  completion: Pick<Usage, 'promptTokens' | 'completionTokens'> &
    Partial<Pick<Usage, 'cacheReadTokens' | 'cacheWriteTokens'>>
): number | undefined {
  if (!config.models.includes(model)) return undefined;
  if (config.costPolicy === 'local-zero') return 0;

  const pricing = config.modelDetails?.[model]?.pricing;
  const validPrice = (price: number | undefined): price is number =>
    price !== undefined && Number.isFinite(price) && price >= 0;
  const promptPrice = pricing?.promptPerMTokUSD;
  const completionPrice = pricing?.completionPerMTokUSD;
  if (!validPrice(promptPrice) || !validPrice(completionPrice)) return undefined;

  const cacheRead = completion.cacheReadTokens ?? 0;
  const cacheWrite = completion.cacheWriteTokens ?? 0;
  const cacheReadPrice = pricing?.cacheReadPerMTokUSD;
  const cacheWritePrice = pricing?.cacheWritePerMTokUSD;
  if (cacheRead > 0 && !validPrice(cacheReadPrice)) return undefined;
  if (cacheWrite > 0 && !validPrice(cacheWritePrice)) return undefined;

  const uncachedPrompt = Math.max(0, completion.promptTokens - cacheRead - cacheWrite);
  return (
    (uncachedPrompt * promptPrice +
      (cacheRead > 0 ? cacheRead * cacheReadPrice! : 0) +
      (cacheWrite > 0 ? cacheWrite * cacheWritePrice! : 0) +
      completion.completionTokens * completionPrice) /
    1_000_000
  );
}
