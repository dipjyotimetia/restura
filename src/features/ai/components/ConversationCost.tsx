import { conversationCost } from '@/features/ai/lib/priorTurns';

/** Running cost under the chat title; nothing until a message has a known or unknown price. */
export function ConversationCost({
  messages,
}: {
  messages: Parameters<typeof conversationCost>[0];
}) {
  const { total, unknown } = conversationCost(messages);
  if (total <= 0 && !unknown) return null;
  return (
    <span className="text-sp-11 text-muted-foreground">
      Conversation cost: {unknown ? '≥ ' : ''}${total.toFixed(4)}
      {unknown ? ' (some unknown)' : ''}
    </span>
  );
}
