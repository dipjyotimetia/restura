import type { ModelCapabilities } from '@shared/agent-lab';
import { describe, expect, it } from 'vitest';
import type { AiLabProviderConfig } from '../../types';
import {
  CONSERVATIVE_DESKTOP_CAPABILITIES,
  capabilitiesForDesktopModel,
  knownCostForCompletion,
} from '../agentModelCapabilities';

function config(patch: Partial<AiLabProviderConfig> = {}): AiLabProviderConfig {
  return {
    id: 'cfg',
    provider: 'openai-compatible',
    label: 'Gateway',
    pricingKnown: false,
    isLocal: true,
    models: ['custom'],
    createdAt: 0,
    ...patch,
  };
}

const TOOL_CAPABILITIES: ModelCapabilities = {
  ...CONSERVATIVE_DESKTOP_CAPABILITIES,
  toolCalling: true,
};

describe('desktop model capability negotiation', () => {
  it('defaults unknown models to text-only without agent features', () => {
    expect(capabilitiesForDesktopModel(config(), 'custom')).toEqual({
      capabilities: CONSERVATIVE_DESKTOP_CAPABILITIES,
      assertedByUser: false,
      provenance: { source: 'conservative-default', reason: 'no-trusted-capability-data' },
    });
  });

  it('bounds calls by a discovered output cap without trusting other data', () => {
    const result = capabilitiesForDesktopModel(
      config({
        provider: 'anthropic',
        models: ['claude-haiku-4-5'],
        modelDetails: { 'claude-haiku-4-5': { maxOutputTokens: 64_000 } },
      }),
      'claude-haiku-4-5'
    );
    // The Anthropic wire itself sends effort and enforces a response schema.
    expect(result.capabilities).toEqual({
      ...CONSERVATIVE_DESKTOP_CAPABILITIES,
      structuredOutput: true,
      reasoning: true,
      maxOutputTokens: 64_000,
    });
  });

  it('lets a user override turn structured output off on a schema provider', () => {
    const off = capabilitiesForDesktopModel(
      config({
        provider: 'openai',
        models: ['gpt'],
        capabilityOverrides: { gpt: { ...TOOL_CAPABILITIES, structuredOutput: false } },
      }),
      'gpt'
    );
    expect(off.capabilities.structuredOutput).toBe(false);
    const on = capabilitiesForDesktopModel(
      config({
        provider: 'openai',
        models: ['gpt'],
        capabilityOverrides: { gpt: { ...TOOL_CAPABILITIES, structuredOutput: true } },
      }),
      'gpt'
    );
    expect(on.capabilities.structuredOutput).toBe(true);
  });

  it('uses only discovered model-specific capability metadata', () => {
    const result = capabilitiesForDesktopModel(
      config({
        provider: 'openrouter',
        isLocal: false,
        modelDetails: {
          custom: {
            agentCapabilities: {
              inputModalities: ['text', 'image'],
              structuredOutput: true,
              toolCalling: true,
              reasoning: true,
              continuation: true,
              maxContextTokens: 32_000,
            },
            agentCapabilityProvenance: {
              source: 'discovered',
              adapterId: 'openrouter.models',
              adapterVersion: 1,
            },
          },
        },
      }),
      'custom'
    );

    expect(result.assertedByUser).toBe(false);
    expect(result.provenance).toEqual({
      source: 'discovered',
      adapterId: 'openrouter.models',
      adapterVersion: 1,
    });
    expect(result.capabilities).toMatchObject({
      inputModalities: ['text'],
      toolCalling: true,
      // OpenRouter passes a schema on without enforcing it; it does send effort.
      structuredOutput: false,
      reasoning: true,
      continuation: false,
      maxContextTokens: 32_000,
    });
  });

  it('rejects OpenRouter discovery provenance on a different provider config', () => {
    const result = capabilitiesForDesktopModel(
      config({
        provider: 'anthropic',
        isLocal: false,
        modelDetails: {
          custom: {
            agentCapabilities: { toolCalling: true, structuredOutput: true },
            agentCapabilityProvenance: {
              source: 'discovered',
              adapterId: 'openrouter.models',
              adapterVersion: 1,
            },
          },
        },
      }),
      'custom'
    );

    expect(result.capabilities).toMatchObject({
      toolCalling: false,
      // From the Anthropic wire, not from the rejected discovery data.
      structuredOutput: true,
    });
  });

  it('normalizes inconsistent partial discovery metadata field by field', () => {
    const result = capabilitiesForDesktopModel(
      config({
        modelDetails: {
          custom: {
            agentCapabilities: {
              inputModalities: [],
              outputModalities: ['video' as never],
              parallelToolCalls: true,
              toolCalling: false,
              serverTools: ['valid', '', ...Array.from({ length: 40 }, (_, i) => `tool-${i}`)],
            },
            agentCapabilityProvenance: {
              source: 'discovered',
              adapterId: 'openrouter.models',
              adapterVersion: 1,
            },
          },
        },
      }),
      'custom'
    );

    expect(result.capabilities).toMatchObject({
      inputModalities: ['text'],
      outputModalities: ['text'],
      toolCalling: false,
      parallelToolCalls: false,
      structuredOutput: false,
      reasoning: false,
      serverTools: [],
    });
  });

  it('drops server tools when tool calling is not enabled', () => {
    const result = capabilitiesForDesktopModel(
      config({
        modelDetails: {
          custom: {
            agentCapabilities: { toolCalling: false, serverTools: ['web-search'] },
            agentCapabilityProvenance: {
              source: 'discovered',
              adapterId: 'openrouter.models',
              adapterVersion: 1,
            },
          },
        },
      }),
      'custom'
    );

    expect(result.capabilities.serverTools).toEqual([]);
  });

  it('marks explicit capability overrides as user asserted', () => {
    const result = capabilitiesForDesktopModel(
      config({ capabilityOverrides: { custom: TOOL_CAPABILITIES } }),
      'custom'
    );

    expect(result.assertedByUser).toBe(true);
    expect(result.provenance).toEqual({ source: 'user-override' });
    expect(result.capabilities.toolCalling).toBe(true);
  });

  it('intersects user and discovery claims with the text-and-tools desktop transport', () => {
    const advertised: ModelCapabilities = {
      inputModalities: ['text', 'image', 'audio', 'document'],
      outputModalities: ['text', 'image'],
      structuredOutput: true,
      toolCalling: true,
      parallelToolCalls: true,
      reasoning: true,
      continuation: true,
      serverTools: ['web-search'],
    };

    const result = capabilitiesForDesktopModel(
      config({ capabilityOverrides: { custom: advertised } }),
      'custom'
    );

    expect(result.capabilities).toEqual({
      inputModalities: ['text'],
      outputModalities: ['text'],
      structuredOutput: false,
      toolCalling: true,
      parallelToolCalls: true,
      reasoning: false,
      continuation: false,
      serverTools: [],
    });
  });
});

describe('known completion cost', () => {
  const completion = {
    promptTokens: 2_000_000,
    completionTokens: 500_000,
    estimatedCostUSD: 0,
  };

  it('omits cost for unknown pricing even when the provider reports zero', () => {
    expect(knownCostForCompletion(config({ pricingKnown: false }), 'custom', completion)).toBe(
      undefined
    );
  });

  it('calculates cost from exact discovered model pricing', () => {
    expect(
      knownCostForCompletion(
        config({
          pricingKnown: true,
          modelDetails: {
            custom: { pricing: { promptPerMTokUSD: 2, completionPerMTokUSD: 8 } },
          },
        }),
        'custom',
        completion
      )
    ).toBe(8);
  });

  describe('with cached prompt tokens', () => {
    const cached = {
      promptTokens: 3_000_000,
      completionTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    };
    const priced = (pricing: Record<string, number>) =>
      config({
        pricingKnown: true,
        modelDetails: { custom: { pricing } },
      });

    it('prices cache reads and writes at their own rates, not the input rate', () => {
      // 1M uncached x $4 + 1M read x $0.4 + 1M write x $5 + 1M output x $20
      expect(
        knownCostForCompletion(
          priced({
            promptPerMTokUSD: 4,
            completionPerMTokUSD: 20,
            cacheReadPerMTokUSD: 0.4,
            cacheWritePerMTokUSD: 5,
          }),
          'custom',
          cached
        )
      ).toBeCloseTo(29.4, 6);
    });

    it('omits cost when cache reads occurred but no cache-read price is known', () => {
      expect(
        knownCostForCompletion(
          priced({ promptPerMTokUSD: 4, completionPerMTokUSD: 20, cacheWritePerMTokUSD: 5 }),
          'custom',
          cached
        )
      ).toBeUndefined();
    });

    it('omits cost when cache writes occurred but no cache-write price is known', () => {
      expect(
        knownCostForCompletion(
          priced({ promptPerMTokUSD: 4, completionPerMTokUSD: 20, cacheReadPerMTokUSD: 0.4 }),
          'custom',
          cached
        )
      ).toBeUndefined();
    });

    it('does not need cache prices when no tokens were cached', () => {
      expect(
        knownCostForCompletion(priced({ promptPerMTokUSD: 2, completionPerMTokUSD: 8 }), 'custom', {
          promptTokens: 1_000_000,
          completionTokens: 500_000,
        })
      ).toBeCloseTo(6, 6);
    });
  });

  it.each(['http://localhost:11434', 'https://ollama.example.test'])(
    'keeps Ollama cost unknown by default at %s',
    (baseUrl) => {
      expect(
        knownCostForCompletion(
          config({ provider: 'ollama', isLocal: true, pricingKnown: false, baseUrl }),
          'custom',
          completion
        )
      ).toBeUndefined();
    }
  );

  it('classifies cost as zero only after an explicit local-zero assertion', () => {
    expect(
      knownCostForCompletion(
        config({
          provider: 'ollama',
          isLocal: true,
          pricingKnown: false,
          costPolicy: 'local-zero',
        }),
        'custom',
        completion
      )
    ).toBe(0);
  });
});
