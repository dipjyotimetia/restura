import type { ReactNode } from 'react';

/** Centred message for a pane with nothing to show yet. */
export function EmptyState({ message, action }: { message: string; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-sp-13 text-sp-muted">{message}</p>
      {action}
    </div>
  );
}
