import type { ReactNode } from 'react';
import { motion } from '@/components/ui/motion';
import { cn } from '@/lib/shared/utils';

interface SidebarPanelProps {
  /** Over the workspace in a narrow window, beside it otherwise. */
  overlay: boolean;
  hidden: boolean;
  width: number;
  /** The width follows the pointer, so it must not animate. */
  resizing: boolean;
  children: ReactNode;
}

/**
 * The sidebar's frame: a column that collapses to nothing, or an overlay.
 *
 * Only the width animates. An opacity animation runs in the browser's
 * compositor, apart from the layout: after a window resize it did not start for
 * seconds, and the column stood there at full width with nothing in it.
 */
export function SidebarPanel({ overlay, hidden, width, resizing, children }: SidebarPanelProps) {
  return (
    <motion.div
      initial={{ width: 0 }}
      animate={{ width: hidden ? 0 : width }}
      transition={resizing ? { duration: 0 } : { duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
      className={cn(
        'overflow-hidden',
        overlay
          ? 'sp-overlay absolute inset-y-1 left-2 z-40 rounded-sp-panel'
          : 'relative shrink-0 pb-pane',
        // At zero width the overlay's border would still show as a line.
        overlay && hidden && 'invisible'
      )}
      data-sidebar-mode={overlay ? 'overlay' : 'column'}
      // Collapsed: out of the tab order and the accessibility tree.
      inert={hidden}
      aria-hidden={hidden || undefined}
    >
      {children}
    </motion.div>
  );
}
