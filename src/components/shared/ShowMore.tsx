import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';

/** The first `limit` items of a list, with a button for the rest. */
export function ShowMore<T>({
  items,
  limit,
  children,
}: {
  items: readonly T[];
  limit: number;
  children: (item: T) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, items.length - limit);
  return (
    <>
      {(hidden > 0 ? items.slice(0, limit) : items).map(children)}
      {hidden > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full text-sp-muted"
          onClick={() => setAll(true)}
        >
          Show {hidden} more
        </Button>
      )}
    </>
  );
}
