/** The palette's own frame and place, shown while its code loads. */
export function CommandPaletteSkeleton() {
  return (
    <div role="status" className="fixed inset-0 z-50 bg-scrim">
      <span className="sr-only">Loading command palette</span>
      <div className={PALETTE_FRAME} style={PALETTE_PLACE}>
        <div className="h-13 border-b border-sp-line" />
        <div className="h-107" />
      </div>
    </div>
  );
}

/** Shared with the palette, so it opens exactly where its skeleton was. */
export const PALETTE_FRAME =
  'fixed left-1/2 z-50 flex w-[640px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-sp-window sp-overlay';

// Phones on their side are 390px tall: keep the last row on screen.
export const PALETTE_PLACE = { top: 'min(100px, 12dvh)', maxHeight: 'min(480px, 80dvh)' };
