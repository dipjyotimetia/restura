// Playground conversations: each model keeps its own thread, so a follow-up
// goes to every model with that model's earlier answers, tool calls and
// signed reasoning replayed unchanged.
import {
  ATTACHMENT_MEDIA_TYPES,
  type ChatAttachment,
  type ChatToolCall,
  type ReasoningBlock,
} from '@shared/protocol/ai/types';
import type { LlmChatMessage } from './llmClient';

/** ~6 MB of file per attachment once decoded (the IPC limit is 8M base64 chars). */
export const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;
export const MAX_ATTACHMENTS = 4;

/** The model's finished answer, as the next request replays it. */
export interface AnswerTurn {
  text: string;
  toolCalls?: ChatToolCall[];
  reasoning?: ReasoningBlock[];
}

/** The opening request: optional system prompt, then the user turn with its files. */
export function openingMessages(
  system: string,
  user: string,
  attachments: ChatAttachment[]
): LlmChatMessage[] {
  return [
    ...(system ? [{ role: 'system' as const, content: system }] : []),
    {
      role: 'user' as const,
      content: user,
      ...(attachments.length > 0 ? { attachments } : {}),
    },
  ];
}

/**
 * The next request for one model: its history, its last answer, then either
 * the follow-up as a user turn or, when the answer called tools, the
 * follow-up as the result of every call (providers require a result per
 * call before the conversation can go on).
 */
export function followUpMessages(
  history: LlmChatMessage[],
  answer: AnswerTurn,
  text: string,
  attachments: ChatAttachment[]
): LlmChatMessage[] {
  const assistant: LlmChatMessage = {
    role: 'assistant',
    content: answer.text,
    ...(answer.toolCalls?.length ? { toolCalls: answer.toolCalls } : {}),
    ...(answer.reasoning?.length ? { reasoning: answer.reasoning } : {}),
  };
  if (answer.toolCalls?.length) {
    return [
      ...history,
      assistant,
      ...answer.toolCalls.map((call) => ({
        role: 'tool' as const,
        toolCallId: call.id,
        content: text,
      })),
    ];
  }
  return [
    ...history,
    assistant,
    { role: 'user', content: text, ...(attachments.length > 0 ? { attachments } : {}) },
  ];
}

/** '' = provider default; otherwise a number from 0 to 2. */
export function parseTemperature(text: string): { value?: number; error: string | null } {
  const trimmed = text.trim();
  if (!trimmed) return { error: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 2) {
    return { error: 'Temperature must be a number from 0 to 2.' };
  }
  return { value, error: null };
}

export function attachmentKind(mediaType: string): ChatAttachment['kind'] | undefined {
  if ((ATTACHMENT_MEDIA_TYPES.image as readonly string[]).includes(mediaType)) return 'image';
  if ((ATTACHMENT_MEDIA_TYPES.file as readonly string[]).includes(mediaType)) return 'file';
  return undefined;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Read a picked file into an attachment, or say why it can't be sent. */
export async function readAttachment(
  file: Pick<File, 'name' | 'type' | 'size' | 'arrayBuffer'>
): Promise<{ attachment?: ChatAttachment; error?: string }> {
  const kind = attachmentKind(file.type);
  if (!kind)
    return { error: `${file.name}: only PNG, JPEG, GIF, WebP images and PDFs can be sent.` };
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return { error: `${file.name} is over the 6 MB limit for one attachment.` };
  }
  const data = toBase64(new Uint8Array(await file.arrayBuffer()));
  return { attachment: { kind, mediaType: file.type, name: file.name.slice(0, 200), data } };
}
