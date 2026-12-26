import { conversationCost } from '@/features/ai/lib/priorTurns';

/** Running cost beside the panel title; nothing until a message has a known or unknown price. */
export function ConversationCost({
  messages,
}: {
  messages: Parameters<typeof conversationCost>[0];
}) {
  const { total, unknown } = conversationCost(messages);
  if (total <= 0 && !unknown) return null;
  return (
    <span className="truncate text-sp-11 text-muted-foreground" title="Cost of this conversation">
      {/* "At least": some replies came from a model with no known price. */}
      {total <= 0 ? 'Cost unknown' : `${unknown ? 'At least ' : ''}$${total.toFixed(4)}`}
    </span>
  );
}
