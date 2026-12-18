import { fenceUntrusted } from '../protocol/ai/untrusted';
import { MAX_PER_CALL_OUTPUT_TOKENS } from './tools';
import type { ContentBlock } from './types';

/**
 * Per-call output request when the model's own cap is unknown. Many models
 * reject `max_tokens` above their cap, so only a known cap may go higher.
 */
export const UNKNOWN_MODEL_OUTPUT_TOKENS = 32_768;

/**
 * `maxTokens` is a run-wide budget; a single call may ask for at most the
 * remaining budget, the model's known output cap (or a safe default when it is
 * unknown), and the transport ceiling.
 */
export function clampOutputTokens(remaining: number, modelCap?: number): number {
  const cap = modelCap && modelCap > 0 ? modelCap : UNKNOWN_MODEL_OUTPUT_TOKENS;
  return Math.max(1, Math.min(remaining, cap, MAX_PER_CALL_OUTPUT_TOKENS));
}

/**
 * Tool output fed back to the model is capped well under the desktop IPC
 * per-message ceiling (200k chars) so a large response cannot break the next turn.
 */
export const MAX_TOOL_OUTPUT_CHARS = 100_000;

function textOfBlock(block: ContentBlock): string {
  if (block.type === 'text' || block.type === 'reasoning-summary') return block.text;
  if (block.type === 'json') return JSON.stringify(block.value) ?? '';
  return '';
}

/** Cap a tool result for the next model turn, replacing the excess with a visible marker. */
export function truncateToolOutputForModel(
  blocks: ContentBlock[],
  maxChars = MAX_TOOL_OUTPUT_CHARS
): ContentBlock[] {
  const total = blocks.reduce((sum, block) => sum + textOfBlock(block).length, 0);
  if (total <= maxChars) return blocks;
  const text = blocks.map(textOfBlock).filter(Boolean).join('\n');
  // Never cut between the halves of a surrogate pair.
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  // Blocks that carry no text (images, documents, artifacts) are not what
  // overflowed; keep them rather than silently dropping the evidence.
  const kept = blocks.filter((block) => textOfBlock(block) === '' && block.type !== 'text');
  return [
    {
      type: 'text',
      text: `${text.slice(0, end)}\n[truncated: tool output was ${total} characters; only the first ${end} are shown]`,
    },
    ...kept,
  ];
}

/**
 * Wrap tool output in an untrusted-data fence before it re-enters the model
 * context. Text/JSON blocks are fenced individually; non-text blocks (images,
 * documents) pass through unchanged.
 */
export function fenceToolOutput(toolName: string, blocks: ContentBlock[]): ContentBlock[] {
  const kind = `tool-output:${toolName}`;
  return blocks.map((block): ContentBlock => {
    if (block.type === 'text') return { ...block, text: fenceUntrusted(kind, block.text) };
    if (block.type === 'json') {
      return { type: 'text', text: fenceUntrusted(kind, JSON.stringify(block.value) ?? '') };
    }
    return block;
  });
}

/**
 * A reply cut at the output cap is not a finished answer: never score it as
 * one, and never run tool calls it may have half-written. (A refusal is an
 * answer, so the runner returns it for grading.)
 */
export function assertFinishedResponse(stopReason: string | undefined): void {
  if (stopReason === 'max-tokens') {
    throw new Error(
      'model output was cut off at the output token limit; raise maxTokens or the model cap'
    );
  }
}
