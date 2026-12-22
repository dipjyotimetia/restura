import { Floater } from '@/components/ui/spatial';
import CollectionsSidebar from '@/features/collections/components/Sidebar';
import { cn } from '@/lib/shared/utils';
import type { ActivePanel } from '@/types';

interface SidebarProps {
  // Existing — proxied straight through to the collections sidebar.
  activePanel?: ActivePanel | null;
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
 * Spatial Depth shell for the existing collections sidebar.
 *
 * The internal sidebar component (`@/features/collections/components/Sidebar`)
 * still owns all of the collections / history / workflows logic. This wrapper
 * only contributes the outer chrome:
 *   - 268px-wide Floater panel (`panel` radius + `float` elevation)
 *
 * The brand sits in the top bar, so the list starts at the top of the panel.
 *
 * The active-environment indicator now lives solely in the top chrome
 * (primary switcher) and the status bar (minimal dot + name); the former
 * sidebar env footer was removed as redundant.
 *
 * Doing it this way avoids re-wiring the heavy collection logic just to
 * restyle the frame — and keeps the diff scoped to one file.
 */
export default function Sidebar({
  activePanel,
  onOpenImport,
  offerSample = true,
  onItemOpened,
}: SidebarProps) {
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
          {...(activePanel !== undefined && { activePanel })}
          offerSample={offerSample}
          onItemOpened={onItemOpened}
          onOpenImport={onOpenImport}
        />
      </div>
    </Floater>
  );
}
