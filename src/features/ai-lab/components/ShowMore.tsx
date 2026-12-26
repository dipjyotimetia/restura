import { useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * Caps a long list. `shown` is the visible part; pass `hidden` to `ShowMore`.
 * `showAll` is for a row added past the cap, which must not start hidden. A new
 * `listId` (another dataset, say) starts from the cap again.
 */
export function useShowMore<T>(items: readonly T[], step: number, listId = '') {
  const [state, setState] = useState({ listId, limit: step });
  const limit = state.listId === listId ? state.limit : step;
  return {
    shown: items.slice(0, limit),
    hidden: Math.max(0, items.length - limit),
    showMore: () => setState({ listId, limit: limit + step }),
    showAll: () => setState({ listId, limit: Number.POSITIVE_INFINITY }),
  };
}

export function ShowMore({
  hidden,
  onClick,
  className,
}: {
  hidden: number;
  onClick: () => void;
  className?: string;
}) {
  if (hidden === 0) return null;
  return (
    <Button type="button" variant="ghost" size="sm" className={className} onClick={onClick}>
      Show more ({hidden} left)
    </Button>
  );
}
