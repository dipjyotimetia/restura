import { createContext, type ReactNode, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/shared/utils';

/**
 * Lets a protocol builder render its target bar (URL + PrimaryAction) full
 * width above the request/response split while the bar's state, handlers and
 * shortcuts stay inside the builder.
 *
 * `undefined` = no host above us (builder rendered on its own, e.g. in a
 * test): `TargetBarPortal` renders inline. `null` = host mounted but its slot
 * element is not attached yet: render nothing for that one commit.
 */
const TargetBarSlotContext = createContext<HTMLElement | null | undefined>(undefined);

export function TargetBarPortal({ children }: { children: ReactNode }) {
  const slot = useContext(TargetBarSlotContext);
  if (slot === undefined) return <>{children}</>;
  if (slot === null) return null;
  return createPortal(children, slot);
}

/**
 * Hosts a full-width target-bar slot above `children` (the split layout).
 * Same outer padding as the WebSocket / SSE connection bars.
 */
export function TargetBarHost({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <TargetBarSlotContext.Provider value={slot}>
      <div className={cn('flex flex-col h-full min-h-0', className)}>
        <div
          ref={setSlot}
          data-testid="target-bar-slot"
          className="shrink-0 px-3 pt-3 empty:hidden"
        />
        <div className="flex-1 min-h-0 flex flex-col">{children}</div>
      </div>
    </TargetBarSlotContext.Provider>
  );
}
