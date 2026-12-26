import { CircleHelp } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/shared/utils';

export interface HelpTipProps {
  /** The control or heading being explained; names the button ("About Proxy type"). */
  label: string;
  /** One or two plain sentences. Never an error, a warning or a required step. */
  children: ReactNode;
  className?: string;
}

/**
 * The place for a helpful but secondary explanation: a quiet button beside the
 * label that opens on hover, keyboard focus and tap, so the page itself holds
 * only the label. Put it next to the `<label>`, never inside it.
 */
export function HelpTip({ label, children, className }: HelpTipProps) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`About ${label}`}
            // Radix closes a tooltip on click; a tap has no hover to reopen it.
            onClick={(event) => {
              event.preventDefault();
              setOpen(true);
            }}
            className={cn(
              'inline-flex size-5 shrink-0 items-center justify-center rounded-sp-chip align-middle text-sp-dim',
              'hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
              className
            )}
          >
            <CircleHelp className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipPortal>
          <TooltipContent className="max-w-72 whitespace-normal py-2 leading-relaxed">
            {children}
          </TooltipContent>
        </TooltipPortal>
      </Tooltip>
    </TooltipProvider>
  );
}
