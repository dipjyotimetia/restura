import type { Fetcher, FetcherResponse } from '@shared/protocol/types';
import { describe, expect, it } from 'vitest';
import { executeAiChat } from '../ai-proxy';
import { readableProviderError } from '../provider-error';
import { scrubProviderError } from '../redaction';
import type { ChatRequestSpec, ChatStreamEvent } from '../types';

describe('readableProviderError', () => {
  it.each([
    ['OpenAI', '{"error":{"message":"Bad key","type":"invalid","param":null}}', 'Bad key'],
    ['Anthropic', '{"type":"error","error":{"type":"x","message":"Overloaded"}}', 'Overloaded'],
    ['Gemini list', '[{"error":{"code":400,"message":"Bad model"}}]', 'Bad model'],
    ['Ollama', '{"error":"model \\"x\\" not found"}', 'model "x" not found'],
    ['Bedrock', '{"message":"Access denied"}', 'Access denied'],
    [
      'a router hiding the reason',
      '{"error":{"message":"Provider returned error","metadata":{"raw":"{\\"error\\":{\\"message\\":\\"Too long\\"}}"}}}',
      'Provider returned error: Too long',
    ],
    ['JSON cut off by the preview', '{"error":{"message":"Bad key","details":["a', 'Bad key'],
    ['a raw line break inside the text', '{"error":{"message":"one\ntwo"}}', 'one\ntwo'],
    ['an escape JSON does not have', '{"error":{"message":"bad \\x here"}}', 'bad \\x here'],
    ['plain text', 'upstream is down', 'upstream is down'],
    ['JSON without a message', '{"code":7}', '{"code":7}'],
    ['nothing', '', ''],
  ])('%s', (_name, body, expected) => {
    expect(readableProviderError(body)).toBe(expected);
  });

  it('still removes a key that JSON escaping hid from the first pass', () => {
    const body = '{"error":{"message":"No such key: opaque\\u002dcredential"}}';
    expect(scrubProviderError(body, 'opaque-credential', 500)).toBe('No such key: [REDACTED]');
  });
});

describe('a connection that drops', () => {
  const spec: ChatRequestSpec = {
    provider: 'ollama',
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
    apiKeyHandleId: '',
    rawMode: false,
  };
  const messageFrom = async (fetcher: Fetcher) => {
    const events: ChatStreamEvent[] = [];
    for await (const event of executeAiChat(spec, fetcher, async () => undefined)) {
      events.push(event);
    }
    const error = events.find((event) => event.type === 'error');
    return error?.type === 'error' ? error.message : undefined;
  };

  it('says the reply was cut off, not just "terminated"', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new TypeError('terminated', { cause: new Error('other side closed') }));
      },
    });
    const response = {
      status: 200,
      statusText: 'OK',
      headers: new Headers(),
      body,
      contentLengthHeader: null,
      text: async () => '',
    } as FetcherResponse;
    expect(await messageFrom(async () => response)).toBe(
      'The connection to the provider was lost before the reply finished (terminated other side closed).'
    );
  });

  it('names the cause of a request that never got through', async () => {
    const refused = new TypeError('fetch failed', {
      cause: new Error('connect ECONNREFUSED 127.0.0.1:11434'),
    });
    expect(await messageFrom(() => Promise.reject(refused))).toContain('ECONNREFUSED');
  });
});
