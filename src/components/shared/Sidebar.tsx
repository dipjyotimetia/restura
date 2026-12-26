import { Floater } from '@/components/ui/spatial';
import CollectionsSidebar from '@/features/collections/components/Sidebar';
import { cn } from '@/lib/shared/utils';

interface SidebarProps {
  // Optional: open the Import dialog (Postman / Insomnia / OpenCollection).
  onOpenImport?: () => void;
  /**
   * Offer "Try sample collection" in the empty collections list. Off while the
   * first-run welcome shows its own sample card, so the action isn't duplicated.
   */
  offerSample?: boolean;
  /** A request was opened from the list, e.g. to close the overlay covering it. */
  onItemOpened?: (() => void) | undefined;
}

/**
 * The panel around the collections sidebar (`@/features/collections/components/Sidebar`),
 * which owns all of the collections / history / workflows logic. This wrapper
 * only draws the outer frame.
 */
export default function Sidebar({ onOpenImport, offerSample = true, onItemOpened }: SidebarProps) {
  return (
    <Floater
      radius="panel"
      elevation="float"
      className={cn(
        'flex flex-col h-full w-full overflow-hidden',
        // Width is owned by the animated wrapper in routes/index.tsx (268px
        // per design). Padding lives on the floater so the inner sidebar can
        // still scroll edge-to-edge of the visible frame.
        'p-1.5 text-sp-text'
      )}
    >
      {/* Inner sidebar — owns scrolling. `min-h-0` is load-bearing here:
          without it the flex child won't shrink and overflow goes nowhere. */}
      <div className="flex-1 min-h-0 overflow-hidden rounded-sp-btn">
        <CollectionsSidebar
          offerSample={offerSample}
          onItemOpened={onItemOpened}
          onOpenImport={onOpenImport}
        />
      </div>
    </Floater>
  );
}
