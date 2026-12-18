import { describe, expect, it } from 'vitest';
import { applyCellEvent } from '../playgroundCell';
import {
  attachmentKind,
  followUpMessages,
  MAX_ATTACHMENT_BYTES,
  openingMessages,
  parseTemperature,
  readAttachment,
} from '../playgroundConversation';

const img = { kind: 'image' as const, mediaType: 'image/png', name: 'a.png', data: 'AA==' };

describe('playground conversations', () => {
  it('opens with the system prompt and a user turn carrying its files', () => {
    expect(openingMessages('Be brief.', 'Hi', [img])).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi', attachments: [img] },
    ]);
    expect(openingMessages('', 'Hi', [])).toEqual([{ role: 'user', content: 'Hi' }]);
  });

  it('continues with the model’s answer and reasoning, then the follow-up', () => {
    const history = openingMessages('', 'Hi', []);
    const reasoning = [{ type: 'thinking' as const, thinking: '', signature: 'sig' }];
    expect(followUpMessages(history, { text: 'Hello', reasoning }, 'More?', [img])).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello', reasoning },
      { role: 'user', content: 'More?', attachments: [img] },
    ]);
  });

  it('answers every tool call with the follow-up as its result', () => {
    const toolCalls = [
      { id: 'c1', name: 'weather', input: '{"city":"Oslo"}' },
      { id: 'c2', name: 'time', input: '{}' },
    ];
    const next = followUpMessages(
      [{ role: 'user', content: 'Hi' }],
      { text: '', toolCalls },
      '21C',
      [img]
    );
    expect(next.slice(1)).toEqual([
      { role: 'assistant', content: '', toolCalls },
      { role: 'tool', toolCallId: 'c1', content: '21C' },
      { role: 'tool', toolCallId: 'c2', content: '21C' },
    ]);
  });

  it('parses temperature', () => {
    expect(parseTemperature('')).toEqual({ error: null });
    expect(parseTemperature(' 0.7 ')).toEqual({ value: 0.7, error: null });
    expect(parseTemperature('3').error).toMatch(/0 to 2/);
    expect(parseTemperature('hot').error).toMatch(/0 to 2/);
  });

  it('reads images and PDFs, and refuses other types and oversize files', async () => {
    const file = (type: string, size = 3) => ({
      name: 'f',
      type,
      size,
      arrayBuffer: async () => new Uint8Array([104, 105, 33]).buffer,
    });
    expect(attachmentKind('application/pdf')).toBe('file');
    expect(attachmentKind('text/plain')).toBeUndefined();
    expect((await readAttachment(file('image/webp'))).attachment).toEqual({
      kind: 'image',
      mediaType: 'image/webp',
      name: 'f',
      data: 'aGkh',
    });
    expect((await readAttachment(file('text/plain'))).error).toMatch(/only PNG/);
    expect((await readAttachment(file('application/pdf', MAX_ATTACHMENT_BYTES + 1))).error).toMatch(
      /6 MB/
    );
  });
});

describe('playground cells', () => {
  const cfg = { provider: 'openai' as const, pricingKnown: true };
  it('collects tool calls and reasoning for the next turn', () => {
    const withCall = applyCellEvent(
      undefined,
      { type: 'tool_call', id: 'c1', name: 'weather', input: '{}' },
      cfg
    );
    expect(withCall?.toolCalls).toEqual([{ id: 'c1', name: 'weather', input: '{}' }]);
    const withReasoning = applyCellEvent(
      withCall,
      { type: 'reasoning', block: { type: 'redacted_thinking', data: 'x' } },
      cfg
    );
    expect(withReasoning?.reasoning).toEqual([{ type: 'redacted_thinking', data: 'x' }]);
    expect(withReasoning?.toolCalls).toHaveLength(1);
  });
});
