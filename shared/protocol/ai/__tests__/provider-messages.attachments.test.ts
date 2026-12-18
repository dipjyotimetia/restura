import { describe, expect, it } from 'vitest';
import { PROVIDER_ROUTES } from '../provider-routes';
import type { ChatAttachment, ChatRequestSpec } from '../types';

const png: ChatAttachment = {
  kind: 'image',
  mediaType: 'image/png',
  name: 'chart.png',
  data: 'iVBORw0KGgo=',
};
const pdf: ChatAttachment = {
  kind: 'file',
  mediaType: 'application/pdf',
  name: 'Q3 report (final).v2.pdf',
  data: 'JVBERi0xLjQ=',
};

function body(provider: ChatRequestSpec['provider'], extra: Partial<ChatRequestSpec> = {}) {
  const spec: ChatRequestSpec = {
    provider,
    model: 'model',
    apiKeyHandleId: '',
    rawMode: true,
    messages: [{ role: 'user', content: 'What is in these?', attachments: [png, pdf] }],
    ...extra,
  };
  return JSON.parse(PROVIDER_ROUTES[provider].buildRequest(spec, 'key').body);
}

describe('user attachments', () => {
  it('OpenAI-shaped routes send image_url and file parts', () => {
    for (const provider of [
      'openai',
      'azure-openai',
      'openrouter',
      'ollama',
      'huggingface',
    ] as const) {
      expect(body(provider).messages[0].content).toEqual([
        { type: 'text', text: 'What is in these?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        {
          type: 'file',
          file: {
            filename: 'Q3 report (final).v2.pdf',
            file_data: 'data:application/pdf;base64,JVBERi0xLjQ=',
          },
        },
      ]);
    }
  });

  it('Anthropic sends image and document blocks before the text', () => {
    expect(body('anthropic').messages[0].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLjQ=' },
        title: 'Q3 report (final).v2.pdf',
      },
      { type: 'text', text: 'What is in these?' },
    ]);
  });

  it('Gemini sends inlineData parts', () => {
    expect(body('gemini').contents[0].parts).toEqual([
      { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
      { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0xLjQ=' } },
      { text: 'What is in these?' },
    ]);
  });

  it('Bedrock sends image and document blocks with a Converse-safe name', () => {
    expect(body('bedrock').messages[0].content).toEqual([
      { image: { format: 'png', source: { bytes: 'iVBORw0KGgo=' } } },
      {
        document: {
          format: 'pdf',
          name: 'Q3 report (final) v2',
          source: { bytes: 'JVBERi0xLjQ=' },
        },
      },
      { text: 'What is in these?' },
    ]);
  });

  it('drops an empty text part when the turn is only files', () => {
    const messages: ChatRequestSpec['messages'] = [
      { role: 'user', content: '', attachments: [png] },
    ];
    expect(body('openai', { messages }).messages[0].content).toHaveLength(1);
    expect(body('anthropic', { messages }).messages[0].content).toHaveLength(1);
    expect(body('gemini', { messages }).contents[0].parts).toHaveLength(1);
    expect(body('bedrock', { messages }).messages[0].content).toHaveLength(1);
  });

  it('gives a Bedrock document a text block when the turn has no text', () => {
    const messages: ChatRequestSpec['messages'] = [
      { role: 'user', content: '', attachments: [pdf] },
    ];
    const content = body('bedrock', { messages }).messages[0].content;
    expect(content).toHaveLength(2);
    expect(content[1]).toEqual({ text: 'See the attached document.' });
  });

  it('a jpg media type becomes Bedrock jpeg, and a nameless PDF gets a default name', () => {
    const messages: ChatRequestSpec['messages'] = [
      {
        role: 'user',
        content: 'x',
        attachments: [
          { kind: 'image', mediaType: 'image/jpg', name: 'a.jpg', data: 'AA==' },
          { ...pdf, name: '!!!.pdf' },
        ],
      },
    ];
    const content = body('bedrock', { messages }).messages[0].content;
    expect(content[0].image.format).toBe('jpeg');
    expect(content[1].document.name).toBe('document');
  });
});

describe('temperature', () => {
  it('is sent only when set, in each provider’s place', () => {
    expect(body('openai')).not.toHaveProperty('temperature');
    expect(body('openai', { temperature: 0.2 }).temperature).toBe(0.2);
    expect(body('azure-openai', { temperature: 0 }).temperature).toBe(0);
    expect(body('openrouter', { temperature: 1.5 }).temperature).toBe(1.5);
    expect(body('ollama', { temperature: 0.7 }).temperature).toBe(0.7);
    expect(body('gemini', { temperature: 0.3 }).generationConfig.temperature).toBe(0.3);
    expect(body('bedrock', { temperature: 0.4 }).inferenceConfig.temperature).toBe(0.4);
  });

  it('Anthropic clamps to its 0-1 range', () => {
    expect(body('anthropic', { temperature: 1.7 }).temperature).toBe(1);
    expect(body('anthropic', { temperature: 0.5 }).temperature).toBe(0.5);
    expect(body('anthropic')).not.toHaveProperty('temperature');
  });
});
