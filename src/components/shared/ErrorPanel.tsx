import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';

/** What a crashed view shows in its place, with the ways out of it. */
export function ErrorPanel({
  detail,
  onRetry,
  onCloseTab,
}: {
  /** The error itself, in development. */
  detail?: ReactNode;
  onRetry: () => void;
  /** Offered instead of a page reload when only a request tab crashed. */
  onCloseTab?: (() => void) | undefined;
}) {
  return (
    <div role="alert" className="flex min-h-full flex-1 items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4 text-center">
        <h2 className="text-sp-16 font-semibold">Something went wrong</h2>
        {detail}
        <div className="flex justify-center gap-2">
          <Button onClick={onRetry}>Try again</Button>
          {onCloseTab ? (
            <Button onClick={onCloseTab} variant="outline">
              Close this tab
            </Button>
          ) : (
            <Button onClick={() => window.location.reload()} variant="outline">
              Reload Restura
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
