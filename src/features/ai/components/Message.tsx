import { isIncompleteStop, stopReasonLabel } from '@shared/protocol/ai/types';
import { Check, Copy, RotateCcw } from 'lucide-react';
import { memo, useDeferredValue, useEffect, useState } from 'react';
import MarkdownPreview from '@/components/shared/MarkdownPreview';
import type { ChatMessage } from '@/features/ai/store';
import { cn } from '@/lib/shared/utils';

interface Props {
  message: ChatMessage;
  /** Regenerate this reply. Passed only for the latest assistant message. */
  onRetry?: () => void;
  /** Say that AI can be wrong. On for the latest message only, so it shows once. */
  showCaveat?: boolean;
}

type Usage = NonNullable<ChatMessage['usage']>;

const costLabel = (usage: Usage) =>
  usage.costUnknown ? 'Cost unknown' : `$${usage.estimatedCostUSD.toFixed(4)}`;

const tokenCounts = (usage: Usage) =>
  `${usage.promptTokens} tokens sent, ${usage.completionTokens} received` +
  (usage.cacheReadTokens ? `, ${usage.cacheReadTokens.toLocaleString()} cached` : '');

function MessageImpl({ message, onRetry, showCaveat = false }: Props) {
  const isUser = message.role === 'user';
  const [copied, setCopied] = useState(false);
  // Assistant replies render as markdown (react-markdown escapes raw HTML —
  // no rehype-raw) while they stream too, so the reply does not jump from
  // plain text to formatted text when it finishes. The deferred value lets
  // React skip intermediate parses when deltas arrive faster than it renders.
  const deferredText = useDeferredValue(message.text);
  const asMarkdown = !isUser && message.text.length > 0;
  const incomplete =
    message.stopReason !== undefined && isIncompleteStop(message.stopReason)
      ? stopReasonLabel(message.stopReason)
      : null;

  const copy = () => {
    void navigator.clipboard?.writeText(message.text).then(
      () => setCopied(true),
      () => {}
    );
  };
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <div className={cn('flex flex-col gap-1 px-3 py-2', isUser ? 'items-end' : 'items-start')}>
      <div
        className={cn(
          'text-sp-13 break-words',
          !asMarkdown && 'whitespace-pre-wrap',
          isUser ? 'max-w-[85%] rounded-sp-card bg-sp-active px-3 py-2' : 'w-full',
          message.status === 'error' &&
            'rounded-sp-card border border-destructive/40 bg-destructive/10 px-3 py-2'
        )}
      >
        {asMarkdown ? (
          <MarkdownPreview
            source={message.status === 'streaming' ? deferredText : message.text}
            untrusted
          />
        ) : (
          message.text ||
          (message.status === 'streaming' ? (
            <span className="text-muted-foreground italic">…</span>
          ) : null)
        )}
        {message.status === 'error' && message.errorMessage && (
          <div className="text-xs text-destructive [&:not(:first-child)]:mt-2">
            {message.errorMessage}
          </div>
        )}
        {message.status === 'done' && message.stopped && (
          <div role="note" className="text-xs text-sp-muted [&:not(:first-child)]:mt-2">
            Stopped before the reply was complete.
          </div>
        )}
        {message.status === 'done' && incomplete && (
          <div role="note" className="mt-2 text-xs text-warning">
            {incomplete}.{' '}
            {message.stopReason === 'max_tokens'
              ? 'The reply is incomplete: ask it to continue, or retry with a shorter request.'
              : 'Rephrase the request or try another model.'}
          </div>
        )}
      </div>
      {!isUser && message.status !== 'streaming' && (message.text || onRetry) && (
        <div className="flex items-center gap-1">
          {message.text && (
            <button
              type="button"
              onClick={copy}
              aria-label="Copy reply"
              title="Copy reply"
              className="inline-flex items-center gap-1 rounded-sp-chip px-1 py-0.5 text-sp-11 text-sp-muted hover:bg-sp-hover hover:text-sp-text"
            >
              {copied ? (
                <Check className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              aria-label="Retry"
              title="Regenerate this reply"
              className="inline-flex items-center gap-1 rounded-sp-chip px-1 py-0.5 text-sp-11 text-sp-muted hover:bg-sp-hover hover:text-sp-text"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" /> Retry
            </button>
          )}
        </div>
      )}
      {!isUser && message.status === 'done' && (message.usage || showCaveat) && (
        <div className="flex items-center gap-3 text-sp-11 text-sp-muted">
          {message.usage && (
            <span title={tokenCounts(message.usage)}>{costLabel(message.usage)}</span>
          )}
          {showCaveat && <span>AI can be wrong. Check before you act.</span>}
        </div>
      )}
    </div>
  );
}

export const Message = memo(MessageImpl);
