import type { ReactNode } from 'react';
import { HelpTip } from '@/components/ui/spatial';

/** One line where a console list or detail would be. */
export function ConsoleEmpty({
  message,
  help,
  children,
}: {
  message: string;
  /** What fills this tab, for someone who expected to see something. */
  help?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 py-6 text-center">
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <p>{message}</p>
        {help && <HelpTip label={message}>{help}</HelpTip>}
      </div>
      {children}
    </div>
  );
}
