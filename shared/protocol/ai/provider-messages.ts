// shared/protocol/ai/provider-messages.ts
/**
 * Conversation turns in each provider's wire shape: tool calls and results,
 * replayed reasoning, and user attachments (images and PDFs). The routes in
 * provider-routes.ts add model, limits and auth around these.
 */
import type { ChatAttachment, ChatMessageWire, ChatRequestSpec } from './types';

const dataUrl = (file: ChatAttachment) => `data:${file.mediaType};base64,${file.data}`;

/** OpenAI Chat Completions: `image_url` for images, `file` for documents. */
function openaiUserParts(message: ChatMessageWire): unknown[] {
  return [
    ...(message.content ? [{ type: 'text', text: message.content }] : []),
    ...(message.attachments ?? []).map((file) =>
      file.kind === 'image'
        ? { type: 'image_url', image_url: { url: dataUrl(file) } }
        : { type: 'file', file: { filename: file.name, file_data: dataUrl(file) } }
    ),
  ];
}

function anthropicAttachment(file: ChatAttachment) {
  const source = { type: 'base64', media_type: file.mediaType, data: file.data };
  return file.kind === 'image'
    ? { type: 'image', source }
    : { type: 'document', source, title: file.name };
}

/** Converse names: letters, digits, spaces, hyphens, parentheses and brackets only. */
function bedrockDocumentName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '');
  const clean = base
    .replace(/[^a-zA-Z0-9\s\-()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (clean || 'document').slice(0, 200);
}

function bedrockAttachment(file: ChatAttachment) {
  const format = file.mediaType.split('/')[1] ?? '';
  return file.kind === 'image'
    ? { image: { format: format === 'jpg' ? 'jpeg' : format, source: { bytes: file.data } } }
    : { document: { format, name: bedrockDocumentName(file.name), source: { bytes: file.data } } };
}

function parseToolInput(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return input;
  }
}

export function openaiMessages(spec: ChatRequestSpec) {
  return spec.messages.map((message) => {
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant',
        content: message.content,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.input },
        })),
      };
    }
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    }
    if (message.role === 'user' && message.attachments?.length) {
      return { role: 'user', content: openaiUserParts(message) };
    }
    return { role: message.role, content: message.content };
  });
}

/** An assistant turn with neither text nor tool calls; providers reject these. */
function isEmptyAssistant(message: ChatRequestSpec['messages'][number]): boolean {
  return (
    message.role === 'assistant' && !message.content?.trim() && !(message.toolCalls?.length ?? 0)
  );
}

export function anthropicMessages(spec: ChatRequestSpec) {
  return spec.messages
    .filter((message) => message.role !== 'system')
    .filter((message) => !isEmptyAssistant(message))
    .map((message) => {
      // Signed thinking blocks go back first and unchanged: current Claude
      // models always think and expect them on the next turn of a tool loop.
      const reasoning = (message.role === 'assistant' ? (message.reasoning ?? []) : []).map(
        (block) =>
          block.type === 'thinking'
            ? { type: 'thinking', thinking: block.thinking, signature: block.signature }
            : { type: 'redacted_thinking', data: block.data }
      );
      if (message.role === 'assistant' && message.toolCalls?.length) {
        return {
          role: 'assistant',
          content: [
            ...reasoning,
            ...(message.content ? [{ type: 'text', text: message.content }] : []),
            ...message.toolCalls.map((call) => ({
              type: 'tool_use',
              id: call.id,
              name: call.name,
              input: parseToolInput(call.input),
            })),
          ],
        };
      }
      if (message.role === 'tool') {
        return {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: message.toolCallId,
              content: message.content,
              ...(message.isError ? { is_error: true } : {}),
            },
          ],
        };
      }
      if (reasoning.length > 0) {
        return {
          role: 'assistant',
          content: [
            ...reasoning,
            ...(message.content ? [{ type: 'text', text: message.content }] : []),
          ],
        };
      }
      if (message.role === 'user' && message.attachments?.length) {
        // Images and documents first, then the question: Claude reads them in order.
        return {
          role: 'user',
          content: [
            ...message.attachments.map(anthropicAttachment),
            ...(message.content ? [{ type: 'text', text: message.content }] : []),
          ],
        };
      }
      return { role: message.role, content: message.content };
    });
}

/** Map each tool call id to its function name (Gemini answers tool results by name). */
function toolNamesById(spec: ChatRequestSpec): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of spec.messages) {
    for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
  }
  return names;
}

/** Providers that reject consecutive same-role turns: merge them into one. */
function mergeConsecutive<T extends { role: string; parts?: unknown[]; content?: unknown[] }>(
  turns: T[],
  key: 'parts' | 'content'
): T[] {
  const merged: T[] = [];
  for (const turn of turns) {
    const previous = merged[merged.length - 1];
    if (previous && previous.role === turn.role) {
      (previous[key] as unknown[]).push(...((turn[key] as unknown[]) ?? []));
    } else {
      merged.push({ ...turn, [key]: [...((turn[key] as unknown[]) ?? [])] });
    }
  }
  return merged;
}

export function geminiContents(spec: ChatRequestSpec) {
  const names = toolNamesById(spec);
  const turns = spec.messages
    .filter((message) => message.role !== 'system')
    .filter((message) => !isEmptyAssistant(message))
    .map((message) => {
      if (message.role === 'tool') {
        return {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: names.get(message.toolCallId ?? '') ?? message.toolCallId ?? 'tool',
                response: { content: message.content },
              },
            },
          ],
        };
      }
      if (message.role === 'assistant') {
        return {
          role: 'model',
          parts: [
            ...(message.content ? [{ text: message.content }] : []),
            ...(message.toolCalls ?? []).map((call) => ({
              functionCall: { name: call.name, args: parseToolInput(call.input) },
              // Gemini rejects (or degrades) a tool loop whose replayed call
              // lost the thoughtSignature it was returned with.
              ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
            })),
          ],
        };
      }
      return {
        role: 'user',
        parts: [
          ...(message.attachments ?? []).map((file) => ({
            inlineData: { mimeType: file.mediaType, data: file.data },
          })),
          ...(message.content || !message.attachments?.length ? [{ text: message.content }] : []),
        ],
      };
    });
  return mergeConsecutive(turns, 'parts');
}

export function bedrockMessages(spec: ChatRequestSpec) {
  const turns = spec.messages
    .filter((message) => message.role !== 'system')
    .filter((message) => !isEmptyAssistant(message))
    .map((message) => {
      if (message.role === 'tool') {
        return {
          role: 'user',
          content: [
            {
              toolResult: {
                toolUseId: message.toolCallId,
                content: [{ text: message.content }],
              },
            },
          ],
        };
      }
      if (message.role === 'assistant') {
        return {
          role: 'assistant',
          content: [
            ...(message.content ? [{ text: message.content }] : []),
            ...(message.toolCalls ?? []).map((call) => ({
              toolUse: { toolUseId: call.id, name: call.name, input: parseToolInput(call.input) },
            })),
          ],
        };
      }
      return {
        role: 'user',
        content: [
          ...(message.attachments ?? []).map(bedrockAttachment),
          ...(message.content || !message.attachments?.length ? [{ text: message.content }] : []),
          // Converse wants a text block beside a document.
          ...(!message.content && message.attachments?.some((a) => a.kind === 'file')
            ? [{ text: 'See the attached document.' }]
            : []),
        ],
      };
    });
  return mergeConsecutive(turns, 'content');
}
