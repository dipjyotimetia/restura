import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { HelpTip } from '@/components/ui/spatial';

/** A form label, with an optional explanation behind a help button beside it. */
export function FieldLabel({
  htmlFor,
  help,
  children,
}: {
  /** Leave out for a group of controls that name themselves. */
  htmlFor?: string;
  help?: ReactNode;
  children: string;
}) {
  return (
    <div className="flex h-5 items-center gap-1">
      {htmlFor ? (
        <Label htmlFor={htmlFor} className="sp-label">
          {children}
        </Label>
      ) : (
        <span className="sp-label">{children}</span>
      )}
      {help && <HelpTip label={children}>{help}</HelpTip>}
    </div>
  );
}
