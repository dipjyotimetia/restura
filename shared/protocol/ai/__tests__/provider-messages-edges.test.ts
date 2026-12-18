import { describe, expect, it } from 'vitest';
import {
  anthropicMessages,
  bedrockMessages,
  geminiContents,
  openaiMessages,
} from '../provider-messages';
import type { ChatAttachment, ChatMessageWire, ChatRequestSpec } from '../types';

const spec = (messages: ChatMessageWire[]): ChatRequestSpec => ({
  provider: 'anthropic',
  model: 'm',
  messages,
  apiKeyHandleId: 'h',
  rawMode: false,
});
const png: ChatAttachment = { kind: 'image', mediaType: 'image/png', name: 'a.png', data: 'AA' };
const jpg: ChatAttachment = { kind: 'image', mediaType: 'image/jpg', name: 'b.jpg', data: 'BB' };
const pdf: ChatAttachment = {
  kind: 'file',
  mediaType: 'application/pdf',
  name: 'Q3 report (final)!.pdf',
  data: 'CC',
};
const weird: ChatAttachment = { kind: 'file', mediaType: 'odd', name: '!!!.pdf', data: 'DD' };

describe('openaiMessages', () => {
  it('maps tool calls, tool results and attachments with and without text', () => {
    const out = openaiMessages(
      spec([
        { role: 'user', content: '', attachments: [png, pdf] },
        { role: 'user', content: 'Look', attachments: [png] },
        {
          role: 'assistant',
          content: 'calling',
          toolCalls: [{ id: 'c1', name: 'f', input: '{}' }],
        },
        { role: 'tool', content: 'done', toolCallId: 'c1' },
        { role: 'assistant', content: 'plain', toolCalls: [] },
      ])
    );
    expect(out[0]).toEqual({
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
        {
          type: 'file',
          file: { filename: pdf.name, file_data: 'data:application/pdf;base64,CC' },
        },
      ],
    });
    expect((out[1] as { content: unknown[] }).content[0]).toEqual({ type: 'text', text: 'Look' });
    expect(out[2]).toMatchObject({ tool_calls: [{ id: 'c1', type: 'function' }] });
    expect(out[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'done' });
    expect(out[4]).toEqual({ role: 'assistant', content: 'plain' });
  });
});

describe('anthropicMessages', () => {
  it('replays reasoning, keeps errors, orders attachments and drops empty turns', () => {
    const out = anthropicMessages(
      spec([
        { role: 'system', content: 'sys' },
        { role: 'user', content: '', attachments: [png, pdf] },
        { role: 'user', content: 'Q', attachments: [png] },
        {
          role: 'assistant',
          content: '',
          reasoning: [{ type: 'redacted_thinking', data: 'x' }],
          toolCalls: [{ id: 't', name: 'f', input: 'not json' }],
        },
        { role: 'tool', content: 'boom', toolCallId: 't', isError: true },
        { role: 'tool', content: 'ok', toolCallId: 't' },
        {
          role: 'assistant',
          content: 'final',
          reasoning: [{ type: 'thinking', thinking: 'hm', signature: 's' }],
        },
        { role: 'assistant', content: '   ' },
        {
          role: 'user',
          reasoning: [{ type: 'thinking', thinking: 'x', signature: 'y' }],
          content: 'u',
        },
      ])
    );
    expect(out[0]).toMatchObject({
      content: [{ type: 'image' }, { type: 'document', title: pdf.name }],
    });
    expect((out[1] as { content: unknown[] }).content).toHaveLength(2);
    expect(out[2]).toMatchObject({
      content: [
        { type: 'redacted_thinking', data: 'x' },
        { type: 'tool_use', input: 'not json' },
      ],
    });
    expect(out[3]).toMatchObject({ content: [{ is_error: true }] });
    expect((out[4] as { content: Record<string, unknown>[] }).content[0]).not.toHaveProperty(
      'is_error'
    );
    expect(out[5]).toEqual({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'hm', signature: 's' },
        { type: 'text', text: 'final' },
      ],
    });
    expect(out[6]).toEqual({ role: 'user', content: 'u' });
    expect(out).toHaveLength(7);
  });
});

describe('geminiContents', () => {
  it('answers tools by name, keeps signatures and merges same-role turns', () => {
    const out = geminiContents(
      spec([
        { role: 'user', content: '', attachments: [png] },
        { role: 'user', content: 'Q' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'c1', name: 'look', input: '{"q":1}', thoughtSignature: 'sig' },
            { id: 'c2', name: 'other', input: '{}' },
          ],
        },
        { role: 'tool', content: 'r1', toolCallId: 'c1' },
        { role: 'tool', content: 'r2', toolCallId: 'unknown' },
        { role: 'tool', content: 'r3' },
        { role: 'assistant', content: 'done' },
      ])
    );
    expect(out[0]).toEqual({
      role: 'user',
      parts: [{ inlineData: { mimeType: 'image/png', data: 'AA' } }, { text: 'Q' }],
    });
    expect(out[1]).toMatchObject({
      role: 'model',
      parts: [
        { functionCall: { name: 'look', args: { q: 1 } }, thoughtSignature: 'sig' },
        { functionCall: { name: 'other' } },
      ],
    });
    expect((out[1] as { parts: Record<string, unknown>[] }).parts[1]).not.toHaveProperty(
      'thoughtSignature'
    );
    const names = (out[2] as { parts: { functionResponse: { name: string } }[] }).parts.map(
      (p) => p.functionResponse.name
    );
    expect(names).toEqual(['look', 'unknown', 'tool']);
    expect(out[3]).toEqual({ role: 'model', parts: [{ text: 'done' }] });
  });
});

describe('bedrockMessages', () => {
  it('maps attachments, names documents and adds the text a document needs', () => {
    const out = bedrockMessages(
      spec([
        { role: 'user', content: '', attachments: [jpg, pdf, weird] },
        {
          role: 'assistant',
          content: 'calling',
          toolCalls: [{ id: 't', name: 'f', input: '{"a":1}' }],
        },
        { role: 'tool', content: 'r', toolCallId: 't' },
        { role: 'user', content: 'thanks', attachments: [png] },
        { role: 'assistant', content: '', toolCalls: [{ id: 'u', name: 'g', input: '{}' }] },
      ])
    );
    const first = (out[0] as { content: Record<string, unknown>[] }).content;
    expect(first[0]).toEqual({ image: { format: 'jpeg', source: { bytes: 'BB' } } });
    expect(first[1]).toMatchObject({ document: { format: 'pdf', name: 'Q3 report (final)' } });
    expect(first[2]).toMatchObject({ document: { format: '', name: 'document' } });
    expect(first[3]).toEqual({ text: 'See the attached document.' });
    expect(out[1]).toMatchObject({
      content: [{ text: 'calling' }, { toolUse: { toolUseId: 't', input: { a: 1 } } }],
    });
    // The tool result and the next user turn merge into one user turn.
    expect((out[2] as { content: unknown[] }).content).toHaveLength(3);
    expect(out[3]).toMatchObject({ content: [{ toolUse: { name: 'g' } }] });
  });
});
