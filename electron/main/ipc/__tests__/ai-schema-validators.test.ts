import { describe, expect, it } from 'vitest';
import {
  AiChatRequestSchema,
  AiLabBatchResultsSchema,
  AiLabBatchStatusSchema,
  AiLabBatchSubmitSchema,
  AiLabCompleteCancelSchema,
  AiLabCompleteSchema,
  AiLabDiscoverSchema,
  AiLabStreamSchema,
} from '../ipc-validators';

// Shared base for inference specs: fill in provider + apiKeyHandleId per case.
function inferenceSpec(over: Record<string, unknown>): Record<string, unknown> {
  return {
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: 'hi' }],
    rawMode: true,
    ...over,
  };
}

function completeSpec(over: Record<string, unknown>): Record<string, unknown> {
  return inferenceSpec({ operationId: crypto.randomUUID(), ...over });
}

describe('AiChatRequestSchema — API-key requirement for cloud providers', () => {
  it('accepts a cloud provider WITH an API key handle', () => {
    const r = AiChatRequestSchema.safeParse(
      inferenceSpec({
        streamId: crypto.randomUUID(),
        provider: 'openai',
        apiKeyHandleId: crypto.randomUUID(),
      })
    );
    expect(r.success).toBe(true);
  });

  it.each(['openai', 'anthropic', 'openrouter'])(
    'rejects a cloud provider (%s) WITHOUT an API key handle',
    (provider) => {
      const r = AiChatRequestSchema.safeParse(
        inferenceSpec({ streamId: crypto.randomUUID(), provider })
      );
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues.some((i) => i.path.includes('apiKeyHandleId'))).toBe(true);
      }
    }
  );

  it('accepts a keyless openai-compatible (local) provider with a base URL', () => {
    const r = AiChatRequestSchema.safeParse(
      inferenceSpec({
        streamId: crypto.randomUUID(),
        provider: 'openai-compatible',
        baseUrlOverride: 'http://localhost:11434',
      })
    );
    expect(r.success).toBe(true);
  });
});

describe('AiLabCompleteSchema / AiLabStreamSchema — API-key requirement', () => {
  it.each(['openai', 'anthropic', 'openrouter', 'huggingface'])(
    'rejects a cloud provider (%s) complete WITHOUT an API key handle',
    (provider) => {
      const r = AiLabCompleteSchema.safeParse(completeSpec({ provider }));
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues.some((i) => i.path.includes('apiKeyHandleId'))).toBe(true);
      }
    }
  );

  it.each(['openai', 'anthropic', 'openrouter', 'huggingface'])(
    'accepts a cloud provider (%s) complete WITH an API key handle',
    (provider) => {
      const r = AiLabCompleteSchema.safeParse(
        completeSpec({ provider, apiKeyHandleId: crypto.randomUUID() })
      );
      expect(r.success).toBe(true);
    }
  );

  it.each(['ollama', 'openai-compatible'])(
    'accepts a keyless local provider (%s) for complete',
    (provider) => {
      const r = AiLabCompleteSchema.safeParse(
        completeSpec({
          provider,
          ...(provider === 'openai-compatible'
            ? { baseUrlOverride: 'http://localhost:11434' }
            : {}),
        })
      );
      expect(r.success).toBe(true);
    }
  );

  it('rejects a keyless HuggingFace stream call', () => {
    const r = AiLabStreamSchema.safeParse(
      inferenceSpec({ provider: 'huggingface', streamId: crypto.randomUUID() })
    );
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.some((i) => i.path.includes('apiKeyHandleId'))).toBe(true);
    }
  });
});

describe('AiLabCompleteCancelSchema', () => {
  it('rejects a malformed operation ID', () => {
    expect(AiLabCompleteCancelSchema.safeParse({ operationId: 'not-a-uuid' }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(
      AiLabCompleteCancelSchema.safeParse({
        operationId: crypto.randomUUID(),
        unexpected: true,
      }).success
    ).toBe(false);
  });
});

describe('AiLabDiscoverSchema — API-key requirement for discovery', () => {
  it.each(['openai', 'anthropic', 'huggingface'])(
    'rejects a key-required cloud provider (%s) discovery WITHOUT any key',
    (provider) => {
      const r = AiLabDiscoverSchema.safeParse({
        provider,
        baseUrl: 'https://api.openai.com',
      });
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues.some((i) => i.path.includes('apiKey'))).toBe(true);
      }
    }
  );

  it.each(['openai', 'anthropic', 'huggingface'])(
    'accepts a key-required cloud provider (%s) discovery WITH a plaintext apiKey',
    (provider) => {
      const r = AiLabDiscoverSchema.safeParse({
        provider,
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-test',
      });
      expect(r.success).toBe(true);
    }
  );

  it.each(['openai', 'anthropic', 'huggingface'])(
    'accepts a key-required cloud provider (%s) discovery WITH an apiKeyHandleId',
    (provider) => {
      const r = AiLabDiscoverSchema.safeParse({
        provider,
        baseUrl: 'https://api.openai.com',
        apiKeyHandleId: crypto.randomUUID(),
      });
      expect(r.success).toBe(true);
    }
  );

  it('accepts OpenRouter discovery WITHOUT a key (public catalog)', () => {
    const r = AiLabDiscoverSchema.safeParse({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api',
    });
    expect(r.success).toBe(true);
  });

  it.each(['ollama', 'openai-compatible'])(
    'accepts a keyless local provider (%s) discovery',
    (provider) => {
      const r = AiLabDiscoverSchema.safeParse({
        provider,
        baseUrl: 'http://localhost:11434',
      });
      expect(r.success).toBe(true);
    }
  );
});

describe('AiLabStreamSchema — Playground attachments and temperature', () => {
  const stream = (over: Record<string, unknown>) =>
    AiLabStreamSchema.safeParse(
      inferenceSpec({
        streamId: crypto.randomUUID(),
        provider: 'ollama',
        ...over,
      })
    );
  const imageMessage = (attachment: Record<string, unknown>) => ({
    messages: [{ role: 'user', content: 'what is this?', attachments: [attachment] }],
  });
  const png = { kind: 'image', mediaType: 'image/png', name: 'a.png', data: 'iVBORw0KGgo=' };

  it('accepts an image and a PDF attachment', () => {
    expect(stream(imageMessage(png)).success).toBe(true);
    expect(
      stream(
        imageMessage({
          kind: 'file',
          mediaType: 'application/pdf',
          name: 'a.pdf',
          data: 'JVBERi0=',
        })
      ).success
    ).toBe(true);
  });

  it('rejects a media type that does not match the attachment kind', () => {
    expect(stream(imageMessage({ ...png, mediaType: 'application/pdf' })).success).toBe(false);
    expect(stream(imageMessage({ ...png, mediaType: 'image/svg+xml' })).success).toBe(false);
  });

  it('rejects data that is not base64', () => {
    expect(stream(imageMessage({ ...png, data: 'not base64!' })).success).toBe(false);
  });

  it('rejects more than four attachments on one message', () => {
    const r = stream({
      messages: [{ role: 'user', content: 'x', attachments: Array.from({ length: 5 }, () => png) }],
    });
    expect(r.success).toBe(false);
  });

  it('bounds temperature to 0..2', () => {
    expect(stream({ temperature: 0 }).success).toBe(true);
    expect(stream({ temperature: 2 }).success).toBe(true);
    expect(stream({ temperature: -0.1 }).success).toBe(false);
    expect(stream({ temperature: 2.5 }).success).toBe(false);
  });
});

describe('AI Lab batch schemas', () => {
  const target = { provider: 'anthropic', apiKeyHandleId: crypto.randomUUID() };
  const submit = (over: Record<string, unknown>) =>
    AiLabBatchSubmitSchema.safeParse({
      ...target,
      model: 'claude-opus-5-5',
      rawMode: false,
      requests: [{ customId: 'case-0', messages: [{ role: 'user', content: 'hi' }] }],
      ...over,
    });

  it('accepts a batch for a provider with a batch API', () => {
    expect(submit({}).success).toBe(true);
    expect(submit({ provider: 'openai', effort: 'low' }).success).toBe(true);
  });

  it('rejects other providers, a missing key, bad ids and unknown fields', () => {
    expect(submit({ provider: 'gemini' }).success).toBe(false);
    expect(submit({ apiKeyHandleId: undefined }).success).toBe(false);
    expect(
      submit({ requests: [{ customId: 'a/b', messages: [{ role: 'user', content: 'x' }] }] })
        .success
    ).toBe(false);
    expect(submit({ requests: [] }).success).toBe(false);
    expect(submit({ apiKey: 'sk-plain' }).success).toBe(false);
  });

  it('accepts only plain-token batch ids', () => {
    expect(AiLabBatchStatusSchema.safeParse({ ...target, batchId: 'msgbatch_01' }).success).toBe(
      true
    );
    expect(AiLabBatchStatusSchema.safeParse({ ...target, batchId: '../x' }).success).toBe(false);
    expect(AiLabBatchResultsSchema.safeParse({ ...target, batchId: 'b', model: 'm' }).success).toBe(
      true
    );
  });
});

describe('AiChatRequestSchema — AI Lab provider kinds for the assistant', () => {
  const chat = (over: Record<string, unknown>) =>
    AiChatRequestSchema.safeParse(
      inferenceSpec({ streamId: crypto.randomUUID(), apiKeyHandleId: crypto.randomUUID(), ...over })
    );

  it('accepts every AI Lab provider kind', () => {
    for (const provider of ['gemini', 'bedrock', 'huggingface']) {
      expect(chat({ provider }).success).toBe(true);
    }
    expect(chat({ provider: 'ollama', apiKeyHandleId: undefined }).success).toBe(true);
  });

  it('requires a base URL for Azure, like openai-compatible', () => {
    expect(chat({ provider: 'azure-openai' }).success).toBe(false);
    expect(
      chat({ provider: 'azure-openai', baseUrlOverride: 'https://x.openai.azure.com' }).success
    ).toBe(true);
    expect(chat({ provider: 'mistral' }).success).toBe(false);
  });
});
