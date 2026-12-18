import { redactUrlForAi } from '@shared/protocol/ai/url-redaction';
import type { ChatMessage } from '@/features/ai/store';
import type { RawSnapshot } from './contextSnapshot';

const DIGEST_MAX = 500;

/**
 * One line naming what a turn was about: protocol, method, redacted URL and
 * response status. URL query values and secret-looking path segments are
 * masked; headers and bodies are never included.
 */
export function contextDigest(snapshot: RawSnapshot): string | undefined {
  const request = snapshot.request;
  if (snapshot.contextRef.kind === 'none' || !request) return undefined;
  const protocol = request.protocol && request.protocol !== 'http' ? `${request.protocol} ` : '';
  let url = request.url;
  try {
    url = redactUrlForAi(url);
  } catch {
    url = '[unparsable URL]';
  }
  const status = snapshot.response ? ` → ${snapshot.response.status}` : ' (not sent)';
  const line = `${protocol}${request.method} ${url}${status}`.trim();
  return line.length > DIGEST_MAX ? `${line.slice(0, DIGEST_MAX)}…` : line;
}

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
    .map((m) => ({
      role: m.role,
      // A follow-up ("what changed since then?") needs to know which request
      // the earlier question was about; the full context is only sent once.
      content:
        m.role === 'user' && m.contextDigest
          ? `${m.text}\n\n[Context at the time: ${m.contextDigest}]`
          : m.text,
    }));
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
