import type { ChatMessage } from '@/features/ai/store';

/**
 * Prior conversation turns safe to replay to a provider: drops errored,
 * still-streaming and empty turns (providers such as Anthropic reject an
 * empty assistant message, which would poison the rest of the conversation).
 */
export function replayablePriorTurns(
  messages: ChatMessage[],
  limit = 20
): Array<{ role: ChatMessage['role']; content: string }> {
  return messages
    .filter((m) => m.status === 'done' && m.text.trim() !== '')
    .slice(-limit)
    .map((m) => ({ role: m.role, content: m.text }));
}

/** Total estimated cost; `unknown` when any message has an unpriced model. */
export function conversationCost(messages: ChatMessage[]): { total: number; unknown: boolean } {
  let total = 0;
  let unknown = false;
  for (const m of messages) {
    if (m.usage?.costUnknown) unknown = true;
    total += m.usage?.estimatedCostUSD ?? 0;
  }
  return { total, unknown };
}
